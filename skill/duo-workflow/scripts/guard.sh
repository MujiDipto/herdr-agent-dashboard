#!/usr/bin/env bash
# guard.sh: a Claude Code PreToolUse hook for duo-workflow ticket sessions only.
# It does nothing unless DUO_TICKET is set (duo starts Claude with it), so v1 and any other
# Claude session are untouched. In a v2 ticket session:
#   - while ChatGPT's STOP is active (board checker.json .stop): no edits, subagents or commands,
#     except looking (read-only commands), stopping subagents, and board.sh clear-stop after the
#     person's go;
#   - never: pushing to main/master, force or delete pushes, pushing to a read-only remote
#     (DUO_READONLY_REMOTES, space-separated remote names), approving a PR;
#   - push and PR only after ChatGPT approved the push gate (reports/gate-7.md: DECISION: APPROVE);
#   - ask the person: merging a PR, anything aimed at staging (DUO_STAGING_PATTERN, a regex;
#     default: the word "staging").
# Reads the hook JSON on stdin; prints a permission decision (deny wins over ask) or nothing.
set -uo pipefail

[[ -n "${DUO_TICKET:-}" ]] || exit 0
input="$(cat)"
tool="$(jq -r '.tool_name // ""' <<<"$input")"
cmd="$(jq -r '.tool_input.command // ""' <<<"$input")"
cwd="$(jq -r '.cwd // ""' <<<"$input")"
dir="${DUO_BOARD_ROOT:-$HOME/.herdr/boards}/$DUO_TICKET"

decide() {
  jq -nc --arg d "$1" --arg r "$2" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: $d, permissionDecisionReason: $r}}'
  exit 0
}

# Split a shell command into simple commands (on && || ; | and newlines). Quotes are not parsed:
# good enough for the commands this guards, and it errs towards seeing more segments.
segments() { printf '%s\n' "$1" | sed -E 's/(&&|\|\||;|\|)/\n/g' | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' | grep -v '^$'; }

# A command that only looks: allowed while stopped.
read_only() {
  local s="$1"
  [[ "$s" =~ ^cd([[:space:]]|$) ]] && return 0
  [[ "$s" =~ ^(cat|head|tail|ls|pwd|wc|jq|grep|rg|find|echo|date|stat|diff)([[:space:]]|$) ]] && return 0
  [[ "$s" =~ ^git([[:space:]]+-C[[:space:]]+[^[:space:]]+)?[[:space:]]+(status|log|diff|show|branch|rev-parse|remote)([[:space:]]|$) ]] && return 0
  [[ "$s" =~ board\.sh[[:space:]]+clear-stop[[:space:]] ]] && return 0
  return 1
}

# ---------- the stop guard ----------
stop="$(jq -c '.stop // null' "$dir/checker.json" 2>/dev/null || echo null)"
if [[ -n "$stop" && "$stop" != "null" ]]; then
  why="$(jq -r '.reason // "a serious problem"' <<<"$stop")"
  msg="ChatGPT stopped this ticket: $why. Halt: tell the person the reason and the evidence (board checker.json), and wait for their go in this session. Reading is still allowed."
  case "$tool" in
    Read|Grep|Glob|LS|TaskStop|TaskList|TaskGet|TodoWrite|ToolSearch|AskUserQuestion) exit 0 ;;
    Bash)
      while IFS= read -r s; do read_only "$s" || decide deny "$msg"; done < <(segments "$cmd")
      exit 0 ;;
    *) decide deny "$msg" ;;
  esac
fi

[[ "$tool" == "Bash" ]] || exit 0

approved_push() { head -1 "$dir/reports/gate-7.md" 2>/dev/null | grep -qx 'DECISION: APPROVE'; }
gate_msg="Pushing and opening the PR wait for ChatGPT's push gate: send GATE phase=7 name=push and wait for reports/gate-7.md to say DECISION: APPROVE."

ask=""
here="$cwd"
while IFS= read -r s; do
  # Follow `cd` so a bare `git push` is judged in the right repo.
  if [[ "$s" =~ ^cd[[:space:]]+([^[:space:]]+) ]]; then
    d="${BASH_REMATCH[1]}"; d="${d/#\~/$HOME}"
    if [[ "$d" == /* ]]; then here="$d"; else here="$here/$d"; fi
    continue
  fi
  read -ra w <<<"$s"
  # Skip leading VAR=value assignments.
  while [[ ${#w[@]} -gt 0 && "${w[0]}" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; do w=("${w[@]:1}"); done
  [[ ${#w[@]} -gt 0 ]] || continue

  # Anything aimed at staging asks the person.
  if [[ "$s" =~ ${DUO_STAGING_PATTERN:-staging} ]]; then
    ask="This reaches staging: only with the person's say-so."
  fi

  if [[ "${w[0]}" == "git" ]]; then
    i=1; repo="$here"
    while [[ $i -lt ${#w[@]} && "${w[$i]}" =~ ^-(C|c)$ ]]; do
      [[ "${w[$i]}" == "-C" ]] && { p="${w[$((i + 1))]}"; if [[ "$p" == /* ]]; then repo="$p"; else repo="$repo/$p"; fi; }
      i=$((i + 2))
    done
    [[ "${w[$i]:-}" == "push" ]] || continue
    args=("${w[@]:$((i + 1))}")
    positional=()
    for a in "${args[@]+"${args[@]}"}"; do
      case "$a" in
        --force|-f|--force-with-lease*|--force-if-includes|--mirror|--all|--delete|-d|--prune)
          decide deny "No force, delete or whole-repo pushes from a ticket session ($a)." ;;
        -*) ;;
        *) positional+=("$a") ;;
      esac
    done
    remote="${positional[0]:-}"
    for ro in ${DUO_READONLY_REMOTES:-}; do
      [[ "$remote" == "$ro" ]] && decide deny "$ro is read-only: push to your main remote."
    done
    refspecs=("${positional[@]:1}")
    for r in "${refspecs[@]+"${refspecs[@]}"}"; do
      [[ "$r" == +* ]] && decide deny "No force pushes ($r)."
      [[ "$r" == :* ]] && decide deny "No branch deletions ($r)."
      dest="${r##*:}"
      [[ "$dest" =~ ^(refs/heads/)?(main|master)$ ]] && decide deny "Never push to $dest: push your users/ branch and open a PR."
    done
    if [[ ${#refspecs[@]} -eq 0 ]]; then
      branch="$(git -C "$repo" symbolic-ref --short HEAD 2>/dev/null || echo "")"
      [[ "$branch" == "main" || "$branch" == "master" ]] && decide deny "You're on $branch: never push it. Push your users/ branch."
    fi
    approved_push || decide deny "$gate_msg"
  fi

  if [[ "${w[0]}" == "reach" || "${w[0]}" == "gh" ]]; then
    sub=""
    for ((k = 1; k < ${#w[@]} - 1; k++)); do
      if [[ "${w[$k]}" == "pr" || "${w[$k]}" == "pull-request" ]]; then sub="${w[$((k + 1))]}"; break; fi
    done
    case "$sub" in
      review) decide deny "Approving PRs is for human reviewers, never the ticket's own agents." ;;
      merge) ask="Merging is the person's call: they confirm each merge." ;;
      create) approved_push || decide deny "$gate_msg" ;;
    esac
  fi
done < <(segments "$cmd")

[[ -n "$ask" ]] && decide ask "$ask"
exit 0
