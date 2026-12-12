#!/usr/bin/env bash
# shellcheck disable=SC2016  # GraphQL queries use $vars on purpose
# Linear for Herdr and duo: the user's open tickets, one ticket's state, and moving a ticket to
# In Progress when work starts. The only write is that state change, and only from Triage,
# Backlog or Todo. The API key comes from the macOS Keychain (service linear-api-key) and is
# never printed or written anywhere.
# Usage: linear.sh mine | week | progress | details | issue <ID> | start <ID>
set -euo pipefail

API="${LINEAR_API:-https://api.linear.app/graphql}"
CURL="${LINEAR_CURL:-curl}"

usage() { echo "usage: linear.sh mine | week | progress | details | issue <ID> | start <ID>" >&2; exit 2; }

key() {
  if [[ -n "${LINEAR_KEY:-}" ]]; then printf '%s' "$LINEAR_KEY"; return; fi
  security find-generic-password -a "$USER" -s linear-api-key -w 2>/dev/null || {
    echo "linear.sh: no Linear API key in the Keychain (service linear-api-key)" >&2
    exit 1
  }
}

# gql <query> [jq args building .variables...]: POST, print the JSON, fail on transport or API errors.
gql() {
  local query="$1" body out k
  shift
  body="$(jq -nc --arg q "$query" "$@" '{query: $q, variables: ($ARGS.named | del(.q))}')"
  k="$(key)"
  # The key goes in as a header read from stdin (-H @-), so it never shows in `ps`.
  # -f: an HTTP error (5xx page, 401) is a failure, not JSON for jq to choke on.
  out="$(printf 'Authorization: %s\n' "$k" | "$CURL" -sSf --max-time 20 "$API" -H @- -H 'Content-Type: application/json' -d "$body" 2>/dev/null)" || {
    echo "linear.sh: couldn't reach Linear" >&2
    exit 1
  }
  jq -e . >/dev/null 2>&1 <<<"$out" || { echo "linear.sh: Linear sent something unreadable" >&2; exit 1; }
  printf '%s' "$out"
}

# monday_iso <weeks-back>: Monday 00:00 local time, that many weeks ago, as UTC ISO.
monday_iso() {
  local days_back monday
  days_back=$(( ($(date +%u) + 6) % 7 + 7 * $1 ))
  monday="$(date -v-"${days_back}"d -v0H -v0M -v0S +%s 2>/dev/null || date -d "$(date -d "-${days_back} days" +%F) 00:00" +%s)"
  date -u -r "$monday" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$monday" +%Y-%m-%dT%H:%M:%SZ
}

cmd="${1:-}"
case "$cmd" in
  mine)
    [[ $# -eq 1 ]] || usage
    out="$(gql 'query { viewer { assignedIssues(first: 100, filter: {state: {type: {in: ["triage","backlog","unstarted","started"]}}}) {
      nodes { identifier title url priority priorityLabel updatedAt dueDate estimate state { name type } team { key }
        project { name } cycle { number } labels(first: 4) { nodes { name color } } } } } }')"
    if [[ "$(jq -r '.data.viewer.assignedIssues.nodes | type' <<<"$out")" != "array" ]]; then
      echo "linear.sh: $(jq -r '[.errors[]?.message] | join("; ") // "unexpected reply"' <<<"$out")" >&2
      exit 1
    fi
    # Urgent (1) first, no priority (0) last; then most recently updated.
    jq -c '.data.viewer.assignedIssues.nodes
      | map({id: .identifier, title, url, priority, priorityLabel, updatedAt, dueDate, estimate, state: .state.name, stateType: .state.type,
          team: .team.key, project: (.project.name // null), cycle: (.cycle.number // null),
          labels: ((.labels.nodes // []) | map({name, color}))})
      | sort_by(.updatedAt) | reverse | sort_by(if .priority == 0 then 9 else .priority end)' <<<"$out" ;;
  week)
    # This week's throughput: tickets done since Monday 00:00 local, and in review right now.
    [[ $# -eq 1 ]] || usage
    since="$(monday_iso 0)"
    out="$(gql 'query($since: DateTimeOrDuration!) { viewer {
      done: assignedIssues(first: 100, filter: {completedAt: {gte: $since}}) { nodes { identifier } }
      review: assignedIssues(first: 100, filter: {state: {name: {eq: "In Review"}}}) { nodes { identifier } } } }' --arg since "$since")"
    if [[ "$(jq -r '.data.viewer.done.nodes | type' <<<"$out")" != "array" ]]; then
      echo "linear.sh: $(jq -r '[.errors[]?.message] | join("; ")' <<<"$out")" >&2
      exit 1
    fi
    jq -c --arg since "$since" '{done: (.data.viewer.done.nodes | length), review: (.data.viewer.review.nodes | length), since: $since}' <<<"$out" ;;
  progress)
    # For the Progress page: when each of your tickets was completed over the last 8 weeks
    # (the page buckets them by day and week), and how many are in review now.
    [[ $# -eq 1 ]] || usage
    since="$(monday_iso 7)"
    out="$(gql 'query($since: DateTimeOrDuration!) { viewer {
      done: assignedIssues(first: 250, filter: {completedAt: {gte: $since}}) { nodes { identifier title url completedAt } }
      review: assignedIssues(first: 100, filter: {state: {name: {eq: "In Review"}}}) { nodes { identifier } } } }' --arg since "$since")"
    if [[ "$(jq -r '.data.viewer.done.nodes | type' <<<"$out")" != "array" ]]; then
      echo "linear.sh: $(jq -r '[.errors[]?.message] | join("; ")' <<<"$out")" >&2
      exit 1
    fi
    jq -c --arg since "$since" --arg monday "$(monday_iso 0)" '{since: $since, monday: $monday,
      completed: [.data.viewer.done.nodes[].completedAt], review: (.data.viewer.review.nodes | length),
      items: [.data.viewer.done.nodes[] | {id: .identifier, title, url, completedAt}]}' <<<"$out" ;;
  details)
    # Every open ticket assigned to you, backlog included, with its description (one line, capped).
    [[ $# -eq 1 ]] || usage
    out="$(gql 'query { viewer { assignedIssues(first: 100, filter: {state: {type: {in: ["triage","backlog","unstarted","started"]}}}) {
      nodes { identifier title url priorityLabel estimate state { name type } project { name } description } } } }')"
    if [[ "$(jq -r '.data.viewer.assignedIssues.nodes | type' <<<"$out")" != "array" ]]; then
      echo "linear.sh: $(jq -r '[.errors[]?.message] | join("; ")' <<<"$out")" >&2
      exit 1
    fi
    jq -c '.data.viewer.assignedIssues.nodes | map({id: .identifier, title, url, priorityLabel, estimate, state: .state.name,
      stateType: .state.type, project: (.project.name // null),
      description: (if .description == null then null else (.description | gsub("\\s+"; " ") | .[0:1500]) end)})' <<<"$out" ;;
  issue | start)
    [[ $# -eq 2 && "$2" =~ ^[A-Z]+-[0-9]+$ ]] || usage
    id="$2"
    out="$(gql 'query($id: String!) { issue(id: $id) { id identifier title url priorityLabel state { name type } assignee { name }
      team { key states { nodes { id name type position } } }
      comments(last: 1) { nodes { body createdAt user { name } } } } }' --arg id "$id")"
    if [[ "$(jq -r '.data.issue.id // ""' <<<"$out")" == "" ]]; then
      # "Not found" is a made-up or other-workspace ticket; anything else (auth, rate limit) is an error.
      err="$(jq -r '[.errors[]?.message] | join("; ")' <<<"$out")"
      if [[ -n "$err" && "$err" != *"not found"* && "$err" != *"Not found"* ]]; then
        echo "linear.sh: $err" >&2
        exit 1
      fi
      if [[ "$cmd" == "start" ]]; then echo "$id is not in Linear"; exit 0; fi
      echo "linear.sh: $id is not in Linear" >&2
      exit 1
    fi
    if [[ "$cmd" == "issue" ]]; then
      jq -c '.data.issue | {id: .identifier, title, url, priorityLabel, state: .state.name, stateType: .state.type,
        assignee: (.assignee.name // null),
        comment: (.comments.nodes[-1] // null | if . == null then null else
          {author: (.user.name // "someone"), at: .createdAt, body: (.body | gsub("\\s+"; " ") | .[0:240])} end)}' <<<"$out"
      exit 0
    fi
    type="$(jq -r '.data.issue.state.type' <<<"$out")"
    if [[ "$type" != "triage" && "$type" != "backlog" && "$type" != "unstarted" ]]; then
      echo "$id is already $(jq -r '.data.issue.state.name' <<<"$out")"
      exit 0
    fi
    # The team's "In Progress", else its first started state.
    target="$(jq -c '.data.issue.team.states.nodes | map(select(.type == "started")) | sort_by(.position)
      | ((map(select(.name == "In Progress")) | first) // first)' <<<"$out")"
    [[ "$target" != "null" ]] || { echo "linear.sh: $id's team has no started state" >&2; exit 1; }
    res="$(gql 'mutation($id: String!, $state: String!) { issueUpdate(id: $id, input: {stateId: $state}) { success } }' \
      --arg id "$(jq -r '.data.issue.id' <<<"$out")" --arg state "$(jq -r .id <<<"$target")")"
    [[ "$(jq -r '.data.issueUpdate.success' <<<"$res")" == "true" ]] || { echo "linear.sh: Linear refused the update" >&2; exit 1; }
    echo "moved $id to $(jq -r .name <<<"$target")" ;;
  *) usage ;;
esac
