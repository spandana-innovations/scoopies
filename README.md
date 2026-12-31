# 🍦 Scoopies — WhatsApp Ice Cream Ordering System

A complete ordering system that runs entirely through **WhatsApp** — the channel
your customers already use. Customers browse your catalogue, build a cart, and
check out without leaving the chat. Each checkout becomes an order with a **UPI
payment QR** and live status updates, while your staff manage everything from a
simple password-protected dashboard.

Designed to run on a **single Oracle Cloud Always Free** server at **₹0/month**.

---

## What it does

| Feature | Description |
|---|---|
| WhatsApp ordering | Customers order through your WhatsApp catalogue/cart — no app or website. |
| Automatic order creation | Cart checkouts become structured orders with items, quantities and totals. |
| UPI QR payments | A payment QR for the exact total is generated and sent in-chat. Works with every UPI app. |
| Live status updates | Customers get an automatic WhatsApp message at every status change. |
| Staff dashboard | Password-protected screen to view orders, confirm payments, update status, manage stock. |
| Stock management | Each flavour has a stock count that reduces automatically when an order is paid. |
| Low-stock alerts | Bell in the dashboard, plus an optional WhatsApp alert to the owner, when a flavour drops below a threshold. |
| Flexible fulfilment | Pickup, your own delivery staff, or (later) a delivery partner — per order. |

### Order lifecycle

```
Pending Payment → Paid → Preparing → (Ready for Pickup | Out for Delivery) → Completed
```

An order can be **Cancelled** from any non-terminal state (stock is restored if it was already paid).

---

## Architecture

Everything runs in **one Node.js process** on one server:

```
        WhatsApp  ──▶  Connector (Baileys)  ──▶  Order service  ──▶  SQLite
      (catalogue/cart)         │                      │
                               │                      ├──▶  UPI QR generator
                               ▼                      │
                      Staff dashboard  ◀──────────────┘
                     (Express + EJS, port 8080)
```

- **Language:** Node.js + TypeScript
- **Database:** SQLite (single file, zero-setup) at `data/scoopies.sqlite`
- **WhatsApp:** [Baileys](https://github.com/WhiskeySockets/Baileys) links your existing
  WhatsApp Business App number as a "linked device" via a QR scan. The connector is behind a
  provider-agnostic `Messenger` interface, so switching to Meta's official Cloud API later is
  a single new module — nothing else changes.

> **Note on Baileys:** it's an unofficial library (technically against WhatsApp's ToS), which
> keeps costs at ₹0 and uses your existing number. If you prefer the fully-sanctioned path, set
> `WHATSAPP_PROVIDER=cloud` and implement the Cloud API messenger (stub included).

---

## Quick start (local)

Requires Node.js 20+.

```bash
npm install
cp .env.example .env      # then edit .env (see Configuration below)
npm run seed              # optional: load a starter catalogue
npm run dev               # starts dashboard + WhatsApp connector with live reload
```

Open the dashboard at **http://localhost:8080** and sign in with the
`ADMIN_USERNAME` / `ADMIN_PASSWORD` from your `.env`.

To link WhatsApp, watch the terminal — a **QR code** is printed. Open WhatsApp on
the shop phone → **Settings → Linked Devices → Link a Device** and scan it. The
session is saved to `auth_state/` so you only do this once.

### Production build

```bash
npm run build
npm start
```

### Tests

```bash
npm test      # money, status transitions, cart parsing, order lifecycle & stock
```

---

## Configuration

All configuration is via environment variables (see `.env.example`):

| Variable | Purpose |
|---|---|
| `PORT` | Dashboard port (default 8080) |
| `SESSION_SECRET` | Secret for signing dashboard login sessions — use a long random string |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | Initial dashboard login, created on first boot |
| `SHOP_NAME` | Shown in messages and the dashboard |
| `CURRENCY_SYMBOL` | Currency symbol (default ₹) |
| `UPI_VPA` | Your UPI ID, e.g. `yourshop@okhdfcbank` — required for payment QRs |
| `UPI_PAYEE_NAME` | Name shown in the customer's UPI app |
| `WHATSAPP_PROVIDER` | `baileys` (default) or `cloud` |
| `OWNER_WHATSAPP` | Owner's number (E.164 without `+`) for low-stock alerts — optional |
| `LOW_STOCK_THRESHOLD` | Alert when a flavour's stock is below this (default 5) |
| `DATA_DIR` / `AUTH_DIR` | Where the SQLite DB and WhatsApp session are stored |

---

## Payments

The MVP uses **UPI QR + manual confirmation**: the customer scans the QR and pays
to your UPI ID; staff confirm the payment in the dashboard, which marks the order
**Paid** and deducts stock. This keeps costs at **₹0** — no payment-gateway fees.

If you later want automatic confirmation, a gateway like Razorpay or Cashfree can
be added (≈2% per transaction). This is optional and doesn't change the rest of
the system.

You can re-send the payment QR to a customer from the order screen while an order
is still awaiting payment.

---

## Security & operations

- **Dashboard auth** — password-protected; the first admin is created from
  `ADMIN_USERNAME` / `ADMIN_PASSWORD` on first boot. **Change it after first login**
  under **Account → Change password**.
- **CSRF** — all dashboard form submissions are CSRF-protected.
- **Health check** — `GET /healthz` returns `{ "status": "ok", "whatsapp": <linked?> }`
  for uptime monitoring and container health. The nav bar also shows a live
  WhatsApp-connection indicator.
- **HTTPS** — the dashboard serves plain HTTP on 8080; for a public deployment put
  it behind a TLS reverse proxy (see `deploy/ORACLE.md`).

---

## Fulfilment

Three options, selectable per order in the dashboard:

1. **Pickup** — order marked *Ready for Pickup*, customer notified, marked *Completed* at handover.
2. **Manual delivery** — assign one of your own delivery staff (managed under **Delivery staff**).
3. **Delivery partner (Porter / Lalamove)** — *Phase 2*; the fulfilment model already
   carries the fields needed to plug this in later without a rebuild.

---

## Deployment

See **[deploy/ORACLE.md](deploy/ORACLE.md)** for step-by-step Oracle Cloud Always Free setup.

Two supported approaches:

- **Docker** (recommended): `docker compose up -d --build`, then
  `docker compose logs -f` to scan the WhatsApp QR.
- **systemd** (no Docker): see `deploy/scoopies.service`.

Both persist `data/` (database) and `auth_state/` (WhatsApp session) across restarts.

---

## Roadmap

**Phase 1 (this repo):** WhatsApp catalogue ordering, automatic order creation, UPI QR
payments with staff confirmation, full status flow with notifications, staff dashboard,
pickup + own-staff delivery.

**Phase 2 (later, optional):** delivery-partner integration (Porter/Lalamove), automatic
payment confirmation via a gateway, richer free-text order parsing.

---

## Project layout

```
src/
  config.ts            Environment config
  domain/              Order status model, shared types
  db/                  SQLite schema + repositories
  payments/upi.ts      UPI deep-link + QR generation
  services/            Order lifecycle service (the core)
  whatsapp/            Messenger abstraction, Baileys connector, cart parser
  web/                 Express dashboard (routes + EJS views)
  index.ts             Entrypoint (DB → dashboard → WhatsApp)
scripts/seed.ts        Starter catalogue
public/styles.css      Dashboard styling
deploy/                systemd unit + Oracle guide
```
