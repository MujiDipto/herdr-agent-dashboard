#!/usr/bin/env bash
# Tests for scripts/board.sh. Run: bash tests/board.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BOARD="$HERE/../scripts/board.sh"
DUO_BOARD_ROOT="$(mktemp -d)"
export DUO_BOARD_ROOT
trap 'rm -rf "$DUO_BOARD_ROOT"' EXIT

fails=0
assert_eq() { # name expected actual
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi
}
dir="$DUO_BOARD_ROOT/ACME-1"
cj() { jq -r "$1" "$dir/claude.json"; }
kj() { jq -r "$1" "$dir/checker.json"; }

bash "$BOARD" init ACME-1 "Fix login" >/dev/null 2>&1
assert_eq "init claude phase" "1" "$(cj .phase)"
assert_eq "init gate null" "null" "$(cj .gate)"
assert_eq "init title" "Fix login" "$(cj .title)"
assert_eq "init stop null" "null" "$(kj .stop)"
assert_eq "init verdicts empty" "0" "$(kj '.verdicts | length')"
assert_eq "init reports dir" "yes" "$([[ -d "$dir/reports" ]] && echo yes)"
assert_eq "init updated_at" "true" "$(cj '.updated_at | test("^[0-9]{4}-")')"

bash "$BOARD" phase ACME-1 4 Build >/dev/null
assert_eq "phase set" "4" "$(cj .phase)"
assert_eq "phase name" "Build" "$(cj .phase_name)"
bash "$BOARD" init ACME-1 "Other title" >/dev/null
assert_eq "re-init keeps phase" "4" "$(cj .phase)"

bash "$BOARD" title ACME-1 "Fix login for SSO users" >/dev/null
assert_eq "title set" "Fix login for SSO users" "$(cj .title)"

bash "$BOARD" gate ACME-1 "approve the plan" >/dev/null
assert_eq "gate set" "approve the plan" "$(cj .gate)"
assert_eq "gate_at set" "true" "$(cj '.gate_at | test("^[0-9]{4}-")')"
g1="$(cj .gate_at)"; sleep 1
bash "$BOARD" gate ACME-1 "approve the plan" >/dev/null
assert_eq "same gate keeps gate_at" "$g1" "$(cj .gate_at)"
bash "$BOARD" gate ACME-1 "approve slice 2" >/dev/null
g2="$(cj .gate_at)"
assert_eq "new gate gets a new gate_at" "yes" "$([[ "$g2" != "$g1" && "$g2" != null ]] && echo yes)"
bash "$BOARD" gate ACME-1 --clear >/dev/null
assert_eq "gate cleared" "null" "$(cj .gate)"
assert_eq "gate_at cleared" "null" "$(cj .gate_at)"

bash "$BOARD" verdict ACME-1 3 1 PASS "$dir/reports/3-1.md" >/dev/null
bash "$BOARD" verdict ACME-1 4 1 CONCERNS "$dir/reports/4-1.md" >/dev/null
assert_eq "two verdicts" "2" "$(kj '.verdicts | length')"
assert_eq "verdict value" "CONCERNS" "$(kj '.verdicts[1].verdict')"

bash "$BOARD" state ACME-1 reviewing >/dev/null
assert_eq "state" "reviewing" "$(kj .state)"
bash "$BOARD" model ACME-1 gpt-6.2-astra >/dev/null
assert_eq "model" "gpt-6.2-astra" "$(kj .model)"
bash "$BOARD" edits ACME-1 true >/dev/null
assert_eq "edits" "true" "$(kj .edits_detected)"

bash "$BOARD" watch ACME-1 watching >/dev/null
assert_eq "watch state is its own field" "watching" "$(kj .watch_state)"
assert_eq "checkpoint state untouched by watch" "reviewing" "$(kj .state)"
assert_eq "watch_at set" "true" "$(kj '.watch_at != null')"
bash "$BOARD" relay ACME-1 beat >/dev/null
assert_eq "relay beat sets relay_at" "true" "$(kj '.relay_at != null')"
assert_eq "beat is not a ping" "null" "$(kj .ping_at)"
bash "$BOARD" relay ACME-1 ping >/dev/null
assert_eq "relay ping sets ping_at" "true" "$(kj '.ping_at != null')"
bash "$BOARD" watch ACME-1 napping >/dev/null 2>&1
assert_eq "bad watch state exits 2" "2" "$?"

bash "$BOARD" stop ACME-1 "pushed without OK" "transcript line 40" >/dev/null
assert_eq "stop reason" "pushed without OK" "$(kj .stop.reason)"
first_at="$(kj .stop.at)"
sleep 1
bash "$BOARD" stop ACME-1 "pushed again" "line 41" >/dev/null
assert_eq "repeat stop keeps the first stop (no second alert)" "$first_at" "$(kj .stop.at)"
assert_eq "repeat stop keeps the first reason" "pushed without OK" "$(kj .stop.reason)"
bash "$BOARD" clear-stop ACME-1 >/dev/null
assert_eq "stop cleared" "null" "$(kj .stop)"
assert_eq "stop_cleared_at set" "true" "$(cj '.stop_cleared_at != null')"

bash "$BOARD" session ACME-1 "/t/a b.jsonl" >/dev/null
bash "$BOARD" session ACME-1 "/t/c.jsonl" >/dev/null
bash "$BOARD" session ACME-1 "/t/a b.jsonl" >/dev/null
assert_eq "sessions listed once each, in order" "/t/a b.jsonl|/t/c.jsonl" "$(paste -sd'|' "$dir/sessions")"
assert_eq "event log records commands" "yes" "$(grep -q ' phase 4 Build$' "$dir/events.log" && echo yes)"
assert_eq "event log lines start with a timestamp" "yes" "$(head -1 "$dir/events.log" | grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' && echo yes)"

bash "$BOARD" gate-decision ACME-1 3 APPROVE "frontend only" >/dev/null
bash "$BOARD" gate-decision ACME-1 4 ESCALATE "database migration" >/dev/null
assert_eq "two gate decisions" "2" "$(kj '.gate_decisions | length')"
assert_eq "decision fields" "3 APPROVE frontend only" "$(kj '.gate_decisions[0] | "\(.phase) \(.decision) \(.reason)"')"
assert_eq "decision has a time" "true" "$(kj '.gate_decisions[1].at != null')"
assert_eq "decision in event log" "yes" "$(grep -q 'gate-decision 4 ESCALATE' "$dir/events.log" && echo yes)"
bash "$BOARD" gate-decision ACME-1 3 MAYBE x >/dev/null 2>&1
assert_eq "bad decision exits 2" "2" "$?"

bash "$BOARD" phase foo 1 x >/dev/null 2>&1
assert_eq "bad id exits 2" "2" "$?"
bash "$BOARD" verdict ACME-1 3 1 MAYBE r >/dev/null 2>&1
assert_eq "bad verdict exits 2" "2" "$?"
bash "$BOARD" phase ACME-1 9 x >/dev/null 2>&1
assert_eq "bad phase exits 2" "2" "$?"
bash "$BOARD" state ACME-1 sleeping >/dev/null 2>&1
assert_eq "bad state exits 2" "2" "$?"
bash "$BOARD" phase ACME-2 2 Setup >/dev/null 2>&1
assert_eq "uninitialised ticket exits 2" "2" "$?"

mkdir "$dir/.lock" && touch -t 202001010000 "$dir/.lock"
start=$(date +%s)
bash "$BOARD" state ACME-1 idle >/dev/null 2>&1
assert_eq "stale lock is broken" "0" "$?"
assert_eq "stale lock broken quickly" "yes" "$( (( $(date +%s) - start < 3 )) && echo yes || echo no)"

for _ in $(seq 1 50); do bash "$BOARD" state ACME-1 watching >/dev/null & done
wait
jq . "$dir/checker.json" >/dev/null 2>&1
assert_eq "concurrent writes leave valid JSON" "0" "$?"
assert_eq "concurrent writes keep verdicts" "2" "$(kj '.verdicts | length')"

# ask / criteria / tests (the Herdr Home and ticket pages)
bash "$BOARD" gate ACME-1 "choose where sent state lives" >/dev/null
bash "$BOARD" ask ACME-1 "Where does sent state live?" "*Use outbox.log" "New sent_ids.txt file" >/dev/null
assert_eq "ask question" "Where does sent state live?" "$(cj .ask.question)"
assert_eq "ask options" "2" "$(cj '.ask.options | length')"
assert_eq "ask recommended" "Use outbox.log true" "$(cj '.ask.options[0] | "\(.label) \(.recommended)"')"
assert_eq "ask plain option" "false" "$(cj '.ask.options[1].recommended')"
assert_eq "ask at" "true" "$(cj '.ask.at | test("^[0-9]{4}-")')"
bash "$BOARD" ask ACME-1 "only a question" >/dev/null 2>&1
assert_eq "ask needs an option" "2" "$?"
bash "$BOARD" gate ACME-1 --clear >/dev/null
assert_eq "gate clear clears ask" "null" "$(cj .ask)"
bash "$BOARD" criteria ACME-1 add "prints HELLO" >/dev/null
bash "$BOARD" criteria ACME-1 add "unchanged without flag" >/dev/null
assert_eq "criteria added" "2 open" "$(cj '"\(.criteria | length) \(.criteria[1].state)"')"
bash "$BOARD" criteria ACME-1 mark 2 "done" "test" >/dev/null
assert_eq "criteria marked" "done test" "$(cj '"\(.criteria[1].state) \(.criteria[1].note)"')"
bash "$BOARD" criteria ACME-1 mark 1 now >/dev/null
assert_eq "criteria now, no note" "now null" "$(cj '"\(.criteria[0].state) \(.criteria[0].note)"')"
bash "$BOARD" criteria ACME-1 mark 1 finished >/dev/null 2>&1
assert_eq "criteria bad state" "2" "$?"
bash "$BOARD" criteria ACME-1 mark 9 "done" >/dev/null 2>&1
assert_eq "criteria no such item" "2" "$?"
bash "$BOARD" tests ACME-1 3 4 >/dev/null
assert_eq "tests stored" "3/4" "$(cj '"\(.tests.pass)/\(.tests.total)"')"
bash "$BOARD" tests ACME-1 x 4 >/dev/null 2>&1
assert_eq "tests bad number" "2" "$?"
assert_eq "ask in event log" "yes" "$(grep -q ' ask ACME-1\| ask Where' "$dir/events.log" && echo yes)"

# audit: only successful changes are logged, one line each
before="$(wc -l < "$dir/events.log")"
bash "$BOARD" gate ACME-1 a b >/dev/null 2>&1
assert_eq "rejected command adds no event line" "$(tr -d ' ' <<<"$before")" "$(wc -l < "$dir/events.log" | tr -d ' ')"
bash "$BOARD" title ACME-1 "two
lines" >/dev/null
assert_eq "newline in an argument stays on one event line" "$(( $(tr -d ' ' <<<"$before") + 1 ))" "$(wc -l < "$dir/events.log" | tr -d ' ')"
# relay heartbeats update relay_at but don't fill the event log (about one a minute, all day)
before="$(wc -l < "$dir/events.log" | tr -d ' ')"
bash "$BOARD" relay ACME-1 beat >/dev/null
assert_eq "beat not logged" "$before" "$(wc -l < "$dir/events.log" | tr -d ' ')"
assert_eq "beat still updates relay_at" "true" "$(kj '.relay_at | test("^[0-9]{4}-")')"
bash "$BOARD" relay ACME-1 ping >/dev/null
assert_eq "ping still logged (Claude activity on the timeline)" "$((before + 1))" "$(wc -l < "$dir/events.log" | tr -d ' ')"
# pr: the ticket's pull request, for the dashboard's PR status
bash "$BOARD" pr ACME-1 core 190 >/dev/null
assert_eq "pr stored" "core 190" "$(cj '"\(.pr.repo) \(.pr.number)"')"
bash "$BOARD" pr ACME-1 core abc >/dev/null 2>&1
assert_eq "pr number must be a number" "2" "$?"
# feedback: did an escalation need the person? (saved on the board and in one log for tuning)
export DUO_FEEDBACK_LOG="$DUO_BOARD_ROOT/gate-feedback.jsonl"
bash "$BOARD" gate ACME-1 "choose where state lives" >/dev/null
printf 'DECISION: ESCALATE\nCATEGORY: 2\nREASON: stored data\n' >"$dir/reports/gate-1.md"
bash "$BOARD" phase ACME-1 1 Intake >/dev/null
bash "$BOARD" feedback ACME-1 not_needed "just a frontend default" >/dev/null
assert_eq "feedback on the board" "not_needed" "$(kj '.feedback[-1].verdict')"
assert_eq "feedback keeps the gate it was about" "choose where state lives|1" "$(kj '.feedback[-1] | "\(.gate)|\(.phase)"')"
assert_eq "feedback log line has ChatGPT's category and reason" "2|stored data|just a frontend default" "$(tail -1 "$DUO_FEEDBACK_LOG" | jq -r '"\(.category)|\(.reason)|\(.note)"')"
bash "$BOARD" feedback ACME-1 maybe >/dev/null 2>&1
assert_eq "feedback verdict must be needed or not_needed" "2" "$?"
bash "$BOARD" gate ACME-1 --clear >/dev/null
# phase timing and time waiting on the person
bash "$BOARD" phase ACME-1 1 Intake >/dev/null; bash "$BOARD" phase ACME-1 1 Intake >/dev/null; bash "$BOARD" phase ACME-1 3 Plan >/dev/null
assert_eq "each phase change is logged once" "Intake Plan" "$(cj '[.phase_log[-2:][].name] | join(" ")')"
bash "$BOARD" gate ACME-1 "approve the plan" >/dev/null; bash "$BOARD" gate ACME-1 --clear >/dev/null
assert_eq "a cleared gate logs the wait" "true" "$(cj '(.waits | length) >= 1 and (.waits[-1].to | type == "string")')"
bash "$BOARD" init ACME-77 "t" >/dev/null
assert_eq "init logs Intake" "Intake" "$(jq -r '.phase_log[0].name' "$DUO_BOARD_ROOT/ACME-77/claude.json")"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
