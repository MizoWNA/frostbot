#!/bin/sh
# Ship an update: syntax-check, commit everything, push to GitHub, then restart the hosted bot
# (Bot-Hosting pulls the latest main on every restart).
#   npm run ship -- "what changed"
set -e
cd "$(dirname "$0")/.."
[ -f .env ] && { set -a; . ./.env; set +a; }

for f in $(find src scripts supabase/functions/_shared -name '*.js'); do node --check "$f"; done

if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git commit -q -m "${1:-update}"
fi
git push -q
echo "pushed $(git rev-parse --short HEAD) to GitHub"

# Bot-Hosting auto-pulls main on every restart, so a restart through their API deploys the push.
if [ -n "$PANEL_API_KEY" ] && [ -n "$PANEL_DEPLOYMENT_ID" ]; then
  if curl -fsS -m 120 -o /dev/null -X POST "${PANEL_URL:-https://bot-hosting.net/api/v1}/deployments/$PANEL_DEPLOYMENT_ID/power" \
    -H "Authorization: Bearer $PANEL_API_KEY" -H "Content-Type: application/json" -H "Accept: application/json" \
    -d '{"action":"restart"}'; then
    echo "hosted bot restarted on the new code"
  else
    echo "restart request failed: restart the bot in the panel to load the update"
  fi
else
  echo "PANEL_API_KEY / PANEL_DEPLOYMENT_ID not set in .env: restart the bot in the panel to load the update"
fi
