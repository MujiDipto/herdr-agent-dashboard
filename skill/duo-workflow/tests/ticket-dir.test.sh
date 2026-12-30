#!/usr/bin/env bash
# Tests for scripts/ticket-dir.sh. Run: bash tests/ticket-dir.test.sh
set -uo pipefail
D="$(cd "$(dirname "$0")" && pwd)/../scripts/ticket-dir.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
export DUO_NOTES="$T/ticket notes"; R="$DUO_NOTES/tickets"
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
assert_eq "nothing yet: plain path" "$R/ACME-1" "$(bash "$D" ACME-1)"
assert_eq "lookup creates nothing" "no" "$([[ -e "$R" ]] && echo yes || echo no)"
assert_eq "name creates the folder" "$R/ACME-1_a-b" "$(bash "$D" ACME-1 a-b)"
assert_eq "folder exists" "yes" "$([[ -d "$R/ACME-1_a-b" ]] && echo yes)"
assert_eq "lookup finds the named folder" "$R/ACME-1_a-b" "$(bash "$D" ACME-1)"
assert_eq "existing name kept" "$R/ACME-1_a-b" "$(bash "$D" ACME-1 other)"
mkdir -p "$R/ACME-12_x" "$R/ACME-2"; echo hi >"$R/ACME-2/brief.md"
assert_eq "plain folder found" "$R/ACME-2" "$(bash "$D" ACME-2)"
assert_eq "plain folder gets named" "$R/ACME-2_n" "$(bash "$D" ACME-2 n)"
assert_eq "its files move with it" "hi" "$(cat "$R/ACME-2_n/brief.md")"
bash "$D" ACME-3 'Bad Name' >/dev/null 2>&1; assert_eq "bad name exits 2" "2" "$?"
bash "$D" foo >/dev/null 2>&1; assert_eq "bad id exits 2" "2" "$?"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
