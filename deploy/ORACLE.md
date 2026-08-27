# Deploying Scoopies on Oracle Cloud Always Free

This guide sets up the whole system on a single **Oracle Cloud Always Free**
compute instance, at **₹0/month**. Two paths are given — **Docker** (recommended)
and **systemd** (no Docker). Pick one.

---

## 1. Create the server (one-time)

1. Sign in to the [Oracle Cloud Console](https://cloud.oracle.com/).
2. **Compute → Instances → Create Instance.**
3. Settings:
   - **Image:** Canonical Ubuntu 22.04 (or 24.04).
   - **Shape:** an **Always Free** eligible shape. Either is fine for a single shop:
     - `VM.Standard.A1.Flex` (Ampere ARM) — up to 4 OCPU / 24 GB RAM free. **Recommended** (lots of headroom).
     - `VM.Standard.E2.1.Micro` (AMD) — 1 OCPU / 1 GB RAM.
   - **SSH keys:** upload or generate a key pair (you'll need the private key to log in).
4. Create, and note the instance's **public IP**.

### Open the dashboard port

By default only SSH (22) is open. Open port **8080** for the dashboard:

1. Instance → **Virtual Cloud Network → Security Lists → Default Security List.**
2. **Add Ingress Rule:** Source `0.0.0.0/0`, IP Protocol `TCP`, Destination port `8080`.
3. On the VM itself, also allow it through the OS firewall:
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 8080 -j ACCEPT
   sudo netfilter-persistent save     # persist the rule
   ```

> **Security tip:** the dashboard is password-protected but served over plain HTTP on
> 8080. For production, put it behind a reverse proxy with HTTPS (e.g. Caddy or nginx +
> Let's Encrypt) and restrict 8080 to localhost. See the note at the bottom.

---

## 2. Get the code onto the server

```bash
ssh -i /path/to/key ubuntu@YOUR_PUBLIC_IP
sudo apt-get update && sudo apt-get install -y git
git clone <your-repo-url> scoopies
cd scoopies
cp .env.example .env
nano .env          # fill in SESSION_SECRET, ADMIN_PASSWORD, UPI_VPA, SHOP_NAME, etc.
```

Set at minimum: `SESSION_SECRET` (long random), `ADMIN_PASSWORD`, `UPI_VPA`,
`UPI_PAYEE_NAME`, `SHOP_NAME`. Set `NODE_ENV=production`.

---

## 3a. Run with Docker (recommended)

Install Docker:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && newgrp docker
```

Build and start:

```bash
docker compose up -d --build
docker compose logs -f scoopies      # a WhatsApp QR is printed here on first run
```

**Link WhatsApp:** in the logs you'll see a QR code. On the shop phone, open
WhatsApp → **Settings → Linked Devices → Link a Device** and scan it. The session
is saved to `./auth_state` and survives restarts.

Load a starter catalogue (optional):

```bash
docker compose exec scoopies node -e "require('child_process')" 2>/dev/null; \
docker compose run --rm scoopies npx ts-node --transpile-only scripts/seed.ts
```

> Simpler: add your real flavours from the dashboard under **Products & stock**.

Updating later:

```bash
git pull && docker compose up -d --build
```

---

## 3b. Run with systemd (no Docker)

Install Node.js 20 and build:

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs build-essential
cd ~/scoopies
npm ci
npm run build
npm run seed          # optional starter catalogue
```

Move into place and install the service:

```bash
sudo mkdir -p /opt/scoopies
sudo cp -r ~/scoopies/. /opt/scoopies/
sudo chown -R ubuntu:ubuntu /opt/scoopies
sudo cp /opt/scoopies/deploy/scoopies.service /etc/systemd/system/scoopies.service
sudo systemctl daemon-reload
sudo systemctl enable --now scoopies
journalctl -u scoopies -f     # WhatsApp QR appears here on first run — scan it
```

Updating later:

```bash
cd /opt/scoopies && git pull && npm ci && npm run build && sudo systemctl restart scoopies
```

---

## 4. Verify

- Visit `http://YOUR_PUBLIC_IP:8080` → sign in with your admin credentials.
- Add flavours under **Products & stock** (or run the seed).
- Send a test order from another WhatsApp number to the shop number.
- Confirm the payment in the dashboard and watch the customer get status updates.

---

## Backups

Everything is two folders — back them up periodically:

- `data/` — the SQLite database (orders, products, staff, users)
- `auth_state/` — the WhatsApp session (so you don't have to re-scan the QR)

```bash
tar czf scoopies-backup-$(date +%F).tgz data auth_state
```

---

## Optional: HTTPS + hardening

For a public deployment, don't expose 8080 directly. Instead:

1. Point a domain at the server's public IP.
2. Install **Caddy** (auto-HTTPS):
   ```bash
   sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https
   # ... add Caddy repo per https://caddyserver.com/docs/install ...
   sudo apt-get install -y caddy
   ```
3. `/etc/caddy/Caddyfile`:
   ```
   your.domain.com {
       reverse_proxy localhost:8080
   }
   ```
4. `sudo systemctl reload caddy`, and close public 8080 (keep it localhost-only).

This gives the staff dashboard a proper HTTPS URL with a valid certificate.
