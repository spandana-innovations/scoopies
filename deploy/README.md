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

## Database backups

A daily timer takes a consistent SQLite backup (rotated, newest 14 kept) into
`./backups`. Install once on the VPS:

```bash
cd ~/scoopies
sudo cp deploy/scoopies-backup.service deploy/scoopies-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now scoopies-backup.timer
```

Everyday use:
```bash
systemctl list-timers scoopies-backup.timer     # when it next runs
sudo systemctl start scoopies-backup.service     # back up right now
ls -lh ~/scoopies/backups                        # see backups
journalctl -u scoopies-backup.service -f         # watch a run
```

Restore (stop app, swap the file in, restart):
```bash
cd ~/scoopies
sudo docker compose stop scoopies
cp backups/scoopies-YYYYMMDD-HHMM.sqlite data/scoopies.sqlite
sudo docker compose up -d scoopies
```

> These backups live on the same server. To survive losing the VM, copy them
> off-box too — e.g. a nightly `rsync`/`scp` to another machine, or upload to
> Oracle Object Storage. Ask and I'll add an off-box copy step.

## Notes

- The script follows whatever branch is checked out. To pin a specific branch,
  set `DEPLOY_BRANCH` in the service file's `[Service]` section, e.g.
  `Environment=DEPLOY_BRANCH=main`.
- `git fetch` must work without prompting for a password. If your manual
  `git pull` already works non-interactively, you're set. If it ever prompts,
  cache the credential once with `git config --global credential.helper store`
  and do one manual `git pull`.
