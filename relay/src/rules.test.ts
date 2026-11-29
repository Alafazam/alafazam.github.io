import { describe, expect, it } from 'vitest';
import {
  countRoles,
  currentWindow,
  emptyFailureLog,
  forwardTargetRole,
  isLockedOut,
  parseAllowedOrigins,
  parseConnectRequest,
  withFailure,
} from './rules';

const ORIGIN = 'https://alafazam.com';
const ALLOWED = [ORIGIN];
const SESSION = 'abcdefghij012345';
const ws = { upgrade: 'websocket', origin: ORIGIN };
const req = (path: string) => new URL(`https://relay.example${path}`);

describe('parseConnectRequest', () => {
  it('accepts a deck or phone joining a valid session', () => {
    expect(parseConnectRequest(req(`/session/${SESSION}?role=deck`), ws, ALLOWED)).toEqual({ ok: true, sessionId: SESSION, role: 'deck' });
    expect(parseConnectRequest(req(`/session/${SESSION}?role=phone`), { ...ws, upgrade: 'WebSocket' }, ALLOWED)).toMatchObject({ ok: true, role: 'phone' });
  });

  it.each([
    ['/', ws, 404],
    [`/session/${SESSION}/x?role=deck`, ws, 404],
    [`/session/${SESSION}?role=deck`, { ...ws, upgrade: null }, 426],
    [`/session/${SESSION}?role=deck`, { ...ws, origin: null }, 403],
    [`/session/${SESSION}?role=deck`, { ...ws, origin: 'https://evil.example' }, 403],
    ['/session/short?role=deck', ws, 400],
    [`/session/${SESSION}?role=admin`, ws, 400],
    [`/session/${SESSION}`, ws, 400],
  ])('refuses %s', (path, headers, status) => {
    expect(parseConnectRequest(req(path), headers, ALLOWED)).toMatchObject({ ok: false, status });
  });
});

describe('routing and counts', () => {
  it('forwards to the other side only', () => {
    expect(forwardTargetRole('deck')).toBe('phone');
    expect(forwardTargetRole('phone')).toBe('deck');
  });

  it('counts roles', () => {
    expect(countRoles(['deck', 'phone', 'phone'])).toEqual({ deck: 1, phone: 2 });
    expect(countRoles([])).toEqual({ deck: 0, phone: 0 });
  });

  it('parses the allowed-origins setting', () => {
    expect(parseAllowedOrigins(' https://a.com , https://b.com,, ')).toEqual(['https://a.com', 'https://b.com']);
  });
});

describe('wrong-PIN limits', () => {
  const limits = { perIp: 2, global: 3, windowMs: 1000 };

  it('locks an IP after its wrong PINs, and everyone after the global total', () => {
    let log = emptyFailureLog(0);
    log = withFailure(withFailure(log, 'a'), 'b');
    expect(isLockedOut(log, 'a', limits)).toBe(false);
    log = withFailure(log, 'a');
    expect(isLockedOut(log, 'a', limits)).toBe(true);
    expect(isLockedOut(log, 'c', limits)).toBe(true);
  });

  it('starts a fresh window once the old one runs out', () => {
    const log = withFailure(withFailure(emptyFailureLog(0), 'a'), 'a');
    expect(currentWindow(log, 999, limits)).toBe(log);
    expect(currentWindow(log, 1000, limits)).toEqual(emptyFailureLog(1000));
    expect(currentWindow(undefined, 5, limits)).toEqual(emptyFailureLog(5));
  });
});
