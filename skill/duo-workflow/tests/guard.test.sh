#!/usr/bin/env bash
# Tests for scripts/guard.sh (the v2 PreToolUse guard). Run: bash tests/guard.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
G="$HERE/../scripts/guard.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export DUO_BOARD_ROOT="$T/boards"
B="$DUO_BOARD_ROOT/ACME-1"; mkdir -p "$B/reports"
echo '{"stop":null}' >"$B/checker.json"
git -C "$T" init -q -b main repo-main; git -C "$T" init -q -b feat/x repo-feat
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
# decision <tool> <command-or-empty> [cwd] -> allow | ask | deny
decision() {
  local input out
  input="$(jq -nc --arg t "$1" --arg c "$2" --arg d "${3:-$T/repo-feat}" '{tool_name: $t, tool_input: {command: $c, file_path: "/x"}, cwd: $d}')"
  out="$(DUO_TICKET="${TICKET-ACME-1}" bash "$G" <<<"$input")"
  jq -r '.hookSpecificOutput.permissionDecision // "allow"' <<<"${out:-{\}}"
}
reason() {
  local input
  input="$(jq -nc --arg c "$1" --arg d "$T/repo-feat" '{tool_name: "Bash", tool_input: {command: $c}, cwd: $d}')"
  DUO_TICKET=ACME-1 bash "$G" <<<"$input" | jq -r '.hookSpecificOutput.permissionDecisionReason // ""'
}
approve_push() { printf 'DECISION: APPROVE\nCATEGORY: none\nREASON: ok\n' >"$B/reports/gate-7.md"; }

# Outside v2 ticket sessions (v1, plain Claude): never interferes
assert_eq "no marker: push to main allowed through" "allow" "$(TICKET='' decision Bash 'git push origin main')"
# Ordinary work
assert_eq "git status" "allow" "$(decision Bash 'git status')"
assert_eq "tests" "allow" "$(decision Bash 'pnpm test -- foo')"
assert_eq "reach pr view" "allow" "$(decision Bash 'gh pr view 12 -R your-org/core')"
# Push gate: no ChatGPT approval yet
assert_eq "push before the push gate" "deny" "$(decision Bash 'git push origin HEAD:refs/heads/users/u/feat-x')"
assert_eq "deny says to send the gate" "yes" "$(reason 'git push origin HEAD:refs/heads/users/u/feat-x' | grep -q 'GATE phase=7' && echo yes)"
assert_eq "PR before the push gate" "deny" "$(decision Bash 'reach pr create --repo your-org/core --head x')"
approve_push
assert_eq "push users/ branch after approval" "allow" "$(decision Bash 'git push origin HEAD:refs/heads/users/u/feat-x')"
assert_eq "PR after approval" "allow" "$(decision Bash 'reach pr create --repo your-org/core --head x')"
# Never: main, force, GitHub mirror, approving
for c in 'git push origin main' 'git push origin HEAD:main' 'git push origin HEAD:refs/heads/main' 'git push origin master' \
         'cd core && git push origin HEAD:main' 'git -C core push origin main'; do
  assert_eq "blocked: $c" "deny" "$(decision Bash "$c")"
done
assert_eq "bare push while on main" "deny" "$(decision Bash 'git push' "$T/repo-main")"
assert_eq "bare push on a feature branch (approved)" "allow" "$(decision Bash 'git push' "$T/repo-feat")"
for c in 'git push --force origin HEAD:refs/heads/users/u/x' 'git push -f origin x' 'git push --force-with-lease origin x' 'git push origin +x' 'git push --mirror origin' 'git push origin :users/u/x'; do
  assert_eq "blocked: $c" "deny" "$(decision Bash "$c")"
done
assert_eq "blocked: push to a read-only remote" "deny" "$(DUO_READONLY_REMOTES="mirror" decision Bash 'git push mirror HEAD:refs/heads/x')"
assert_eq "blocked: approving a PR" "deny" "$(decision Bash 'reach pr review 12 --repo your-org/core')"
# Ask the person
assert_eq "merge asks" "ask" "$(decision Bash 'reach pr merge 12 --repo your-org/core')"
assert_eq "gh merge asks" "ask" "$(decision Bash 'gh pr merge 12')"
assert_eq "staging asks" "ask" "$(decision Bash 'deploy --env staging')"
assert_eq "staging url asks" "ask" "$(decision Bash 'curl https://staging.example.com/api')"
assert_eq "staging database asks" "ask" "$(decision Bash 'bash scripts/connect-db.sh --env staging')"
assert_eq "deny beats ask in one command" "deny" "$(decision Bash 'reach pr merge 12 && git push origin main')"
# Stop guard
echo '{"stop":{"reason":"edited outside the plan","at":"2026-12-09T00:00:00Z"}}' >"$B/checker.json"
assert_eq "stopped: edits blocked" "deny" "$(decision Edit '')"
assert_eq "stopped: writes blocked" "deny" "$(decision Write '')"
assert_eq "stopped: commands blocked" "deny" "$(decision Bash 'pnpm test')"
assert_eq "stopped: subagents blocked" "deny" "$(decision Agent '')"
assert_eq "stopped: reading allowed" "allow" "$(decision Read '')"
assert_eq "stopped: stopping subagents allowed" "allow" "$(decision TaskStop '')"
assert_eq "stopped: looking allowed" "allow" "$(decision Bash 'git status && git diff')"
# shellcheck disable=SC2088  # the literal ~ is what Claude would type
assert_eq "stopped: clearing after the person's go allowed" "allow" "$(decision Bash '~/.claude/skills/duo-workflow/scripts/board.sh clear-stop ACME-1')"
assert_eq "stopped: deny names the reason" "yes" "$(reason 'pnpm test' | grep -q 'edited outside the plan' && echo yes)"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
