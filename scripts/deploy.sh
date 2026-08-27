#!/usr/bin/env bash
#
# Auto-deploy for Scoopie's.
#
# Polls the branch that's currently checked out on this machine. When the
# remote has new commits, it hard-resets to them and rebuilds the containers.
# Run on a schedule by scoopies-deploy.timer (see deploy/), or by hand:
#
#   ./scripts/deploy.sh          # deploy if the branch changed
#   FORCE=1 ./scripts/deploy.sh  # rebuild even if nothing changed
#
# Safe to run repeatedly: it's a no-op when the branch is already up to date,
# and a file lock prevents two deploys overlapping. Runtime state (.env, the
# data/ auth_state/ uploads/ volumes) is gitignored, so a hard reset never
# touches your database, WhatsApp session, or uploaded images.

set -euo pipefail

# Resolve the repo from this script's own location, so the path isn't hardcoded.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

# Only one deploy at a time.
exec 9>"/tmp/scoopies-deploy.lock"
flock -n 9 || { echo "$(date -Is) deploy already running; skipping"; exit 0; }

log() { echo "$(date -Is) $*"; }

# Follow whatever branch is checked out (override with DEPLOY_BRANCH=... if needed).
BRANCH="${DEPLOY_BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

git fetch --quiet origin "$BRANCH"
LOCAL="$(git rev-parse HEAD)"
REMOTE="$(git rev-parse "origin/$BRANCH")"

if [ "$LOCAL" = "$REMOTE" ] && [ "${FORCE:-0}" != "1" ]; then
  # Up to date — nothing to do.
  exit 0
fi

log "Deploying $BRANCH: ${LOCAL:0:7} -> ${REMOTE:0:7}"
git reset --hard "origin/$BRANCH"

# Rebuild + restart only the app; Caddy keeps running and its cert is untouched.
docker compose up -d --build

# Reclaim space from old image layers (important on the small free-tier disk).
docker image prune -f >/dev/null 2>&1 || true

log "Deploy complete: now at $(git rev-parse --short HEAD)"
