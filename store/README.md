# Agentic Notes store: plan (draft, not built)

A small store at **agenticnotes.alafazam.com** that sells made-once artifacts (PDFs, prompt libraries, Claude skills) with Razorpay. It runs on Cloudflare: one Worker, a D1 database and an R2 bucket. Nothing here is deployed.

The business plan is in pm-brain: `initiatives/planner-ai-toolkit/README.md`.

## The buyer's journey

1. **Catalog** (`/`): a grid of artifacts, each with a price. To start there are two:
   - *10 AI Prompts for Retail Planners*, ₹0
   - *The AI Planner's Starter Kit*, ₹499 / $12
2. **Sign up** (`/signup?item=<slug>`): name, email, phone, role, company name (optional), company type, "what do you plan?" and a marketing-consent tick box. Nothing else.
3. **Verify email:** we send a one-time sign-in link. Clicking it signs the buyer in with a session cookie. There are no passwords.
4. **Paywall** (`/item/<slug>`):
   - Free items unlock straight away.
   - Paid items show "Pay ₹499", which opens Razorpay Checkout (UPI, cards, netbanking).
5. **Payment confirmed:** Razorpay calls our webhook (`/webhooks/razorpay`). We check the signature and record the purchase. A purchase counts only when the webhook confirms it, never because the browser says so.
6. **Delivery email:** "Your kit is ready", with a link to the library. The email carries no file.
7. **Library** (`/library`): every item the buyer owns, with download buttons. Each button makes a short-lived signed link to the file in R2. Signing in again from any device shows the same library.

Refunds are made in the Razorpay dashboard. The `refund.processed` webhook marks the purchase refunded, and the item locks again.

## Why build it, not reuse

| Option | What it gives | Why not (for now) |
|---|---|---|
| **Polar.sh** (hosted, open source) | Checkout, file downloads, customer portal, emails: nearly all of the above | 4% + 40¢ per sale, about 9% on ₹499. Runs on Stripe, so no UPI for Indian buyers. |
| **Vendwick** (Cloudflare, D1, R2, emailed links) | Close to this design | A plugin for the EmDash CMS (another dependency). The license isn't clear. One product per checkout. |
| **blamejs-shop**, **Storecraft** | Full commerce frameworks with D1 and R2 | Far heavier than 2 products need |
| Topmate, Cosmofeed, Gumroad | Everything, hosted | 10% or more, and we don't own the buyer list |
| **Own small Worker** (this plan) | Exactly the journey above, about 2% (Razorpay only) | We write and test about 600 lines |

What we reuse instead of writing:
- **Hono:** a tiny web framework for Workers.
- **Razorpay's Orders API and Checkout script**, plus its webhook signature check (HMAC-SHA256 through Web Crypto).
- **Cloudflare D1, R2 and Email Service.**

If the catalog grows past about 20 items or needs carts, coupons or subscriptions, look at Polar again or a hosted store.

## Architecture

```
Browser ──> Worker (Hono) ──> D1   users, sessions, items, orders, purchases, email_log
                 │      └──> R2   private bucket: the files (never public)
                 ├──> Razorpay    create order; Checkout runs in the browser
                 │  <── webhook   payment.captured / refund.processed
                 └──> Email       sign-in link, delivery email
```

**Data model (D1):**

| Table | Key columns |
|---|---|
| `users` | id, email (unique), phone, name, role, company, company_type, use_case, marketing_consent, created_at |
| `login_tokens` | token_hash, user_id, expires_at (15 min), used_at |
| `sessions` | id_hash, user_id, expires_at (30 days) |
| `items` | slug, title, price_inr, price_usd, r2_key, active |
| `orders` | razorpay_order_id (unique), user_id, item_slug, amount, currency, status |
| `purchases` | user_id + item_slug (unique), order_id, status (active / refunded), created_at |
| `events` | razorpay_event_id (unique), type, received_at |

**Rules the code must keep:**
- **Idempotency:** a webhook can arrive twice. The `events` table de-duplicates by Razorpay event id, and `purchases` is unique per user and item. Granting the same item twice changes nothing.
- **Verify, then trust:** check the webhook signature before reading the body. Compare the amount and currency with the item price.
- **Files are private:** R2 is never public. A download link is signed for the requesting user, lives 10 minutes, and is made only after a purchase check.
- **One user's data only:** every library and download query filters by the session's `user_id`.
- **Log every state change and external call:** sign-up, sign-in, order created, webhook received, purchase granted or revoked, email sent or failed.
- **Configuration, not constants in code:** prices and items live in D1; keys live in Worker secrets (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`).

## Costs (check each live pricing page)

| Item | Cost |
|---|---|
| Workers, D1, R2 at this scale | Free tier |
| Email Service, sending to any address | Needs Workers Paid, about $5 a month. Reported: 3,000 emails included, then about $0.35 per 1,000. It's in beta. **Alternative:** Resend's free tier. |
| Razorpay | About 2% per payment |
| GCC buyers | PayPal link until Razorpay approves international cards |

## Pages to draft (in `legal/`)

Razorpay reviews these before it activates the account. Each is linked in the store footer.
- [Terms](legal/terms.md)
- [Privacy](legal/privacy.md)
- [Refunds and cancellations](legal/refunds.md)
- [Contact](legal/contact.md)
- [Pricing and delivery](legal/pricing.md)

They're drafts, not legal advice. Have a CA or lawyer check them before going live.

## Build steps (after approval)

1. Create the Worker project in `store/`: Hono, a Wrangler config, the D1 schema migration and seed for the two items.
2. Pages: catalog, sign-up, sign-in link, item and paywall, library, and the legal pages (server-rendered HTML with the site's look, no React).
3. Razorpay: create an order, Checkout on the item page, and the webhook with signature check and idempotency.
4. Email: sign-in link and delivery email, sent through one sender module so the provider can change.
5. Tests (Vitest with the Workers pool):
   - signature check
   - duplicate webhook
   - wrong amount
   - refund locks the item
   - another user's download is refused
   - expired link
   - free item unlocks without payment
6. Local run: `wrangler dev` with Razorpay **test mode**, the end-to-end journey, then a deploy to a `workers.dev` preview URL.
7. DNS: point `agenticnotes.alafazam.com` at the Worker.

## Open questions

- Is `agenticnotes.alafazam.com` free, or is it already the Substack custom domain? Is `alafazam.com`'s DNS on Cloudflare?
- Email provider: Cloudflare Email Service (Workers Paid, $5 a month) or Resend free tier?
- Refund policy: a 7-day no-questions refund (recommended at ₹499) or refunds only for faulty files?
- The legal name and address to show on the Contact page (Razorpay requires one).
