#!/usr/bin/env bash
# Installs herdr-agent-dashboard into the places Herdr, herdr-core, Codex and Claude Code read.
# Usage: ./install.sh [--dry-run] [--force]
#   Existing files are left alone unless --force (then they're backed up as <file>.bak-<time>).
set -euo pipefail
cd "$(dirname "$0")"
dry=0; force=0
for a in "$@"; do
  case "$a" in --dry-run) dry=1 ;; --force) force=1 ;; *) echo "usage: ./install.sh [--dry-run] [--force]" >&2; exit 2 ;; esac
done
stamp="$(date +%Y%m%d-%H%M%S)"

# put <src> <dest>: copy a file or folder, never silently over an existing one.
put() {
  local src="$1" dest="$2"
  if [[ -e "$dest" && $force -eq 0 ]]; then echo "skip   $dest (exists; --force to replace)"; return; fi
  if [[ $dry -eq 1 ]]; then echo "would  $dest"; return; fi
  mkdir -p "$(dirname "$dest")"
  if [[ -e "$dest" ]]; then mv "$dest" "$dest.bak-$stamp"; fi
  cp -R "$src" "$dest"
  echo "wrote  $dest"
}

put herdr/mods/today "$HOME/.config/herdr-app/mods/today"
put herdr/mods/agent-header "$HOME/.config/herdr-app/mods/agent-header"
put herdr/layouts/today.json "$HOME/.config/herdr-app/layouts/today.json"
for t in herdr/themes/*.json; do put "$t" "$HOME/.config/herdr-app/themes/$(basename "$t")"; done
put herdr-core/templates/checker.md "$HOME/.config/herdr-core/templates/checker.md"
put herdr-core/templates/checker-watch.md "$HOME/.config/herdr-core/templates/checker-watch.md"
put bin/duo "$HOME/.local/bin/duo"
put skill/duo-workflow "$HOME/.claude/skills/duo-workflow"

# ChatGPT's sandbox profile needs absolute paths: fill in this Mac's home folder.
codex="$HOME/.codex/duo-checker.config.toml"
if [[ -e "$codex" && $force -eq 0 ]]; then echo "skip   $codex (exists; --force to replace)"
elif [[ $dry -eq 1 ]]; then echo "would  $codex"
else
  mkdir -p "$HOME/.codex"
  if [[ -e "$codex" ]]; then mv "$codex" "$codex.bak-$stamp"; fi
  sed "s|__HOME__|$HOME|g" codex/duo-checker.config.toml >"$codex"
  echo "wrote  $codex"
fi
echo "Next: README.md, 'After installing'."
