#!/usr/bin/env bash
set -euo pipefail

# Capture reproducible BiggerFish UI screenshots with Vercel Agent Browser.
# Usage: scripts/capture-ui.sh [base-url] [query] [domain] [out-dir]
BASE_URL="${1:-${BIGGERFISH_URL:-http://127.0.0.1:4137}}"
BASE_URL="${BASE_URL%/}"
QUERY="${2:-TinyFish TinySearch API reference purpose}"
DOMAIN="${3:-docs.tinyfish.ai}"
OUT_DIR="${4:-docs/screenshots}"

BIN="${AGENT_BROWSER_BIN:-}"
if [ -z "$BIN" ]; then
  BIN="$(command -v agent-browser || true)"
fi
if [ -z "$BIN" ] && [ -x "$HOME/.local/share/opencode-v2-tools/relay-20260926-live/agent-browser" ]; then
  BIN="$HOME/.local/share/opencode-v2-tools/relay-20260926-live/agent-browser"
fi
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then
  echo "agent-browser CLI not found. Set AGENT_BROWSER_BIN or install Vercel Agent Browser." >&2
  exit 1
fi

HOST="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.urlparse(sys.argv[1]).hostname)' "$BASE_URL")"
CONFIG="${AGENT_BROWSER_FRESH_CONFIG:-$HOME/.config/opencode-v2/agent-browser/qa-fresh.json}"
SESSION="${AGENT_BROWSER_SESSION:-bf-ui-shots-$$}"
OUT_DIR="${OUT_DIR%/}"
mkdir -p "$OUT_DIR"

URL="$(python3 -c 'import sys,urllib.parse; base,q,d=sys.argv[1:4]; print(base+"/ui?"+urllib.parse.urlencode({"q":q,"domain":d,"profile":"balanced"}))' "$BASE_URL" "$QUERY" "$DOMAIN")"

run() {
  "$BIN" --session "$SESSION" --config "$CONFIG" --allowed-domains "$HOST" --restore-save never "$@"
}

cleanup() {
  run close >/dev/null 2>&1 || true
}
trap cleanup EXIT

run set viewport 1440 1000 >/dev/null
run open "$URL" >/dev/null
run wait ".result-card" >/dev/null
run wait 800 >/dev/null || true
run screenshot "$OUT_DIR/ui-desktop.png" >/dev/null
run screenshot --full "$OUT_DIR/ui-desktop-full.png" >/dev/null
run set viewport 430 932 >/dev/null
run screenshot "$OUT_DIR/ui-narrow.png" >/dev/null
echo "Saved screenshots to $OUT_DIR (query: $QUERY; domain: $DOMAIN)"
