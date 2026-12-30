#!/usr/bin/env bash
# Prints a ticket's notes folder: "$DUO_NOTES/tickets/<ID>_<short-name>", or plain <ID> if
# that is what exists (or nothing does yet).
#   ticket-dir.sh <TICKET-ID>               look up only; creates nothing
#   ticket-dir.sh <TICKET-ID> <short-name>  also make it: names a plain <ID> folder, or creates
#                                           one. A folder that already has a name keeps it.
set -euo pipefail

usage() { echo "usage: ticket-dir.sh <TICKET-ID> [short-kebab-name]" >&2; exit 2; }
[[ $# -ge 1 && $# -le 2 ]] || usage
id="$1"
name="${2:-}"
[[ "$id" =~ ^[A-Z]+-[0-9]+$ ]] || usage
[[ -z "$name" || "$name" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] || usage
root="${DUO_NOTES:-$HOME/Developer/ticket-notes}/tickets"

for d in "$root/$id"_*; do
  if [[ -d "$d" ]]; then printf '%s\n' "$d"; exit 0; fi
done
if [[ -z "$name" ]]; then printf '%s\n' "$root/$id"; exit 0; fi
if [[ -d "$root/$id" ]]; then
  mv "$root/$id" "$root/${id}_$name"
else
  mkdir -p "$root/${id}_$name"
fi
printf '%s\n' "$root/${id}_$name"
