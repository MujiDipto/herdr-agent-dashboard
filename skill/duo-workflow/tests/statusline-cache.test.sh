#!/usr/bin/env bash
# The status line keeps printing exactly what it did, and also caches its input for Herdr.
# Run: bash tests/statusline-cache.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
IN="$HERE/fixtures/statusline-input.json"
SL="$HOME/.claude/statusline-command.sh"
sid="$(jq -r .session_id "$IN")"

want="$(HOME="$T/a" bash "$HERE/fixtures/statusline.orig.sh" <"$IN")"
got="$(HOME="$T/b" bash "$SL" <"$IN")"
assert_eq "output unchanged" "$want" "$got"
cache="$T/b/.herdr/usage/claude/$sid.json"
assert_eq "cache written" "yes" "$([[ -f "$cache" ]] && echo yes)"
assert_eq "cache keeps the input" "$(jq -c '.rate_limits' "$IN")" "$(jq -c '.rate_limits' "$cache" 2>/dev/null)"
assert_eq "cache has cached_at" "true" "$(jq '.cached_at | type == "number"' "$cache" 2>/dev/null)"
assert_eq "cache has the Claude process ids" "true" "$(jq '(.pids | type == "array") and (.pids | length >= 1) and (.pids | all(type == "number"))' "$cache" 2>/dev/null)"
got2="$(HOME="$T/c" bash "$SL" <<<'not json')"
assert_eq "bad input still prints something" "yes" "$([[ -n "$got2" ]] && echo yes)"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
