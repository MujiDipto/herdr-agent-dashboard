#!/usr/bin/env bash
# Tests for scripts/quickwins.sh with fake Linear and fake Claude. Run: bash tests/quickwins.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
Q="$HERE/../scripts/quickwins.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
cat >"$T/linear" <<'L'
#!/usr/bin/env bash
[[ "$1" == "details" ]] || exit 2
echo '[{"id":"ACME-31","title":"Fix the label","url":"https://l/31","stateType":"backlog","state":"Backlog","description":"x"},
{"id":"ACME-32","title":"Started already","url":"u","stateType":"started","state":"In Progress","description":"y"},
{"id":"ACME-33","title":"Tiny copy change","url":"https://l/33","stateType":"unstarted","state":"Todo","description":"z"}]'
L
cat >"$T/claude" <<'C'
#!/usr/bin/env bash
cat >"$PROMPT_SEEN"; printf '%s\n' "$*" >"$ARGS_SEEN"
if [[ "${FAKE_BAD:-}" == "1" ]]; then echo '{"result":"sorry, no JSON today"}'; exit 0; fi
printf '%s' '{"result":"Here you go:\n```json\n{\"picks\":[{\"id\":\"ACME-33\",\"size\":\"~30 min\",\"files\":1,\"area\":\"app · Label.tsx\",\"why\":\"one string\"},{\"id\":\"ACME-31\",\"size\":\"~1 h\",\"files\":2,\"area\":\"app\",\"why\":\"rename\"},{\"id\":\"ACME-99\",\"size\":\"~1 h\",\"files\":1,\"area\":\"x\",\"why\":\"not mine\"}]}\n```"}'
C
chmod +x "$T/linear" "$T/claude"
export QW_LINEAR="$T/linear" QW_CLAUDE="$T/claude" QW_OUT="$T/out/quickwins.json" QW_ROOT="$T" PROMPT_SEEN="$T/prompt" ARGS_SEEN="$T/args" QW_LOG="$T/qw.log"
bash "$Q"; code=$?
assert_eq "succeeds" "0" "$code"
assert_eq "picks kept in order, unknown ids dropped" "ACME-33 ACME-31" "$(jq -r '[.picks[].id] | join(" ")' "$QW_OUT")"
assert_eq "titles and links come from Linear" "Tiny copy change https://l/33" "$(jq -r '.picks[0] | "\(.title) \(.url)"' "$QW_OUT")"
assert_eq "stamped" "true" "$(jq -r '.generated_at | test("^[0-9]{4}-")' "$QW_OUT")"
assert_eq "started tickets aren't offered" "no" "$(grep -q 'ACME-32' "$T/prompt" && echo yes || echo no)"
assert_eq "read-only tools only" "yes" "$(grep -q -- '--tools Read Grep Glob' "$T/args" && ! grep -q -E 'Bash|Edit|Write' "$T/args" && echo yes)"
before="$(cat "$QW_OUT")"
FAKE_BAD=1 bash "$Q" >/dev/null 2>&1; code=$?
assert_eq "unusable answer fails" "1" "$code"
assert_eq "and keeps yesterday's picks" "$before" "$(cat "$QW_OUT")"
# dismissed tickets aren't offered again; a longer ranked list leaves spares for the page
echo '[{"id":"ACME-31","at":"2026-12-14T00:00:00Z"}]' >"$T/dismissed.json"
QW_DISMISSED="$T/dismissed.json" bash "$Q"; code=$?
assert_eq "dismissed run succeeds" "0" "$code"
assert_eq "a dismissed ticket isn't in the prompt" "no" "$(grep -q 'ACME-31' "$T/prompt" && echo yes || echo no)"
assert_eq "nor in the picks" "ACME-33" "$(jq -r '[.picks[].id] | join(" ")' "$QW_OUT")"
assert_eq "asks for a ranked list with spares" "yes" "$(grep -q 'Pick up to 9' "$T/prompt" && echo yes)"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
