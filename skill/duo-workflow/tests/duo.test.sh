#!/usr/bin/env bash
# Dry-run tests for bin/duo. Run: bash tests/duo.test.sh
set -uo pipefail

HERE_M="$(cd "$(dirname "$0")" && pwd)"
DUO="${DUO:-$HERE_M/../../../bin/duo}" # the repo copy
T="$(mktemp -d)"
export DUO_WORK_ROOT="$T/work"
export DUO_BOARD_ROOT="$T/boards"
export DUO_NOTES="$T/notes"
export DUO_SCRIPTS="$(cd "$HERE_M/../scripts" && pwd)" # the repo copy
mkdir -p "$DUO_WORK_ROOT"
trap 'rm -rf "$T"' EXIT

fails=0
assert_eq() {
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi
}
has() { if grep -qF -- "$2" <<<"$3"; then echo yes; else echo "no ($2)"; fi; }

spaces_before="$(~/.local/bin/herdr-app ls | jq -c '[.spaces[].name]')"

out="$(bash "$DUO" acme-12 --dry-run 2>&1)"
assert_eq "dry run exits 0" "0" "$?"
assert_eq "Claude starts marked as a v2 ticket session (for the guard)" "yes" "$(grep -q '\"env\",\"DUO_TICKET=ACME-12\",\"claude\"' <<<"$out" && echo yes)"
assert_eq "dry run moves the ticket to In Progress first" "yes" "$(grep -q 'linear.sh start ACME-12' <<<"$out" && echo yes)"
assert_eq "id uppercased" "yes" "$(has x 'ACME-12' "$out")"
assert_eq "claude gets v2 skill" "yes" "$(has x '/duo-workflow ACME-12' "$out")"
assert_eq "no worktree: claude in work root" "yes" "$(has x "\"folder\":\"$DUO_WORK_ROOT\"" "$out")"
assert_eq "checker template started" "yes" "$(has x 'acme-12-checker' "$out")"
assert_eq "watch template started" "yes" "$(has x 'acme-12-watch' "$out")"
assert_eq "relay started" "yes" "$(has x 'relay.sh' "$out")"
assert_eq "no per-ticket board strip (the Today dashboard shows it)" "0" "$(grep -c duo-board <<<"$out")"
sid="$(grep -o -- '"--session-id","[0-9a-f-]\{36\}"' <<<"$out" | head -1 | cut -d'"' -f4)"
assert_eq "claude gets a session id" "36" "${#sid}"
assert_eq "session recorded for the ticket" "yes" "$(has x "board.sh session ACME-12 $HOME/.claude/projects/${DUO_WORK_ROOT//[\/.]/-}/$sid.jsonl" "$out")"
assert_eq "checker reads every session of the ticket" "yes" "$(has x "every transcript listed in $DUO_BOARD_ROOT/ACME-12/sessions" "$out")"
assert_eq "relay knows the worktrees" "yes" "$(has x "DUO_WORKTREE_GLOB=$DUO_WORK_ROOT/*-acme-12" "$out")"
assert_eq "relay knows the board" "yes" "$(has x "DUO_BOARD_DIR=$DUO_BOARD_ROOT/ACME-12" "$out")"
assert_eq "board folder under boards root" "yes" "$(has x "Board folder: $DUO_BOARD_ROOT/ACME-12." "$out")"
assert_eq "no space created" "$spaces_before" "$(~/.local/bin/herdr-app ls | jq -c '[.spaces[].name]')"
assert_eq "no board files in dry run" "no" "$([[ -e "$DUO_BOARD_ROOT/ACME-12" ]] && echo yes || echo no)"

out="$(bash "$DUO" ACME-12 verify --dry-run 2>&1)"
assert_eq "phase passed to skill" "yes" "$(has x '/duo-workflow ACME-12 verify' "$out")"

mkdir -p "$DUO_NOTES/tickets/ACME-12_demo"
touch "$DUO_NOTES/tickets/ACME-12_demo/plan.md" "$DUO_NOTES/tickets/ACME-12_demo/ticket.md"
out="$(bash "$DUO" ACME-12 --dry-run 2>&1)"
assert_eq "plan found in the named notes folder" "yes" "$(has x "Plan: $DUO_NOTES/tickets/ACME-12_demo/plan.md" "$out")"
assert_eq "made-up ticket's text found there too" "yes" "$(has x "the ticket is $DUO_NOTES/tickets/ACME-12_demo/ticket.md" "$out")"
rm -r "$DUO_NOTES/tickets/ACME-12_demo"

git init -q "$DUO_WORK_ROOT/core-acme-12"
out="$(bash "$DUO" ACME-12 --dry-run 2>&1)"
assert_eq "one worktree: claude starts in it" "yes" "$(has x "\"folder\":\"$DUO_WORK_ROOT/core-acme-12\"" "$out")"
assert_eq "worktree passed to checker" "yes" "$(has x "Worktrees: $DUO_WORK_ROOT/core-acme-12" "$out")"

git init -q "$DUO_WORK_ROOT/app-acme-12"
out="$(bash "$DUO" ACME-12 --dry-run 2>&1)"
assert_eq "two worktrees: claude in work root" "yes" "$(has x "\"folder\":\"$DUO_WORK_ROOT\"" "$out")"
assert_eq "both worktrees passed" "yes" "$(has x "$DUO_WORK_ROOT/app-acme-12 $DUO_WORK_ROOT/core-acme-12" "$out")"

bash "$DUO" foo >/dev/null 2>&1
assert_eq "bad id exits 2" "2" "$?"
bash "$DUO" >/dev/null 2>&1
assert_eq "no args exits 2" "2" "$?"
bash "$DUO" ACME-12 frobnicate --dry-run >/dev/null 2>&1
assert_eq "bad phase exits 2" "2" "$?"

# resume: reopens every unfinished ticket board that has no Herdr space (dry run, --yes)
RB="$(mktemp -d)"
mkdir -p "$RB/ACME-21" "$RB/ACME-22" "$RB/ACME-23"
echo '{"phase":4}' >"$RB/ACME-21/claude.json"; echo '{"phase":8}' >"$RB/ACME-22/claude.json"; echo '{"phase":2}' >"$RB/ACME-23/claude.json"
out="$(DUO_BOARD_ROOT="$RB" bash "$DUO" resume --dry-run --yes 2>&1)"
assert_eq "resume lists unfinished tickets" "yes" "$(grep -q 'ACME-21' <<<"$out" && grep -q 'ACME-23' <<<"$out" && echo yes)"
assert_eq "resume skips merged (phase 8)" "no" "$(grep -q 'ACME-22' <<<"$out" && echo yes || echo no)"
assert_eq "resume starts each in a dry run" "2" "$(grep -c 'herdr-app do space.new' <<<"$out")"
out="$(DUO_BOARD_ROOT="$RB" bash "$DUO" resume --dry-run </dev/null 2>&1)"; code=$?
assert_eq "resume without a terminal or --yes asks to confirm and stops" "1" "$code"
rm -rf "$RB"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
