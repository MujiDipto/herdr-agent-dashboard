#!/usr/bin/env bash
# Tests for scripts/remind.sh. Run: bash tests/remind.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
R="$HERE/../scripts/remind.sh"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }
cat >"$T/notify" <<'N'
#!/usr/bin/env bash
echo "$*" >>"$NOTIFIED"
N
chmod +x "$T/notify"
export NOTIFIED="$T/notified" DUO_NOTIFY="$T/notify"
: >"$NOTIFIED"
B="$T/board"; mkdir -p "$B"
gate_at="2026-12-09T01:00:00Z"; g=$(date -j -u -f "%Y-%m-%dT%H:%M:%SZ" "$gate_at" +%s)
echo "{\"gate\":\"approve the plan\",\"gate_at\":\"$gate_at\"}" >"$B/claude.json"
run() { DUO_NOW="$1" DUO_HOUR="$2" bash "$R" "$B" ACME-1; }

run $((g + 1800)) 10; assert_eq "no reminder before an hour" "0" "$(wc -l <"$NOTIFIED" | tr -d ' ')"
run $((g + 3700)) 10; assert_eq "reminds after an hour" "1" "$(grep -c 'still waiting on you' "$NOTIFIED")"
assert_eq "reminder says how long and what" "yes" "$(grep -q '1h' "$NOTIFIED" && grep -q 'approve the plan' "$NOTIFIED" && echo yes)"
run $((g + 5000)) 10; assert_eq "only one hourly reminder per gate" "1" "$(grep -c 'still waiting on you' "$NOTIFIED")"
run $((g + 9000)) 17; assert_eq "end-of-day reminder" "1" "$(grep -c 'end of the day' "$NOTIFIED")"
run $((g + 9600)) 18; assert_eq "end-of-day reminder once a day" "1" "$(grep -c 'end of the day' "$NOTIFIED")"
echo '{"gate":null,"gate_at":null}' >"$B/claude.json"; : >"$NOTIFIED"
run $((g + 99999)) 18; assert_eq "no gate, no reminder" "0" "$(wc -l <"$NOTIFIED" | tr -d ' ')"
echo "{\"gate\":\"x\",\"gate_at\":\"not a time\"}" >"$B/claude.json"
run $((g + 99999)) 18; assert_eq "unreadable gate time: hourly skipped, still no crash" "0" "$(grep -c '1h' "$NOTIFIED")"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
