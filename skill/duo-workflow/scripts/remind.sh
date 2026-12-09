#!/usr/bin/env bash
# remind.sh <board-dir> <ticket>: nudges for a gate left waiting on the user.
#   - once when a gate has waited an hour (DUO_REMIND_AFTER seconds, default 3600);
#   - once a day at the end of the day (from DUO_EOD_HOUR, default 17, local) while still open.
# What was sent is kept in <board-dir>/.reminded, so each nudge goes out once.
# Env for tests: DUO_NOW (epoch seconds), DUO_HOUR (local hour), DUO_NOTIFY (default osascript).
set -uo pipefail
dir="${1:?usage: remind.sh <board-dir> <ticket>}"
ticket="${2:?usage: remind.sh <board-dir> <ticket>}"
NOTIFY="${DUO_NOTIFY:-osascript}"
now="${DUO_NOW:-$(date +%s)}"
hour="${DUO_HOUR:-$(date +%H)}"
after="${DUO_REMIND_AFTER:-3600}"
eod="${DUO_EOD_HOUR:-17}"
sent="$dir/.reminded"

gate="$(jq -r '.gate // ""' "$dir/claude.json" 2>/dev/null)"
gate_at="$(jq -r '.gate_at // ""' "$dir/claude.json" 2>/dev/null)"
[[ -n "$gate" && -n "$gate_at" ]] || exit 0
touch "$sent"

as_text() { local s="${1//\\/\\\\}"; printf '%s' "${s//\"/\\\"}"; }
nudge() {
  "$NOTIFY" -e "display notification \"$(as_text "$2")\" with title \"$(as_text "$1")\" sound name \"Basso\"" >/dev/null 2>&1 || true
}

t0="$(date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$gate_at" +%s 2>/dev/null || date -u -d "$gate_at" +%s 2>/dev/null || echo "")"
if [[ -n "$t0" ]] && (( now - t0 >= after )) && ! grep -qxF "hour|$gate_at" "$sent"; then
  nudge "$ticket: still waiting on you ($(( (now - t0) / 3600 ))h)" "$gate"
  echo "hour|$gate_at" >>"$sent"
fi

today="$(date -r "$now" +%F 2>/dev/null || date -d "@$now" +%F)"
if (( 10#$hour >= eod )) && ! grep -qxF "eod|$gate_at|$today" "$sent"; then
  nudge "$ticket: still waiting on you at the end of the day" "$gate"
  echo "eod|$gate_at|$today" >>"$sent"
fi
