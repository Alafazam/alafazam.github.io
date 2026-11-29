// Deck relay: passes messages between a slide deck (laptop) and its phone remote.
// One Durable Object per session ID; both sides connect over WebSocket. Nothing about the
// deck is stored. A phone must send the owner's PIN (the DECK_PIN secret) before it gets
// anything or can send anything; wrong PINs are counted across all sessions by PinGuard.
// Rules (validation, routing, limits) live in ./rules.ts; this file is the Cloudflare edge.
import { DurableObject } from 'cloudflare:workers';
import {
  PROTOCOL_VERSION,
  RELAY_PING,
  RELAY_PONG,
  parseAuthRequest,
  type AuthFailure,
  type AuthResult,
  type Role,
} from '../../src/remote/protocol';
import {
  countRoles,
  currentWindow,
  forwardTargetRole,
  isLockedOut,
  parseAllowedOrigins,
  parseConnectRequest,
  withFailure,
  type FailureLog,
  type PinLimits,
} from './rules';

// Decks + phones allowed in one session (one laptop, a phone, and spare reconnects).
const MAX_SOCKETS_PER_SESSION = 6;
// Phones still waiting to enter the PIN, per session, so strangers cannot fill the session.
const MAX_PENDING_PHONES = 2;
// Largest message passed on, in characters. Deck state with long speaker notes fits easily.
const MAX_MESSAGE_CHARS = 16_384;
// Wrong PINs allowed per hour: per client IP, and in total across every session.
const PIN_LIMITS: PinLimits = { perIp: 5, global: 20, windowMs: 60 * 60 * 1000 };
// Close codes sent to a phone whose PIN was refused (4000–4999 are free for applications).
const CLOSE_CODE: Record<AuthFailure, number> = { 'wrong-pin': 4001, locked: 4029, 'not-configured': 4500 };

interface Env {
  DECK_SESSION: DurableObjectNamespace<DeckSession>;
  PIN_GUARD: DurableObjectNamespace<PinGuard>;
  /** Comma-separated origins allowed to connect, e.g. "https://alafazam.com". */
  ALLOWED_ORIGINS: string;
  /** The owner's PIN, set with `wrangler secret put DECK_PIN`. Phones are refused while it is unset. */
  DECK_PIN?: string;
}

/** What the relay remembers about each socket; survives the object hibernating. */
interface SocketInfo {
  role: Role;
  ip: string;
  authed: boolean;
}

const sha256 = async (text: string): Promise<ArrayBuffer> => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

/** Checks PINs and counts wrong ones. One instance ("global") for the whole Worker. */
export class PinGuard extends DurableObject<Env> {
  async verify(ip: string, pin: string): Promise<{ ok: true } | { ok: false; reason: AuthFailure }> {
    const secret = this.env.DECK_PIN;
    if (!secret) return { ok: false, reason: 'not-configured' };

    const now = Date.now();
    const log = currentWindow(await this.ctx.storage.get<FailureLog>('failures'), now, PIN_LIMITS);
    if (isLockedOut(log, ip, PIN_LIMITS)) {
      console.warn('PIN refused: locked out', ip, log.total);
      return { ok: false, reason: 'locked' };
    }
    // Hashing first gives equal-length inputs, so the comparison takes the same time either way.
    const matches = crypto.subtle.timingSafeEqual(await sha256(pin), await sha256(secret));
    if (matches) {
      const byIp = { ...log.byIp };
      delete byIp[ip];
      await this.ctx.storage.put('failures', { ...log, byIp });
      return { ok: true };
    }
    await this.ctx.storage.put('failures', withFailure(log, ip));
    console.warn('PIN refused: wrong', ip);
    return { ok: false, reason: 'wrong-pin' };
  }
}

export class DeckSession extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Cloudflare answers keepalives itself, without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(RELAY_PING, RELAY_PONG));
  }

  async fetch(request: Request): Promise<Response> {
    const role = new URL(request.url).searchParams.get('role') as Role;
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= MAX_SOCKETS_PER_SESSION) {
      console.warn('session full, refusing', role);
      return new Response('Session full', { status: 429 });
    }
    if (role === 'phone' && sockets.filter((s) => this.isPending(s)).length >= MAX_PENDING_PHONES) {
      console.warn('too many phones waiting for a PIN, refusing');
      return new Response('Too many phones waiting for a PIN', { status: 429 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    // Decks need no PIN: they only receive commands, and the phone shows nothing until it is let in.
    const info: SocketInfo = { role, ip: request.headers.get('CF-Connecting-IP') ?? 'unknown', authed: role === 'deck' };
    server.serializeAttachment(info);
    console.info('joined', role);
    if (role === 'deck') this.broadcastPresence();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > MAX_MESSAGE_CHARS) {
      console.warn('dropped a binary or oversized message');
      return;
    }
    const info = this.infoOf(ws);
    if (!info.authed) {
      await this.checkPin(ws, info, message);
      return;
    }
    for (const target of this.ctx.getWebSockets(forwardTargetRole(info.role))) {
      if (this.infoOf(target).authed) this.trySend(target, message);
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    console.info('left', this.infoOf(ws).role, code, reason);
    this.broadcastPresence(ws);
  }

  webSocketError(ws: WebSocket, error: unknown): void {
    console.error('socket error', this.infoOf(ws).role, error);
    this.broadcastPresence(ws);
  }

  /** A phone's first message must be its PIN. Anything else from a phone not yet let in is dropped. */
  private async checkPin(ws: WebSocket, info: SocketInfo, message: string): Promise<void> {
    let pin: string;
    try {
      const request = parseAuthRequest(JSON.parse(message));
      if (!request) {
        console.warn('dropped a message from a phone that has not entered the PIN');
        return;
      }
      pin = request.pin;
    } catch (e) {
      console.warn('dropped a malformed PIN message', e);
      return;
    }

    const guard = this.env.PIN_GUARD.get(this.env.PIN_GUARD.idFromName('global'));
    const verdict = await guard.verify(info.ip, pin);
    const answer: AuthResult = verdict.ok
      ? { v: PROTOCOL_VERSION, type: 'auth-result', ok: true }
      : { v: PROTOCOL_VERSION, type: 'auth-result', ok: false, reason: verdict.reason };
    this.trySend(ws, JSON.stringify(answer));
    if (!verdict.ok) {
      ws.close(CLOSE_CODE[verdict.reason], verdict.reason);
      return;
    }
    ws.serializeAttachment({ ...info, authed: true } satisfies SocketInfo);
    console.info('phone let in');
    this.broadcastPresence();
  }

  private infoOf(ws: WebSocket): SocketInfo {
    const info = ws.deserializeAttachment() as SocketInfo | null;
    if (!info || (info.role !== 'deck' && info.role !== 'phone')) throw new Error(`Socket has no role: ${JSON.stringify(info)}`);
    return info;
  }

  private isPending(ws: WebSocket): boolean {
    const info = this.infoOf(ws);
    return info.role === 'phone' && !info.authed;
  }

  /** Tells everyone let in how many decks and phones are connected. `leaving` is excluded. */
  private broadcastPresence(leaving?: WebSocket): void {
    const sockets = this.ctx.getWebSockets().filter((s) => s !== leaving && this.infoOf(s).authed);
    const counts = countRoles(sockets.map((s) => this.infoOf(s).role));
    const message = JSON.stringify({ v: PROTOCOL_VERSION, type: 'presence', decks: counts.deck, phones: counts.phone });
    for (const socket of sockets) this.trySend(socket, message);
  }

  private trySend(ws: WebSocket, message: string): void {
    try {
      ws.send(message);
    } catch (e) {
      console.warn('send failed; the socket is closing', e);
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const result = parseConnectRequest(
      url,
      { upgrade: request.headers.get('Upgrade'), origin: request.headers.get('Origin') },
      parseAllowedOrigins(env.ALLOWED_ORIGINS)
    );
    if (!result.ok) {
      console.warn('refused', result.status, result.reason, request.headers.get('Origin'));
      return new Response(result.reason, { status: result.status });
    }
    const stub = env.DECK_SESSION.get(env.DECK_SESSION.idFromName(result.sessionId));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
