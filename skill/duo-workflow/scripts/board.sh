#!/usr/bin/env bash
# shellcheck disable=SC2016  # jq filters use $vars on purpose
# Board state for a duo-workflow ticket: what the Herdr board shows.
# Claude writes claude.json; the ChatGPT checker writes checker.json.
# Usage: board.sh <command> <TICKET-ID> [args]   (see usage below)
set -euo pipefail

# Under ~/.herdr, not ticket-notes: the checker may write here, and must not be able to
# write Claude's plan files or other tickets' notes.
ROOT="${DUO_BOARD_ROOT:-$HOME/.herdr/boards}"

usage() {
  cat >&2 <<'EOF'
usage: board.sh <command> <TICKET-ID> [args]
  Claude:  init <ID> <title> | title <ID> <title> | session <ID> <transcript-path> | phase <ID> <1-8> <name> | gate <ID> <text>|--clear | clear-stop <ID>
           ask <ID> <question> <option>... (a leading * marks the recommended option; cleared with the gate)
           criteria <ID> add <text> | criteria <ID> mark <n> done|now|open [note] | tests <ID> <pass> <total>
           pr <ID> <repo> <number> (the ticket's pull request, after Ship opens it)
  Person:  feedback <ID> needed|not_needed [note] (did the gate waiting now really need them?)
  Checker: state <ID> watching|reviewing|idle | model <ID> <name> | watch <ID> watching|idle
  Relay:   relay <ID> beat|ping
           verdict <ID> <phase> <n> PASS|CONCERNS|STOP|SKIPPED <report-path>
           stop <ID> <reason> <evidence> | edits <ID> true|false
           gate-decision <ID> <phase> APPROVE|ESCALATE <reason>
EOF
  exit 2
}

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# lock <dir>: a mkdir lock, so concurrent writers never lose each other's changes.
# A lock older than 10 s was left by a killed writer: break it.
lock() {
  local tries=0
  local made
  made="$(stat -f %m "$1/.lock" 2>/dev/null || echo "")"
  if [[ -n "$made" ]] && (( $(date +%s) - made > 10 )); then rmdir "$1/.lock" 2>/dev/null || true; fi
  until mkdir "$1/.lock" 2>/dev/null; do
    tries=$((tries + 1))
    if [[ $tries -gt 500 ]]; then echo "board.sh: lock busy: $1/.lock" >&2; exit 1; fi
    sleep 0.01
  done
  trap 'rmdir "'"$1"'/.lock" 2>/dev/null || true' EXIT
}

# update <file> <jq filter> [jq args...]: atomic read-modify-write that stamps updated_at.
update() {
  local file="$1" filter="$2" tmp
  shift 2
  tmp="$(mktemp "$file.XXXXXX")"
  jq "$@" --arg now "$(now)" "($filter) | .updated_at = \$now" "$file" >"$tmp"
  mv "$tmp" "$file"
}

[[ $# -ge 2 ]] || usage
cmd="$1"
id="$2"
shift 2
[[ "$id" =~ ^[A-Z]+-[0-9]+$ ]] || usage
dir="$ROOT/$id"
claude="$dir/claude.json"
checker="$dir/checker.json"

if [[ "$cmd" == "init" ]]; then
  [[ $# -eq 1 ]] || usage
  mkdir -p "$dir/reports"
  lock "$dir"
  if [[ ! -f "$claude" ]]; then
    jq -n --arg id "$id" --arg title "$1" --arg now "$(now)" \
      '{ticket: $id, title: $title, phase: 1, phase_name: "Intake", phase_log: [{n: 1, name: "Intake", at: $now}], gate: null, stop_cleared_at: null, updated_at: $now}' >"$claude"
  fi
  if [[ ! -f "$checker" ]]; then
    jq -n --arg now "$(now)" \
      '{state: "idle", model: null, verdicts: [], stop: null, edits_detected: false,
        watch_state: "idle", watch_at: null, relay_at: null, ping_at: null, gate_decisions: [], updated_at: $now}' >"$checker"
  fi
  echo "$dir"
  exit 0
fi

[[ -f "$claude" && -f "$checker" ]] || { echo "board.sh: $id has no board; run init first" >&2; exit 2; }
lock "$dir"

logged="$*" # before any shift below
case "$cmd" in
  phase)
    [[ $# -eq 2 && "$1" =~ ^[1-8]$ ]] || usage
    # phase_log: when each phase started, so Herdr can show where the time went.
    update "$claude" 'if .phase == ($p | tonumber) then . else .phase_log = ((.phase_log // []) + [{n: ($p | tonumber), name: $n, at: $now}]) end
      | .phase = ($p | tonumber) | .phase_name = $n' --arg p "$1" --arg n "$2" ;;
  title)
    [[ $# -eq 1 ]] || usage
    update "$claude" '.title = $t' --arg t "$1" ;;
  gate)
    [[ $# -eq 1 ]] || usage
    # gate_at: when Claude started waiting on this gate (kept while the text is unchanged).
    # waits: each stretch spent waiting on the person, logged when the gate clears.
    if [[ "$1" == "--clear" ]]; then update "$claude" '(if .gate_at then .waits = ((.waits // []) + [{from: .gate_at, to: $now}]) else . end) | .gate = null | .gate_at = null | .ask = null'
    else update "$claude" 'if .gate == $g then . else .gate_at = $now end | .gate = $g' --arg g "$1"; fi ;;
  ask)
    # The question behind an escalated gate, with its options, so Home can show and answer it.
    [[ $# -ge 2 ]] || usage
    q="$1"
    shift
    opts="$(jq -n '$ARGS.positional | map(if startswith("*") then {label: .[1:], recommended: true} else {label: ., recommended: false} end)' --args "$@")"
    update "$claude" '.ask = {question: $q, options: $o, at: $now}' --arg q "$q" --argjson o "$opts" ;;
  criteria)
    # The ticket's "done means" list, ticked off as the work proves each item.
    if [[ $# -eq 2 && "$1" == "add" ]]; then
      update "$claude" '.criteria = ((.criteria // []) + [{text: $t, state: "open", note: null}])' --arg t "$2"
    elif [[ ($# -eq 3 || $# -eq 4) && "$1" == "mark" && "$2" =~ ^[1-9][0-9]*$ && "$3" =~ ^(done|now|open)$ ]]; then
      n="$(jq '.criteria // [] | length' "$claude")"
      [[ "$2" -le "$n" ]] || usage
      update "$claude" '.criteria[($i | tonumber) - 1] |= (.state = $s | .note = (if $note == "" then null else $note end))' \
        --arg i "$2" --arg s "$3" --arg note "${4:-}"
    else usage; fi ;;
  tests)
    [[ $# -eq 2 && "$1" =~ ^[0-9]+$ && "$2" =~ ^[0-9]+$ ]] || usage
    update "$claude" '.tests = {pass: ($p | tonumber), total: ($n | tonumber), at: $now}' --arg p "$1" --arg n "$2" ;;
  pr)
    [[ $# -eq 2 && "$2" =~ ^[0-9]+$ ]] || usage
    update "$claude" '.pr = {repo: $r, number: ($n | tonumber), at: $now}' --arg r "$1" --arg n "$2" ;;
  feedback)
    # The person's verdict on the gate waiting now: kept on the board and in one log across
    # tickets ($DUO_FEEDBACK_LOG), with ChatGPT's category and reason, for tuning when to ask.
    [[ ($# -eq 1 || $# -eq 2) && "$1" =~ ^(needed|not_needed)$ ]] || usage
    phase="$(jq -r '.phase // 0' "$claude")"
    report="$dir/reports/gate-$phase.md"
    cat_="$(sed -n 's/^CATEGORY: *//p' "$report" 2>/dev/null | head -1)"
    reason="$(sed -n 's/^REASON: *//p' "$report" 2>/dev/null | head -1)"
    entry="$(jq -c --arg v "$1" --arg note "${2:-}" --arg now "$(now)" --arg id "$id" --arg c "$cat_" --arg r "$reason" \
      '{ticket: $id, phase: .phase, gate: .gate, gate_at: .gate_at, verdict: $v, note: (if $note == "" then null else $note end),
        category: (if $c == "" then null else $c end), reason: (if $r == "" then null else $r end), at: $now}' "$claude")"
    update "$checker" '.feedback = ((.feedback // []) + [$e])' --argjson e "$entry"
    log_file="${DUO_FEEDBACK_LOG:-$HOME/.herdr/gate-feedback.jsonl}"
    mkdir -p "$(dirname "$log_file")"
    echo "$entry" >>"$log_file" ;;
  clear-stop)
    [[ $# -eq 0 ]] || usage
    update "$claude" '.stop_cleared_at = $now'
    update "$checker" '.stop = null' ;;
  state)
    [[ $# -eq 1 && "$1" =~ ^(watching|reviewing|idle)$ ]] || usage
    update "$checker" '.state = $s' --arg s "$1" ;;
  watch)
    [[ $# -eq 1 && "$1" =~ ^(watching|idle)$ ]] || usage
    update "$checker" '.watch_state = $s | .watch_at = $now' --arg s "$1" ;;
  relay)
    [[ $# -eq 1 && "$1" =~ ^(beat|ping)$ ]] || usage
    if [[ "$1" == "ping" ]]; then update "$checker" '.relay_at = $now | .ping_at = $now'
    else update "$checker" '.relay_at = $now'; fi ;;
  model)
    [[ $# -eq 1 ]] || usage
    update "$checker" '.model = $m' --arg m "$1" ;;
  verdict)
    [[ $# -eq 4 && "$1" =~ ^[1-8]$ && "$2" =~ ^[0-9]+$ && "$3" =~ ^(PASS|CONCERNS|STOP|SKIPPED)$ ]] || usage
    update "$checker" '.verdicts += [{phase: ($p | tonumber), n: ($n | tonumber), verdict: $v, report: $r, at: $now}]' \
      --arg p "$1" --arg n "$2" --arg v "$3" --arg r "$4" ;;
  stop)
    [[ $# -eq 2 ]] || usage
    # A stop already active stays as it was: no second alert for the same halt.
    update "$checker" 'if .stop == null then .stop = {reason: $r, evidence: $e, at: $now} else . end' --arg r "$1" --arg e "$2" ;;
  gate-decision)
    # ChatGPT's decision on a gate, made on the user's behalf (approve) or handed to them (escalate).
    [[ $# -eq 3 && "$1" =~ ^[1-8]$ && "$2" =~ ^(APPROVE|ESCALATE)$ ]] || usage
    update "$checker" '.gate_decisions = ((.gate_decisions // []) + [{phase: ($p | tonumber), decision: $d, reason: $r, at: $now}])' \
      --arg p "$1" --arg d "$2" --arg r "$3" ;;
  session)
    # Every Claude session's transcript for this ticket, so the checker sees approvals from earlier sessions.
    [[ $# -eq 1 ]] || usage
    touch "$dir/sessions"
    if ! grep -qxF -- "$1" "$dir/sessions"; then echo "$1" >>"$dir/sessions"; fi ;;
  edits)
    [[ $# -eq 1 && "$1" =~ ^(true|false)$ ]] || usage
    update "$checker" '.edits_detected = ($e == "true")' --arg e "$1" ;;
  *) usage ;;
esac

# One line per successful change (a rejected command exits above), for the timeline and for
# measuring v1 vs v2. Newlines in arguments become spaces so each change stays one line.
# Relay heartbeats are left out: they only prove the relay is alive (relay_at says so) and
# would add a line a minute, all day, to a log the dashboard re-reads.
if [[ "$cmd $logged" != "relay beat" ]]; then
  line="$(now) $cmd $logged"
  echo "${line//$'\n'/ }" >>"$dir/events.log"
fi
