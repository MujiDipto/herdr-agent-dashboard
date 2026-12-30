#!/usr/bin/env bash
# The master log for a duo-workflow ticket: everything Claude and ChatGPT did, merged in
# time order, plus verbatim copies of every source. Rebuilt from scratch on each run.
#   ticket-log.sh <TICKET-ID>
# Writes log/log.md in the ticket's notes folder (ticket-dir.sh) and raw/ (claude/, codex/, board/, reports/).
# Sources: the board folder's sessions (Claude transcripts), codex-sessions ("review|watch <path>"),
# events.log and reports. Missing sources are skipped; this never fails for them.
set -euo pipefail

BOARDS="${DUO_BOARD_ROOT:-$HOME/.herdr/boards}"
CAP=4000 # characters per log entry; raw/ keeps everything

[[ $# -eq 1 ]] || { echo "usage: ticket-log.sh <TICKET-ID>" >&2; exit 2; }
id="$1"
[[ "$id" =~ ^[A-Z]+-[0-9]+$ ]] || { echo "usage: ticket-log.sh <TICKET-ID>" >&2; exit 2; }
board="$BOARDS/$id"
out="$("$(dirname "${BASH_SOURCE[0]}")/ticket-dir.sh" "$id")/log"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$out"
rm -rf "$out/raw.new"
mkdir -p "$out/raw.new/claude" "$out/raw.new/codex" "$out/raw.new/board"
: >"$work/entries.jsonl"

# ISO timestamps (with or without milliseconds) to epoch seconds, in jq.
TS='def ts: (. // "1970-01-01T00:00:00Z") | sub("\\.[0-9]+Z$"; "Z") | (try fromdateiso8601 catch 0);'
CUT="def cut: if length > $CAP then .[0:$CAP] + \" …\" else . end;"

claude_entries() { # transcript
  jq -c "$TS $CUT"'
    select(.type == "user" or .type == "assistant") | (.timestamp | ts) as $t
    | if .type == "user" then
        (.message.content | if type == "string" then [.] else [.[]? | select(.type == "text") | .text] end)[]
        | {t: $t, tag: (if startswith("<hc from") then "CHATGPT→CLAUDE" else "YOU" end), text: cut}
      else
        .message.content[]?
        | if .type == "text" then {t: $t, tag: "CLAUDE", text: (.text | cut)}
          elif .type == "tool_use" then {t: $t, tag: "CLAUDE", text: ("tool \(.name): " + (.input | tostring | .[0:300]))}
          else empty end
      end' "$1" 2>/dev/null || true
}

codex_entries() { # role path
  local tag
  tag="CHATGPT-$(tr '[:lower:]' '[:upper:]' <<<"$1")"
  jq -c --arg tag "$tag" "$TS $CUT"'
    select(.type == "response_item") | (.timestamp | ts) as $t | .payload
    | if .type == "message" and .role == "assistant" then {t: $t, tag: $tag, text: ([.content[]?.text] | join("\n") | cut)}
      elif .type == "message" and .role == "user" then {t: $t, tag: ("TO " + $tag), text: ([.content[]?.text] | join("\n") | .[0:600])}
      elif .type == "custom_tool_call" or .type == "function_call" then
        {t: $t, tag: $tag, text: ("tool \(.name): " + ((.input // .arguments // "") | tostring | .[0:300]))}
      else empty end' "$2" 2>/dev/null || true
}

if [[ -f "$board/sessions" ]]; then
  while IFS= read -r f; do
    [[ -f "$f" ]] || continue
    cp "$f" "$out/raw.new/claude/"
    claude_entries "$f" >>"$work/entries.jsonl"
  done <"$board/sessions"
fi
if [[ -f "$board/codex-sessions" ]]; then
  while read -r role f; do
    [[ -n "${f:-}" && -f "$f" ]] || continue
    cp "$f" "$out/raw.new/codex/$role-$(basename "$f")"
    codex_entries "$role" "$f" >>"$work/entries.jsonl"
  done <"$board/codex-sessions"
fi
for f in events.log claude.json checker.json sessions codex-sessions; do
  if [[ -f "$board/$f" ]]; then cp "$board/$f" "$out/raw.new/board/"; fi
done
if [[ -d "$board/reports" ]]; then cp -R "$board/reports" "$out/raw.new/reports"; fi
if [[ -f "$board/events.log" ]]; then
  jq -Rc "$TS"' capture("^(?<at>\\S+) (?<rest>.*)$") | {t: (.at | ts), tag: "BOARD", text: .rest}' \
    "$board/events.log" >>"$work/entries.jsonl" 2>/dev/null || true
fi

{
  echo "# $id: Claude and ChatGPT log"
  echo
  echo "Merged from Claude's transcripts, ChatGPT's sessions and the board. Full sources: raw/."
  echo
  jq -rs 'sort_by(.t) | .[] | "**\(.t | strflocaltime("%Y-%m-%d %H:%M:%S")) · \(.tag)** \(.text)\n"' "$work/entries.jsonl"
} >"$work/log.md"

mv "$work/log.md" "$out/log.md"
rm -rf "$out/raw"
mv "$out/raw.new" "$out/raw"
