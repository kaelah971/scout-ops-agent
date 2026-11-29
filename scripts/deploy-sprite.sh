#!/usr/bin/env bash
# Deploy SCOUT onto a Fly Sprite.
#
#   SCOUT_PROJECT_KEY=... SCOUT_ADMIN_TOKEN=... ./scripts/deploy-sprite.sh
#
# Optional env passed through to the service when present:
#   JEV_CONNECTOR_URL, PINECONE_CONNECTOR_URL, SPRITE_TOKEN, SCOUT_TARGET_SPRITE
#
# Requires the sprite CLI (v0.0.1-rc48 or newer) already logged in: `sprite login`.
set -euo pipefail

SCOUT_SPRITE="${SCOUT_SPRITE:-scout}"
TARGET_SPRITE="${SCOUT_TARGET_SPRITE:-scout-target}"
: "${SCOUT_PROJECT_KEY:?set SCOUT_PROJECT_KEY}"
: "${SCOUT_ADMIN_TOKEN:?set SCOUT_ADMIN_TOKEN}"

here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"

say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

command -v sprite >/dev/null || { echo "sprite CLI not on PATH. See docs/DEPLOY.md step 1."; exit 1; }

say "Checking CLI auth"
sprite list >/dev/null

say "Creating Sprites (skipped if they already exist)"
for name in "$SCOUT_SPRITE" "$TARGET_SPRITE"; do
  if sprite list 2>/dev/null | grep -qE "^[[:space:]]*(\*|[0-9]+[.)])?[[:space:]]*$name\b"; then
    echo "  $name already exists"
  else
    sprite create "$name" --skip-console
  fi
done

say "Packing the working tree"
# Only tracked files: no node_modules, no local database.
git archive --format=tar HEAD -o /tmp/scout-src.tar
echo "  $(du -h /tmp/scout-src.tar | cut -f1) tarball"

say "Uploading to $SCOUT_SPRITE"
sprite file push -s "$SCOUT_SPRITE" /tmp/scout-src.tar /home/sprite/scout-src.tar
sprite exec -s "$SCOUT_SPRITE" -- bash -c 'mkdir -p /home/sprite/scout && tar xf /home/sprite/scout-src.tar -C /home/sprite/scout && rm /home/sprite/scout-src.tar'

say "Checking Node inside the Sprite"
nodev=$(sprite exec -s "$SCOUT_SPRITE" -- node --version 2>/dev/null | tr -d '\r' || true)
echo "  node $nodev"
# SCOUT runs TypeScript directly, which needs Node 22.18+ / 23+.
case "$nodev" in
  v2[4-9]*|v3*) echo "  ok" ;;
  *)
    echo "  installing Node 24"
    sprite exec -s "$SCOUT_SPRITE" -- bash -c 'curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - >/dev/null && sudo apt-get install -y nodejs >/dev/null && node --version'
    ;;
esac

say "Installing dependencies"
sprite exec -s "$SCOUT_SPRITE" --dir /home/sprite/scout -- bash -c 'npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -3'

say "Creating the service"
env_pairs="SCOUT_PROJECT_KEY=$SCOUT_PROJECT_KEY,SCOUT_ADMIN_TOKEN=$SCOUT_ADMIN_TOKEN,SCOUT_DATA_DIR=/home/sprite/scout/data/pg,SCOUT_PUBLIC_URL=${SCOUT_PUBLIC_URL:-},SCOUT_TARGET_SPRITE=$TARGET_SPRITE"
[ -n "${JEV_CONNECTOR_URL:-}" ]      && env_pairs="$env_pairs,TYPESAFE_CONNECTOR_URL=$JEV_CONNECTOR_URL"
[ -n "${PINECONE_CONNECTOR_URL:-}" ] && env_pairs="$env_pairs,PINECONE_CONNECTOR_URL=$PINECONE_CONNECTOR_URL"
[ -n "${SPRITE_TOKEN:-}" ]           && env_pairs="$env_pairs,SPRITE_TOKEN=$SPRITE_TOKEN"
[ -n "${GITHUB_CONNECTOR_URL:-}" ]   && env_pairs="$env_pairs,GITHUB_CONNECTOR_URL=$GITHUB_CONNECTOR_URL"
[ -n "${GITHUB_REPO:-}" ]            && env_pairs="$env_pairs,GITHUB_REPO=$GITHUB_REPO"

if sprite exec -s "$SCOUT_SPRITE" -- sprite-env services get scout >/dev/null 2>&1; then
  echo "  service exists; restarting with the current env"
  sprite exec -s "$SCOUT_SPRITE" -- sprite-env services delete scout >/dev/null 2>&1 || true
fi
sprite exec -s "$SCOUT_SPRITE" -- sprite-env services create scout \
  --cmd node --args "src/server.ts" --dir /home/sprite/scout --http-port 8080 \
  --env "$env_pairs" --duration 8s

say "Making the URL public (the app has its own token auth)"
sprite url update -s "$SCOUT_SPRITE" --auth public || \
  sprite config update -s "$SCOUT_SPRITE" --url-auth public

url=$(sprite url -s "$SCOUT_SPRITE" 2>/dev/null | grep -oE 'https://[^ ]+' | head -1 || true)
say "SCOUT is up"
echo "  url:         $url"
echo "  admin token: $SCOUT_ADMIN_TOKEN"
echo
echo "Run the demo agent on the target Sprite:"
echo "  sprite exec -s $TARGET_SPRITE --env SCOUT_URL=$url,SCOUT_PROJECT_KEY=$SCOUT_PROJECT_KEY,SPRITE_NAME=$TARGET_SPRITE -- bash -c 'cd /home/sprite/scout && node examples/demo-agent.ts all'"
