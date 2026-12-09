#!/usr/bin/env bash
# Fake curl for linear.test.sh: answers by what the GraphQL query asks for; logs each body.
[[ -n "${FAKE_ARGS:-}" ]] && printf '%s\n' "$*" >>"$FAKE_ARGS"
[[ -n "${FAKE_STDIN:-}" ]] && cat >>"$FAKE_STDIN"
body=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -d|--data|--data-binary) body="$2"; shift 2 ;;
    *) shift ;;
  esac
done
[[ -n "${FAKE_LOG:-}" ]] && printf '%s\n' "$body" >>"$FAKE_LOG"
[[ "${FAKE_FAIL:-}" == "1" ]] && exit 7
if [[ "${FAKE_AUTH:-}" == "1" ]]; then echo '{"errors":[{"message":"Authentication required, not authenticated"}]}'; exit 0; fi
q="$(jq -r .query <<<"$body")"
id="$(jq -r '.variables.id // ""' <<<"$body")"
D="$(dirname "$0")"
if [[ "$q" == *"completedAt"* ]]; then cat "$D/week.json"; exit 0; fi
if [[ "$q" == *"description"* ]]; then cat "$D/details.json"; exit 0; fi
if [[ "$q" == *"assignedIssues"* ]]; then cat "$D/mine.json"; exit 0; fi
if [[ "$q" == *"issueUpdate"* ]]; then echo '{"data":{"issueUpdate":{"success":true}}}'; exit 0; fi
if [[ "$q" == *"issue("* ]]; then
  if [[ -f "$D/issue-$id.json" ]]; then cat "$D/issue-$id.json"; else echo '{"data":null,"errors":[{"message":"Entity not found: Issue"}]}'; fi
  exit 0
fi
echo '{"errors":[{"message":"unexpected query"}]}'
