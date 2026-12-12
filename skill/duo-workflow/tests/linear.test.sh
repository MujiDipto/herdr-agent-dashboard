#!/usr/bin/env bash
# Tests for scripts/linear.sh with a fake curl. Run: bash tests/linear.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
L="$HERE/../scripts/linear.sh"
export LINEAR_CURL="$HERE/fixtures/linear/fake-curl.sh" LINEAR_KEY="test-key-123"
FAKE_LOG="$(mktemp)"; export FAKE_LOG
trap 'rm -f "$FAKE_LOG"' EXIT
fails=0
assert_eq() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi; }

out="$(bash "$L" mine)"
assert_eq "mine: sorted by priority (no priority last)" "ACME-1 ACME-2 ACME-3" "$(jq -r 'map(.id) | join(" ")' <<<"$out")"
assert_eq "mine: fields" "Urgent|In Progress|started|https://linear.app/x/issue/ACME-1" "$(jq -r '.[0] | "\(.priorityLabel)|\(.state)|\(.stateType)|\(.url)"' <<<"$out")"
assert_eq "mine: project, cycle, labels" "Billing sync|12|Bug #eb5757" "$(jq -r '.[0] | "\(.project)|\(.cycle)|\(.labels[0].name) \(.labels[0].color)"' <<<"$out")"
assert_eq "mine: quotes survive" 'Low prio "quoted" title' "$(jq -r '.[1].title' <<<"$out")"

out="$(bash "$L" issue ACME-2)"
assert_eq "issue: line" "Todo|Low|Sam|Alex" "$(jq -r '"\(.state)|\(.priorityLabel)|\(.assignee)|\(.comment.author)"' <<<"$out")"
assert_eq "issue: comment one line" "Looks good, ship it" "$(jq -r '.comment.body' <<<"$out")"
assert_eq "issue: no assignee, no comment" "null|null" "$(bash "$L" issue ACME-4 | jq -r '"\(.assignee)|\(.comment)"')"

: >"$FAKE_LOG"
out="$(bash "$L" start ACME-2)"; code=$?
assert_eq "start: moves Todo to In Progress" "0 moved ACME-2 to In Progress" "$code $out"
assert_eq "start: writes the In Progress state" "uuid-2 s-ip" "$(grep issueUpdate "$FAKE_LOG" | jq -r '"\(.variables.id) \(.variables.state)"')"
: >"$FAKE_LOG"
out="$(bash "$L" start ACME-4)"; code=$?
assert_eq "start: leaves In Review alone" "0 ACME-4 is already In Review" "$code $out"
assert_eq "start: no write when already started" "0" "$(grep -c issueUpdate "$FAKE_LOG")"
out="$(bash "$L" start TEST-3)"; code=$?
assert_eq "start: unknown ticket is skipped" "0 TEST-3 is not in Linear" "$code $out"

out="$(FAKE_FAIL=1 bash "$L" mine 2>&1)"; code=$?
assert_eq "network failure exits 1" "1" "$code"
assert_eq "key never printed" "0" "$(grep -c test-key-123 <<<"$out")"
bash "$L" start "bad id" >/dev/null 2>&1
assert_eq "bad id exits 2" "2" "$?"
assert_eq "key never in logged bodies" "0" "$(grep -c test-key-123 "$FAKE_LOG")"
# audit: the key goes to curl on stdin, never in its arguments (visible in ps)
FAKE_ARGS="$(mktemp)"; FAKE_STDIN="$(mktemp)"; export FAKE_ARGS FAKE_STDIN
bash "$L" mine >/dev/null
assert_eq "key not in curl arguments" "0" "$(grep -c test-key-123 "$FAKE_ARGS")"
assert_eq "key sent as a header on stdin" "1" "$(grep -c 'Authorization: test-key-123' "$FAKE_STDIN")"
rm -f "$FAKE_ARGS" "$FAKE_STDIN"; unset FAKE_ARGS FAKE_STDIN
# audit: an auth failure is an error, not "not in Linear"
out="$(FAKE_AUTH=1 bash "$L" start ACME-2 2>&1)"; code=$?
assert_eq "auth failure on start exits 1" "1" "$code"
assert_eq "auth failure says so" "yes" "$(grep -q 'Authentication required' <<<"$out" && echo yes)"
# week: done since Monday (local) and in review now
out="$(bash "$L" week)"
assert_eq "week counts" "3 2" "$(jq -r '"\(.done) \(.review)"' <<<"$out")"
assert_eq "week asks from Monday" "yes" "$(FAKE_LOG="$FAKE_LOG" bash "$L" week >/dev/null; grep completedAt "$FAKE_LOG" | jq -r '.variables.since' | grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' && echo yes)"
# progress: completion times for the last 8 weeks (the page buckets them), and in review now
out="$(bash "$L" progress)"
assert_eq "progress lists completion times" "3" "$(jq -r '.completed | length' <<<"$out")"
assert_eq "progress lists each done ticket with title and link" "3 ACME-5 yes" "$(jq -r '"\(.items | length) \(.items[0].id) \(.items[0].url | test("^https://") | if . then "yes" else "no" end)"' <<<"$out")"
assert_eq "progress has in review and this Monday" "2 yes" "$(jq -r '"\(.review) \(.monday | test("^[0-9]{4}-") | if . then "yes" else "no" end)"' <<<"$out")"
# details: every open ticket with its description, for the quick-wins agent
out="$(bash "$L" details)"
assert_eq "details: tickets with descriptions" "2|Change the label text. Only the settings page.|" "$(jq -r '"\(length)|\(.[0].description)|\(.[1].description // "")"' <<<"$out")"
echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
