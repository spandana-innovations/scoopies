<!-- Pipeline smoke test: 2026-07-27 — verifying auto-deploy end to end. -->
# Auto-deploy (pull-based CI/CD)

A small systemd timer on the VPS polls the checked-out branch every 2 minutes.
When new commits are pushed, it hard-resets to them and rebuilds the containers.
Pull-based, so nothing new is exposed to the internet — no webhooks, no SSH keys
shared with GitHub.

Your runtime state is safe: `.env` and the `data/`, `auth_state/`, `uploads/`
volumes are gitignored, so the hard reset never touches your database, WhatsApp
session, or uploaded images.

## One-time install (run on the VPS)

```bash
cd ~/scoopies

# 1. Let the ubuntu user run docker without sudo (so the service can build).
sudo usermod -aG docker ubuntu

# 2. Install the service + timer.
sudo cp deploy/scoopies-deploy.service deploy/scoopies-deploy.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now scoopies-deploy.timer
```

That's it. Within ~2 minutes of any push to the checked-out branch, the VPS
pulls and rebuilds automatically.

## Everyday use

```bash
# See the timer and when it next fires
systemctl status scoopies-deploy.timer
systemctl list-timers scoopies-deploy.timer

# Watch deploy history / live output
journalctl -u scoopies-deploy.service -f

# Deploy right now instead of waiting for the timer
sudo systemctl start scoopies-deploy.service

# Force a rebuild even with no new commits
cd ~/scoopies && FORCE=1 ./scripts/deploy.sh

# Pause / resume auto-deploy
sudo systemctl disable --now scoopies-deploy.timer   # pause
sudo systemctl enable --now scoopies-deploy.timer    # resume
```

## Notes

- The script follows whatever branch is checked out. To pin a specific branch,
  set `DEPLOY_BRANCH` in the service file's `[Service]` section, e.g.
  `Environment=DEPLOY_BRANCH=main`.
- `git fetch` must work without prompting for a password. If your manual
  `git pull` already works non-interactively, you're set. If it ever prompts,
  cache the credential once with `git config --global credential.helper store`
  and do one manual `git pull`.
