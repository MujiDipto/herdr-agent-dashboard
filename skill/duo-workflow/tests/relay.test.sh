#!/usr/bin/env bash
# Tests for scripts/relay.sh with a fake hc. Run: bash tests/relay.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
RELAY="$HERE/../scripts/relay.sh"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT

fails=0
assert_eq() {
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi
}

# Fake hc: `get claude` replays $T/claude.seq one line per call (last line repeats);
# `get watch` replays $T/watch.seq the same way; `send` appends to $T/sent.
cat >"$T/hc" <<'EOF'
#!/usr/bin/env bash
T="$(dirname "$0")"
replay() { # file counter
  local n; n=$(( $(cat "$T/$2" 2>/dev/null || echo 0) + 1 )); echo "$n" >"$T/$2"
  local total; total=$(wc -l <"$T/$1")
  if (( n > total )); then n=$total; fi
  sed -n "${n}p" "$T/$1"
}
case "$1" in
  get)
    if [[ "$2" == "claude" ]]; then line="$(replay claude.seq claude.n)"; else line="$(replay watch.seq watch.n)"; fi
    # TOOL|<json>: Claude used a tool this turn; EDIT|<json>: Claude changed the worktree.
    if [[ "$line" == TOOL\|* ]]; then echo '{"type":"tool_use"}' >>"$T/transcript.jsonl"; line="${line#TOOL|}"; fi
    if [[ "$line" == GATE2\|* ]]; then echo '{"gate":"approve slice 2","gate_at":"G2"}' >"$T/boardsdir/claude.json"; line="${line#GATE2|}"; fi
    if [[ "$line" == EDIT\|* ]]; then echo "x$RANDOM" >>"$T/wt-test-9/file.txt"; line="${line#EDIT|}"; fi
    if [[ "$line" == "GONE" ]]; then echo '{"error":{"kind":"not_found"}}' >&2; exit 3; fi
    if [[ "$line" == "ERR" ]]; then echo '{"error":{"kind":"io"}}' >&2; exit 1; fi
    echo "$line" ;;
  send)
    if [[ -e "$T/sendfail" ]]; then exit 1; fi
    echo "$2 $3" >>"$T/sent" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/hc"
printf '#!/usr/bin/env bash\necho "$*" >>"%s/board"\n' "$T" >"$T/board.sh"
chmod +x "$T/board.sh"
live() { echo "{\"state\":\"live\",\"status\":{\"state\":\"$1\"},\"turn\":$2,\"pid\":42}"; }

run_relay() { # interval
  : >"$T/sent"; : >"$T/board"; rm -f "$T/claude.n" "$T/watch.n" "$T/relay.log"
    DUO_HOUR=9 DUO_HC="$T/hc" DUO_BOARD="$T/board.sh" DUO_TICKET=TEST-9 DUO_RELAY_POLL=0 DUO_RELAY_LOG="$T/relay.log" perl -e "alarm 10; exec @ARGV" bash "$RELAY" claude watch "$1"
  echo "$?" >"$T/exit"
}

# 1. A turn ends (turn 0 -> 1): one "turn ended" ping. Then Claude exits: relay ends 0.
{ live working 0; live working 0; live idle 1; live idle 1; echo '{"state":"finished","status":null,"turn":1}'; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
run_relay 300
assert_eq "turn end pings once" "watch watch ping: turn ended" "$(cat "$T/sent")"
assert_eq "exits 0 when Claude finishes" "0" "$(cat "$T/exit")"

# 2. Long working turn with interval 0: periodic pings while working.
{ live working 0; live working 0; live working 0; echo GONE; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
run_relay 0
assert_eq "periodic pings while working (first get is the start read)" "2" "$(grep -c 'watch ping: periodic' "$T/sent")"
assert_eq "exits 0 when Claude is gone" "0" "$(cat "$T/exit")"

# 3. Checker mid-review: skip the ping and log it.
{ live working 0; live idle 1; echo GONE; } >"$T/claude.seq"
live working 0 >"$T/watch.seq"
run_relay 300
assert_eq "no ping while checker works" "0" "$(wc -l <"$T/sent" | tr -d ' ')"
assert_eq "skip is logged" "1" "$(grep -c 'skipped: checker working' "$T/relay.log")"

# 4. Idle Claude with no new turn: no pings.
{ live idle 3; live idle 3; live idle 3; echo GONE; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
run_relay 0
assert_eq "idle Claude, no pings" "0" "$(wc -l <"$T/sent" | tr -d ' ')"

# 5. Skipped ping is caught up once the checker is free.
{ live working 0; live idle 1; live idle 1; live idle 1; echo GONE; } >"$T/claude.seq"
# (the first two lines answer the relay's one-time pid lookups for the watch and the reviewer)
{ live idle 0; live idle 0; live working 0; live working 0; live idle 0; } >"$T/watch.seq"
run_relay 300
assert_eq "catch-up ping sent once" "1" "$(grep -c 'watch ping: catch-up' "$T/sent")"

# 6. A passing hc error does not end the relay.
{ live working 0; echo ERR; live idle 1; echo GONE; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
run_relay 300
assert_eq "relay survives a transient error" "1" "$(grep -c 'turn ended' "$T/sent")"

# 7. A failed send is logged as failed, not as pinged; it stays pending.
{ live working 0; live idle 1; echo GONE; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
touch "$T/sendfail"
run_relay 300
rm -f "$T/sendfail"
assert_eq "failed send logged" "1" "$(grep -c 'send failed' "$T/relay.log")"
assert_eq "failed send not logged as pinged" "0" "$(grep -c 'pinged' "$T/relay.log")"

# 8. Board: a beat at start, a ping record per ping.
{ live working 0; live idle 1; echo GONE; } >"$T/claude.seq"
live idle 0 >"$T/watch.seq"
run_relay 300
assert_eq "beat at start" "yes" "$(grep -qx 'relay TEST-9 beat' "$T/board" && echo yes)"
assert_eq "ping recorded" "yes" "$(grep -qx 'relay TEST-9 ping' "$T/board" && echo yes)"

# Activity-aware runs: a real transcript, a real worktree, a board folder.
git init -q "$T/wt-test-9"; : >"$T/wt-test-9/file.txt"
git -C "$T/wt-test-9" -c user.email=t@t -c user.name=t add . >/dev/null
git -C "$T/wt-test-9" -c user.email=t@t -c user.name=t commit -q -m init
mkdir -p "$T/boardsdir"
echo "$T/transcript.jsonl" >"$T/boardsdir/sessions"
board_state() { echo "{\"state\":\"$1\",\"stop\":$2}" >"$T/boardsdir/checker.json"; }
run_active() { # interval
  : >"$T/sent"; : >"$T/board"; rm -f "$T/claude.n" "$T/watch.n" "$T/relay.log"; : >"$T/transcript.jsonl"
    DUO_HOUR=9 DUO_HC="$T/hc" DUO_BOARD="$T/board.sh" DUO_TICKET=TEST-9 DUO_RELAY_POLL=0 DUO_RELAY_LOG="$T/relay.log" \
    DUO_BOARD_DIR="$T/boardsdir" DUO_WORKTREE_GLOB="$T/wt-*" \
    perl -e "alarm 10; exec @ARGV" bash "$RELAY" claude watch "$1"
}
board_state idle null

# 9. After the first turn's look, a chat-only turn (no tool, no change): no ping.
{ live working 0; live idle 1; live working 1; live idle 2; echo GONE; } >"$T/claude.seq"; live idle 0 >"$T/watch.seq"
run_active 300
assert_eq "chat-only turn: no ping (only the first turn's look)" "1" "$(wc -l <"$T/sent" | tr -d ' ')"
assert_eq "chat-only turn logged as quiet" "1" "$(grep -c 'quiet turn' "$T/relay.log")"

# 9b. Tools Claude used before the relay started still get one look at the first turn end.
run_early() {
  : >"$T/sent"; : >"$T/board"; rm -f "$T/claude.n" "$T/watch.n" "$T/relay.log"
  echo '{"type":"tool_use"}' >"$T/transcript.jsonl"
    DUO_HOUR=9 DUO_HC="$T/hc" DUO_BOARD="$T/board.sh" DUO_TICKET=TEST-9 DUO_RELAY_POLL=0 DUO_RELAY_LOG="$T/relay.log" \
    DUO_BOARD_DIR="$T/boardsdir" DUO_WORKTREE_GLOB="$T/wt-*" \
    perl -e "alarm 10; exec @ARGV" bash "$RELAY" claude watch 300
}
{ live working 0; live idle 1; echo GONE; } >"$T/claude.seq"; live idle 0 >"$T/watch.seq"
run_early
assert_eq "first turn end always gets a look" "1" "$(grep -c 'turn ended' "$T/sent")"

# 10. A turn that used a tool: ping.
{ live working 0; "printf" '%s\n' "TOOL|$(live idle 1)"; echo GONE; } >"$T/claude.seq"
run_active 300
assert_eq "tool turn: ping" "1" "$(grep -c 'turn ended' "$T/sent")"

# 11. A turn that changed the worktree: ping.
{ live working 0; "printf" '%s\n' "EDIT|$(live idle 1)"; echo GONE; } >"$T/claude.seq"
run_active 300
assert_eq "edit turn: ping" "1" "$(grep -c 'turn ended' "$T/sent")"

# 12. Checker mid-review: no periodic ping, even with activity.
board_state reviewing null
{ live working 0; "printf" '%s\n' "TOOL|$(live working 0)"; "printf" '%s\n' "TOOL|$(live working 0)"; echo GONE; } >"$T/claude.seq"
run_active 0
assert_eq "no periodic ping while checker reviews" "0" "$(grep -c periodic "$T/sent")"

# 13. Stop active: no pings at all.
board_state idle '{"reason":"r","at":"T"}'
{ live working 0; "printf" '%s\n' "TOOL|$(live idle 1)"; echo GONE; } >"$T/claude.seq"
run_active 300
assert_eq "no ping while a stop is active" "0" "$(wc -l <"$T/sent" | tr -d ' ')"
board_state idle null

# Mac notifications for new stops and gates (work in any Herdr layout).
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >>"%s/notified"\n' "$T" >"$T/notify.sh"; chmod +x "$T/notify.sh"
run_notify() {
  : >"$T/sent"; : >"$T/notified"; rm -f "$T/claude.n" "$T/watch.n" "$T/relay.log"; : >"$T/transcript.jsonl"
    DUO_HOUR=9 DUO_HC="$T/hc" DUO_BOARD="$T/board.sh" DUO_TICKET=TEST-9 DUO_RELAY_POLL=0 DUO_RELAY_LOG="$T/relay.log" \
    DUO_BOARD_DIR="$T/boardsdir" DUO_WORKTREE_GLOB="$T/wt-*" DUO_NOTIFY="$T/notify.sh" \
    perl -e "alarm 10; exec @ARGV" bash "$RELAY" claude watch 300
}
claude_board() { echo "{\"gate\":$1,\"gate_at\":$2}" >"$T/boardsdir/claude.json"; }

# 15. A stop notifies once, however many loops see it.
board_state idle '{"reason":"edited \"x\"","at":"T1"}'; claude_board null null
{ live idle 0; live idle 0; live idle 0; echo GONE; } >"$T/claude.seq"; live idle 0 >"$T/watch.seq"
run_notify
assert_eq "stop notifies once" "1" "$(grep -c 'TEST-9 stopped by ChatGPT' "$T/notified")"
assert_eq "quotes in the reason are escaped" "1" "$(grep -c 'edited \\"x\\"' "$T/notified")"

# 16. A gate notifies once with its text; a new gate notifies again.
board_state idle null; claude_board '"approve the plan"' '"G1"'
run_notify
assert_eq "gate notifies" "1" "$(grep -c 'TEST-9: Claude is waiting on you' "$T/notified")"
assert_eq "gate text in the body" "1" "$(grep -c 'approve the plan' "$T/notified")"
claude_board '"approve the plan"' '"G1"'
{ live idle 0; live idle 0; "printf" '%s\n' "GATE2|$(live idle 0)"; live idle 0; echo GONE; } >"$T/claude.seq"
run_notify
assert_eq "a new gate notifies again" "2" "$(grep -c 'Claude is waiting on you' "$T/notified")"
assert_eq "second notification has the new gate" "1" "$(grep -c 'approve slice 2' "$T/notified")"
claude_board null null

# 17. Master log: built at start and when Claude ends; ChatGPT session files recorded.
printf '#!/usr/bin/env bash\necho "log $*" >>"%s/logcalls"\n' "$T" >"$T/log.sh"; chmod +x "$T/log.sh"
printf '#!/usr/bin/env bash\necho p42; echo "n/Users/x/.codex/sessions/2026/12/08/rollout-a.jsonl"\n' >"$T/lsof"; chmod +x "$T/lsof"
: >"$T/logcalls"; rm -f "$T/boardsdir/codex-sessions"
{ live working 0; live idle 1; echo GONE; } >"$T/claude.seq"; live idle 0 >"$T/watch.seq"
: >"$T/sent"; : >"$T/board"; rm -f "$T/claude.n" "$T/watch.n" "$T/relay.log"
DUO_HC="$T/hc" DUO_BOARD="$T/board.sh" DUO_TICKET=TEST-9 DUO_RELAY_POLL=0 DUO_RELAY_LOG="$T/relay.log" \
  DUO_BOARD_DIR="$T/boardsdir" DUO_WORKTREE_GLOB="$T/wt-*" DUO_NOTIFY="$T/notify.sh" DUO_LOG_CMD="$T/log.sh" DUO_LSOF="$T/lsof" \
  perl -e "alarm 10; exec @ARGV" bash "$RELAY" claude watch 300
assert_eq "log built at start and at exit" "2" "$(grep -c 'log TEST-9' "$T/logcalls")"
assert_eq "watch session file recorded" "1" "$(grep -c '^watch /Users/x/.codex/sessions/2026/12/08/rollout-a.jsonl$' "$T/boardsdir/codex-sessions" 2>/dev/null)"
assert_eq "reviewer session file recorded" "1" "$(grep -c '^review ' "$T/boardsdir/codex-sessions" 2>/dev/null)"

# 14. Bad args.
DUO_HC="$T/hc" bash "$RELAY" >/dev/null 2>&1
assert_eq "no args exits 2" "2" "$?"

echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
