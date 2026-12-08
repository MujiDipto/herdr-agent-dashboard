# Also keep the latest input for Herdr's agent headers (model and usage meters).
# Written atomically; never changes or fails the status line.
(
  sid=$(printf '%s' "$input" | jq -r '.session_id // empty' 2>/dev/null)
  if [ -n "$sid" ]; then
    d="$HOME/.herdr/usage/claude"
    # The Claude process (our parent, or its parent if a shell sits between) identifies
    # this session's terminal exactly, even after /clear starts a new session id.
    p1=$PPID
    p2=$(ps -o ppid= -p "$p1" 2>/dev/null | tr -d ' ')
    case "$p2" in '' | *[!0-9]*) p2=0 ;; esac
    mkdir -p "$d" &&
      tmp=$(mktemp "$d/.cache.XXXXXX" 2>/dev/null) &&
      printf '%s' "$input" | jq -c --argjson t "$(date +%s)" --argjson a "$p1" --argjson b "$p2" \
        '. + {cached_at: $t, pids: [$a, $b]}' >"$tmp" &&
      mv "$tmp" "$d/$sid.json"
  fi
) 2>/dev/null || true
