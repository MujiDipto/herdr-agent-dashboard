#!/usr/bin/env bash
# Tests for scripts/ticket-log.sh. Run: bash tests/ticket-log.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
LOGSH="$HERE/../scripts/ticket-log.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export DUO_BOARD_ROOT="$T/boards" DUO_NOTES="$T/ticket notes"
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
B="$DUO_BOARD_ROOT/ACME-1"; mkdir -p "$B/reports" "$T/src dir"
cp "$HERE/fixtures/claude-session.jsonl" "$T/src dir/claude a.jsonl"
cp "$HERE/fixtures/codex-session.jsonl" "$T/src dir/codex.jsonl"
echo "$T/src dir/claude a.jsonl" >"$B/sessions"
printf 'review %s\nwatch %s\n' "$T/src dir/codex.jsonl" "$T/src dir/missing.jsonl" >"$B/codex-sessions"
echo "2026-12-08T10:01:45Z gate-decision 3 APPROVE frontend only" >"$B/events.log"
echo '{"phase":3}' >"$B/claude.json"; echo '{"state":"idle"}' >"$B/checker.json"
echo "DECISION: APPROVE" >"$B/reports/gate-3.md"

bash "$LOGSH" ACME-1; rc=$?
L="$DUO_NOTES/tickets/ACME-1/log/log.md"
assert_eq "exits 0 with a missing source" "0" "$rc"
assert_eq "log written (path with spaces)" "yes" "$([[ -f "$L" ]] && echo yes)"
order="$(grep -oE '· (TO CHATGPT-REVIEW|YOU|CLAUDE|CHATGPT-REVIEW|BOARD|CHATGPT→CLAUDE)\*' "$L" | sed 's/· //; s/\*$//' | paste -sd, -)"
assert_eq "entries in time order" "YOU,CLAUDE,CLAUDE,TO CHATGPT-REVIEW,CHATGPT-REVIEW,CHATGPT-REVIEW,BOARD,CHATGPT→CLAUDE" "$order"
assert_eq "tool call summarised" "1" "$(grep -c 'tool Bash: {\"command\":\"git status\"}' "$L")"
assert_eq "thinking left out" "0" "$(grep -c secret "$L")"
assert_eq "tool results left out" "0" "$(grep -c 'clean' "$L")"
assert_eq "developer messages left out" "0" "$(grep -c 'system stuff' "$L")"
R="$DUO_NOTES/tickets/ACME-1/log/raw"
assert_eq "raw claude transcript" "1" "$(find "$R/claude" -type f | wc -l | tr -d ' ')"
assert_eq "raw codex session (missing one skipped)" "1" "$(find "$R/codex" -type f | wc -l | tr -d ' ')"
assert_eq "raw board files" "yes" "$([[ -f "$R/board/events.log" && -f "$R/board/checker.json" ]] && echo yes)"
assert_eq "reports copied" "yes" "$([[ -f "$R/reports/gate-3.md" ]] && echo yes)"
first="$(cat "$L")"; bash "$LOGSH" ACME-1
assert_eq "idempotent" "$first" "$(cat "$L")"

# Large session stays fast
for i in $(seq 1 25000); do echo "{\"type\":\"assistant\",\"timestamp\":\"2026-12-08T11:00:00.000Z\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"line $i\"}]}}"; done >"$T/src dir/big.jsonl"
echo "$T/src dir/big.jsonl" >>"$B/sessions"
start=$(date +%s); bash "$LOGSH" ACME-1; took=$(( $(date +%s) - start ))
assert_eq "25k-line session under 10s" "yes" "$( (( took < 10 )) && echo yes)"
# A named folder (<ID>_<short-name>) is used, and no plain one is made beside it
mv "$DUO_NOTES/tickets/ACME-1" "$DUO_NOTES/tickets/ACME-1_short-name"; rm "$DUO_NOTES/tickets/ACME-1_short-name/log/log.md"
bash "$LOGSH" ACME-1
assert_eq "log goes to the named folder" "yes" "$([[ -f "$DUO_NOTES/tickets/ACME-1_short-name/log/log.md" && ! -e "$DUO_NOTES/tickets/ACME-1" ]] && echo yes)"
bash "$LOGSH" foo >/dev/null 2>&1
assert_eq "bad id exits 2" "2" "$?"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
