#!/usr/bin/env bash
# quickwins.sh: the daily pick of small tickets for Herdr's Progress page.
# Reads every open ticket assigned to you that hasn't started (Triage, Backlog, Todo) with its
# description, asks a read-only Claude (Read, Grep and Glob only: no shell, no edits) to trace
# the code and pick the quickest wins, and writes ~/.herdr/quickwins.json. An unusable answer
# keeps the previous picks. Run daily at 8:45 on weekdays by launchd (local.duo.quickwins).
# Tickets dismissed on the Progress page ("not interested", ~/.herdr/quickwins-dismissed.json) are
# never offered. The agent returns a ranked list with spares; the page shows the top three left.
# Env: QW_OUT, QW_LINEAR (linear.sh), QW_CLAUDE (claude), QW_ROOT (where the repos live), QW_LOG,
#      QW_DISMISSED.
set -euo pipefail

OUT="${QW_OUT:-$HOME/.herdr/quickwins.json}"
LINEAR="${QW_LINEAR:-$(dirname "$0")/linear.sh}"
CLAUDE="${QW_CLAUDE:-claude}"
ROOT="${QW_ROOT:-$HOME/Developer/work}"
LOG="${QW_LOG:-$HOME/.herdr/quickwins.log}"
DISMISSED="${QW_DISMISSED:-$HOME/.herdr/quickwins-dismissed.json}"
mkdir -p "$(dirname "$OUT")" "$(dirname "$LOG")"
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$LOG"; }
fail() { log "failed: $*"; echo "quickwins.sh: $*" >&2; exit 1; }

all="$("$LINEAR" details 2>>"$LOG")" || fail "couldn't read tickets from Linear"
dismissed="$(jq -c '[.[]?.id]' "$DISMISSED" 2>/dev/null || echo '[]')"
open="$(jq -c --argjson d "$dismissed" '[.[] | select(.stateType == "triage" or .stateType == "backlog" or .stateType == "unstarted")
  | select(.id as $i | $d | index($i) | not)]' <<<"$all")"
[[ "$(jq 'length' <<<"$open")" -gt 0 ]] || { log "no unstarted tickets"; jq -n '{generated_at: (now | todate), picks: []}' >"$OUT"; exit 0; }

prompt="You pick quick wins for an engineer's week. Below are their Linear tickets that haven't started (JSON).
The code is in the current folder: one folder per repo (e.g. core, app, platform). You can only read and search.

For each ticket that looks small, find where the change would go and judge how big it really is.
Pick up to 9 tickets that are genuinely quick: a clear ask, a contained change, no product decision,
no migration or data change, no new dependency. Order them best first (smallest and clearest);
the engineer sees the top three and can dismiss any to see the next.

Answer with ONLY this JSON, nothing else:
{\"picks\": [{\"id\": \"<ticket id>\", \"size\": \"~30 min | ~1 h | ~2 h | ~half day\", \"files\": <number of files>,
  \"area\": \"<repo> · <main file or area>\", \"why\": \"<one short sentence: why it's quick, citing what you found>\"}]}

Tickets:
$open"

started="$(date +%s)"
reply="$(cd "$ROOT" && printf '%s' "$prompt" | "$CLAUDE" -p --tools Read Grep Glob --allowedTools Read Grep Glob \
  --no-session-persistence --output-format json 2>>"$LOG")" || fail "claude didn't finish"
text="$(jq -r '.result // empty' <<<"$reply" 2>/dev/null)"
# The answer may come wrapped in a ```json fence or a sentence: take the outermost {...}.
json="$(printf '%s' "$text" | awk 'BEGIN{s=0} /\{/{s=1} s{print}' | sed -n '1,/^[[:space:]]*```[[:space:]]*$/p' | sed '/^[[:space:]]*```/d')"
json="${json#"${json%%\{*}"}"
picks="$(jq -c --argjson open "$open" '
  ($open | map({key: .id, value: .}) | from_entries) as $t
  | [.picks[]? | select(.id | in($t)) | . + {title: $t[.id].title, url: $t[.id].url}] | .[0:9]' <<<"$json" 2>/dev/null)" \
  || fail "unusable answer"
[[ "$(jq 'length' <<<"$picks")" -gt 0 ]] || fail "no usable picks"

tmp="$(mktemp "$OUT.XXXXXX")"
jq -n --argjson p "$picks" --argjson secs "$(( $(date +%s) - started ))" '{generated_at: (now | todate), took_seconds: $secs, picks: $p}' >"$tmp"
mv "$tmp" "$OUT"
log "wrote $(jq 'length' <<<"$picks") picks"
