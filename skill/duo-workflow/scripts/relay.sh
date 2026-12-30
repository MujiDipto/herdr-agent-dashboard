#!/usr/bin/env bash
# Live-watch relay for duo-workflow: pings the ChatGPT watch checker when Claude
# finishes a turn, and every <interval> seconds while Claude keeps working.
# A ping skipped because the checker is busy (or a failed send) stays pending and is sent
# as one catch-up ping once the checker is free. Beats to the board every minute so the
# board can show the relay is alive. Ends when Claude's terminal ends; retries hc errors.
#   relay.sh <claude-terminal> <watch-checker-terminal> [interval-seconds=300]
# Pings only when Claude did something the watch could judge (used a tool, or changed a
# worktree), never while a stop is active, and no periodic pings while the checkpoint
# reviewer is busy. When activity can't be read, it pings anyway (fails open).
# Env: DUO_TICKET (ticket ID, for the board), DUO_HC (hc binary), DUO_BOARD (board.sh),
#      DUO_BOARD_DIR (board folder: checker.json, sessions), DUO_WORKTREE_GLOB (the ticket's worktrees),
#      DUO_NOTIFY (notifier, default osascript: macOS notifications for new stops and gates),
#      DUO_LOG_CMD (ticket-log.sh: rebuilds the ticket's master log), DUO_LSOF (lsof),
#      DUO_REMIND (remind.sh: nudges for gates left waiting), DUO_RELAY_POLL (seconds between checks, default 5),
#      DUO_RELAY_LOG (log file; default ~/.herdr/checker/$DUO_TICKET/relay.log).
set -euo pipefail

HC="${DUO_HC:-$HOME/.local/bin/hc}"
BOARD="${DUO_BOARD:-$HOME/.claude/skills/duo-workflow/scripts/board.sh}"
TICKET="${DUO_TICKET:-}"
POLL="${DUO_RELAY_POLL:-5}"
LOG="${DUO_RELAY_LOG:-$HOME/.herdr/checker/${TICKET:-unknown}/relay.log}"
BOARD_DIR="${DUO_BOARD_DIR:-$HOME/.herdr/boards/${TICKET:-unknown}}"
WORKTREE_GLOB="${DUO_WORKTREE_GLOB:-}"
NOTIFY="${DUO_NOTIFY:-osascript}"
LOG_CMD="${DUO_LOG_CMD:-$HOME/.claude/skills/duo-workflow/scripts/ticket-log.sh}"
LSOF="${DUO_LSOF:-lsof}"
REMIND="${DUO_REMIND:-$(dirname "$0")/remind.sh}"
BEAT_EVERY=60
LOG_EVERY=300

[[ $# -ge 2 && $# -le 3 ]] || { echo "usage: relay.sh <claude-terminal> <watch-checker-terminal> [interval-seconds]" >&2; exit 2; }
claude="$1"
watch="$2"
interval="${3:-300}"
[[ "$interval" =~ ^[0-9]+$ ]] || { echo "relay.sh: interval must be whole seconds" >&2; exit 2; }
mkdir -p "$(dirname "$LOG")"

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*" >>"$LOG"; }
board() { if [[ -n "$TICKET" ]]; then "$BOARD" relay "$TICKET" "$1" >/dev/null 2>&1 || log "board $1 failed"; fi; }

# activity: a signature of what Claude has done. It changes when the newest transcript
# gains tool calls or a worktree's status/diff changes. Unreadable means "changed".
activity() {
  local transcript="" wt
  if [[ -f "$BOARD_DIR/sessions" ]]; then transcript="$(tail -1 "$BOARD_DIR/sessions")"; fi
  if [[ -z "$transcript" || ! -f "$transcript" ]]; then echo "unknown-$RANDOM-$(date +%s)"; return; fi
  {
    grep -c '"type":"tool_use"' "$transcript" || true
    if [[ -n "$WORKTREE_GLOB" ]]; then
      for wt in $WORKTREE_GLOB; do
        if [[ -e "$wt/.git" ]]; then
          git --no-optional-locks -C "$wt" status --porcelain 2>/dev/null || true
          git --no-optional-locks -C "$wt" diff 2>/dev/null || true
        fi
      done
    fi
  } | shasum | cut -d' ' -f1
}
checker_field() { jq -r "$1" "$BOARD_DIR/checker.json" 2>/dev/null || echo ""; }
stop_active() { [[ "$(checker_field '.stop != null')" == "true" ]]; }
reviewing() { [[ "$(checker_field '.state')" == "reviewing" ]]; }

# notify <title> <body>: a macOS notification, so stops and gates reach the user in any
# Herdr layout (or with Herdr closed). AppleScript strings: escape \ and ".
as_text() { local s="${1//\\/\\\\}"; printf '%s' "${s//\"/\\\"}"; }
notify() {
  "$NOTIFY" -e "display notification \"$(as_text "$2")\" with title \"$(as_text "$1")\" sound name \"Basso\"" >/dev/null 2>&1 || log "notify failed"
}
last_stop_at=""
last_gate_at=""
# alert_check: one notification per new stop (by stop.at) and per new gate (by gate_at).
alert_check() {
  local stop_at gate_at
  stop_at="$(checker_field '.stop.at // ""')"
  if [[ -n "$stop_at" && "$stop_at" != "$last_stop_at" ]]; then
    notify "${TICKET} stopped by ChatGPT" "$(checker_field '.stop.reason // ""')"
  fi
  last_stop_at="$stop_at"
  gate_at="$(jq -r '.gate_at // ""' "$BOARD_DIR/claude.json" 2>/dev/null || echo "")"
  if [[ -n "$gate_at" && "$gate_at" != "$last_gate_at" ]]; then
    notify "${TICKET}: Claude is waiting on you" "$(jq -r '.gate // ""' "$BOARD_DIR/claude.json" 2>/dev/null)"
  fi
  last_gate_at="$gate_at"
  # A gate left waiting: nudge again after an hour and at the end of the day (remind.sh).
  if [[ -n "$TICKET" ]]; then DUO_NOTIFY="$NOTIFY" "$REMIND" "$BOARD_DIR" "$TICKET" || log "remind failed"; fi
}

# The master log (ticket-notes/tickets/<ID>/log/) is rebuilt every 5 minutes and when Claude ends.
rebuild_log() {
  if [[ -n "$TICKET" ]]; then "$LOG_CMD" "$TICKET" >/dev/null 2>&1 || log "log build failed"; fi
}
# ChatGPT's session files, for the master log: lsof on each ChatGPT terminal's process.
watch_pid=""
review_pid=""
# A terminal's pid never changes: look each up once.
pid_of() { "$HC" get "$1" --json 2>/dev/null | jq -r '.pid // empty' 2>/dev/null || true; }
record_codex_sessions() {
  local role pid path lower
  lower="$(tr '[:upper:]' '[:lower:]' <<<"$TICKET")"
  if [[ -z "$watch_pid" ]]; then watch_pid="$(pid_of "$watch")"; fi
  if [[ -z "$review_pid" ]]; then review_pid="$(pid_of "$lower-checker")"; fi
  for pair in "watch $watch_pid" "review $review_pid"; do
    role="${pair%% *}"; pid="${pair#* }"
    [[ -n "$pid" ]] || continue
    path="$("$LSOF" -p "$pid" -Fn 2>/dev/null | sed -n 's/^n//p' | grep -E '/sessions/.*rollout-.*\.jsonl$' | head -1 || true)"
    [[ -n "$path" ]] || continue
    if ! grep -qxF "$role $path" "$BOARD_DIR/codex-sessions" 2>/dev/null; then echo "$role $path" >>"$BOARD_DIR/codex-sessions"; fi
  done
}
finish() {
  log "$1"
  rebuild_log
  exit 0
}

pending=""
# ping <reason>: send now, or keep it pending if the checker is busy or the send fails.
ping() {
  local busy
  busy="$("$HC" get "$watch" --json 2>/dev/null | jq -r '.status.state // ""' || true)"
  if [[ "$busy" == "working" ]]; then
    log "skipped: checker working ($1); pending"
    pending="$1"
    return
  fi
  if "$HC" send "$watch" "watch ping: $1" >/dev/null 2>&1; then
    log "pinged: $1"
    pending=""
    board ping
  else
    log "send failed ($1); pending"
    pending="$1"
  fi
}

# get_claude: prints Claude's hc record. Exit 3 = gone for good; 1 = a passing error.
get_claude() {
  local out rc=0
  out="$("$HC" get "$claude" --json 2>/dev/null)" || rc=$?
  if [[ $rc -eq 3 ]]; then return 3; fi
  if [[ $rc -ne 0 ]]; then return 1; fi
  echo "$out"
}

rc=0
info="$(get_claude)" || rc=$?
if [[ $rc -eq 3 ]]; then finish "claude gone at start"; fi
if [[ $rc -ne 0 ]]; then info='{}'; fi
last_turn="$(jq -r '.turn // 0' <<<"$info")"
last_activity="start" # the first turn end always gets a look (tools may predate the relay)
last_ping="$(date +%s)"
last_beat="$last_ping"
board beat
record_codex_sessions
rebuild_log
last_log="$last_ping"
log "relay started: claude=$claude watch=$watch interval=${interval}s turn=$last_turn"

for (( ; ; )); do
  rc=0
  info="$(get_claude)" || rc=$?
  if [[ $rc -eq 3 ]]; then finish "claude gone"; fi
  alert_check
  now="$(date +%s)"
  if (( now - last_beat >= BEAT_EVERY )); then last_beat="$now"; board beat; record_codex_sessions; fi
  if (( now - last_log >= LOG_EVERY )); then last_log="$now"; rebuild_log; fi
  if [[ $rc -ne 0 ]]; then
    log "hc error; retrying"
    sleep "$POLL"
    continue
  fi
  if [[ "$(jq -r '.state' <<<"$info")" != "live" ]]; then finish "claude ended"; fi
  turn="$(jq -r '.turn // 0' <<<"$info")"
  state="$(jq -r '.status.state // ""' <<<"$info")"
  if stop_active; then
    # Claude is halted; its replies about the stop are not worth a look.
    if (( turn > last_turn )); then last_turn="$turn"; last_activity="$(activity)"; fi
    pending=""
  elif (( turn > last_turn )); then
    last_turn="$turn"
    last_ping="$now"
    act="$(activity)"
    if [[ "$act" != "$last_activity" ]]; then
      last_activity="$act"
      ping "turn ended"
    else
      log "quiet turn: no tools, no changes; no ping"
    fi
  elif [[ "$state" == "working" ]] && (( now - last_ping >= interval )); then
    last_ping="$now"
    act="$(activity)"
    if reviewing; then
      log "periodic skipped: checker reviewing"
    elif [[ "$act" != "$last_activity" ]]; then
      last_activity="$act"
      ping "periodic"
    fi
  elif [[ -n "$pending" ]]; then
    ping "catch-up"
  fi
  sleep "$POLL"
done
