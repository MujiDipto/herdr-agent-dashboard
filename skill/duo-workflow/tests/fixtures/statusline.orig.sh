#!/bin/bash
# Claude Code status line: model | 5-hour plan usage | weekly plan usage.
# Reads the status line JSON on stdin. No network; a missing field is skipped.
input=$(cat 2>/dev/null)

if ! command -v jq >/dev/null 2>&1; then
  echo "Claude"
  exit 0
fi

fields=$(printf '%s' "$input" | jq -r '[
  (.model.display_name // "Claude"),
  (.rate_limits.five_hour.used_percentage // ""),
  (.rate_limits.five_hour.resets_at // ""),
  (.rate_limits.seven_day.used_percentage // ""),
  (.rate_limits.seven_day.resets_at // "")
] | map(tostring) | join("\u001f")' 2>/dev/null)

IFS=$'\037' read -r model h5 h5_reset wk wk_reset <<EOF
$fields
EOF

[ -z "$model" ] && model="Claude"

# A reset time (Unix seconds) as local time; empty if it can't be read.
at() {
  case "$1" in ''|*[!0-9]*) return ;; esac
  date -r "$1" "$2" 2>/dev/null | tr 'APM' 'apm'
}

out="$model"

if [ -n "$h5" ]; then
  seg="5h $(printf '%.0f' "$h5")%"
  t=$(at "$h5_reset" '+%-I:%M%p')
  [ -n "$t" ] && seg="$seg (resets $t)"
  out="$out | $seg"
fi

if [ -n "$wk" ]; then
  seg="week $(printf '%.0f' "$wk")%"
  t=$(at "$wk_reset" '+%a %-I%p')
  [ -n "$t" ] && seg="$seg (resets $t)"
  out="$out | $seg"
fi

printf '%s\n' "$out"
