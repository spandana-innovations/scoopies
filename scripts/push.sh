#!/usr/bin/env bash
#
# Push changes to Git for auto-deploy.
#
# The Oracle server polls the remote (scripts/deploy.sh) and hard-resets to
# whatever it finds, so "shipping" is just: commit + push. This script wraps
# that into one command with a few guard rails.
#
#   ./scripts/push.sh "Add Sundaes category"   # stage all, commit, push
#   ./scripts/push.sh                           # same, opens an editor for the message
#   npm run push -- "your message"              # via npm
#
#   MSG="quick fix" ./scripts/push.sh           # message via env var
#   BRANCH=main ./scripts/push.sh "…"           # push a specific branch
#   DRY_RUN=1 ./scripts/push.sh "…"             # show what would happen, don't push
#
# It refuses to push if the build or type-check fails, so a broken commit never
# reaches the server. Skip that with SKIP_CHECKS=1 (not recommended).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_DIR"

log() { printf '\033[1;35m▶\033[0m %s\n' "$*"; }
err() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; }

# Must be inside a git repo.
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || {
  err "Not a git repository. Run 'git init' and add a remote first."
  exit 1
}

BRANCH="${BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

# Commit message: first arg, or $MSG, or fall through to git's editor.
MESSAGE="${1:-${MSG:-}}"

# Nothing to do?
if git diff --quiet && git diff --cached --quiet && [ -z "$(git ls-files --others --exclude-standard)" ]; then
  # No local changes — but the local branch might still be ahead of the remote.
  if git rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1 \
     && [ "$(git rev-list --count '@{u}'..HEAD)" -eq 0 ]; then
    log "Nothing to commit and remote is already up to date. Done."
    exit 0
  fi
  log "No new changes to commit; will push existing commits."
else
  log "Staging all changes on '$BRANCH'…"
  git add -A
fi

# Guard: don't ship a broken build. Type-check + build (skippable).
if [ "${SKIP_CHECKS:-0}" != "1" ]; then
  log "Type-checking…"
  npm run --silent typecheck
  log "Building…"
  npm run --silent build
else
  log "SKIP_CHECKS=1 — skipping type-check and build (careful!)."
fi

# Commit only if there is something staged.
if ! git diff --cached --quiet; then
  if [ -n "$MESSAGE" ]; then
    git commit -m "$MESSAGE"
  else
    git commit   # opens the configured editor
  fi
else
  log "No staged changes to commit."
fi

REMOTE_REF="origin/$BRANCH"
AHEAD="$(git rev-list --count "$REMOTE_REF..HEAD" 2>/dev/null || echo '?')"
log "Branch '$BRANCH' is $AHEAD commit(s) ahead of $REMOTE_REF."

if [ "${DRY_RUN:-0}" = "1" ]; then
  log "DRY_RUN=1 — not pushing. Would run: git push origin $BRANCH"
  git --no-pager log --oneline "$REMOTE_REF..HEAD" 2>/dev/null || true
  exit 0
fi

log "Pushing to origin/$BRANCH…"
git push origin "$BRANCH"

log "Pushed. The server will pick this up on its next deploy poll."
log "To deploy immediately, on the server run:  ./scripts/deploy.sh"
