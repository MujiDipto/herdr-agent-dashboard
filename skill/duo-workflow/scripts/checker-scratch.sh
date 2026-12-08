#!/usr/bin/env bash
# The ChatGPT checker's throwaway copy of Claude's work, so it can run tests without
# touching Claude's worktrees.
#   checker-scratch.sh sync <TICKET-ID> <worktree>...   copy each worktree's HEAD + uncommitted changes; prints scratch paths
#   checker-scratch.sh remove <TICKET-ID>               delete every scratch copy for the ticket
# Scratch copies live in ${DUO_CHECKER_ROOT:-~/.herdr/checker}/<ID>/<worktree folder name>.
# Each copy is a shared clone (reads the source's objects; never writes to the source repo).
# Ignored files in a scratch copy (node_modules etc.) survive a re-sync; dependencies are installed by the checker.
set -euo pipefail

ROOT="${DUO_CHECKER_ROOT:-$HOME/.herdr/checker}"

usage() {
  echo "usage: checker-scratch.sh sync <TICKET-ID> <worktree>... | remove <TICKET-ID>" >&2
  exit 2
}

[[ $# -ge 2 ]] || usage
cmd="$1"
id="$2"
shift 2
[[ "$id" =~ ^[A-Z]+-[0-9]+$ ]] || usage
base="$ROOT/$id"

# copy_deps <worktree> <scratch>: give the scratch copy Claude's installed packages.
# The checker's sandbox has no internet, so it can't install them itself. APFS clones
# (cp -c) make this fast and nearly free. Recopied only when the lockfiles change.
copy_deps() {
  local wt="$1" scratch="$2" lock marker="$2/.git/duo-deps" dir rel
  # missing lockfiles are normal (a repo has one kind); don't let pipefail end the script
  lock="$({ cat "$wt/pnpm-lock.yaml" "$wt/yarn.lock" "$wt/package-lock.json" 2>/dev/null || true; } | shasum | cut -d' ' -f1)"
  if [[ -e "$scratch/node_modules" && -f "$marker" && "$(cat "$marker")" == "$lock" ]]; then return 0; fi
  while IFS= read -r -d '' dir; do
    rel="${dir#"$wt"/}"
    rm -rf "${scratch:?}/$rel"
    mkdir -p "$(dirname "$scratch/$rel")"
    cp -cR "$dir" "$scratch/$rel" 2>/dev/null || cp -R "$dir" "$scratch/$rel"
  done < <(find "$wt" -name .git -prune -o -type d -name node_modules -prune -print0)
  echo "$lock" >"$marker"
}

sync_one() {
  local wt="$1" scratch head
  git --no-optional-locks -C "$wt" rev-parse --show-toplevel >/dev/null 2>&1 || { echo "checker-scratch.sh: not a git worktree: $wt" >&2; exit 2; }
  wt="$(git -C "$wt" rev-parse --show-toplevel)"
  scratch="$base/$(basename "$wt")"
  head="$(git -C "$wt" rev-parse HEAD)"
  if [[ ! -e "$scratch/.git" ]]; then
    mkdir -p "$base"
    # A shared clone reads the source's objects and writes nothing to the source repo,
    # so it works inside the checker's sandbox (git worktree add writes to <src>/.git).
    git clone --quiet --shared --no-checkout "$wt" "$scratch"
  fi
  git -C "$scratch" checkout --quiet --detach --force "$head"
  git -C "$scratch" clean --quiet -fd # untracked only; ignored files (deps) stay
  local patch
  patch="$base/.sync.patch" # not $TMPDIR: the checker's sandbox can't write there
  # --no-optional-locks: don't refresh the source repo's index (read-only to the checker).
  git --no-optional-locks -C "$wt" diff --binary HEAD >"$patch"
  if [[ -s "$patch" ]]; then git -C "$scratch" apply --whitespace=nowarn "$patch"; fi
  rm -f "$patch"
  git --no-optional-locks -C "$wt" ls-files --others --exclude-standard -z | while IFS= read -r -d '' f; do
    mkdir -p "$scratch/$(dirname "$f")"
    cp -p "$wt/$f" "$scratch/$f"
  done
  copy_deps "$wt" "$scratch"
  echo "$scratch"
}

case "$cmd" in
  sync)
    [[ $# -ge 1 ]] || usage
    for wt in "$@"; do sync_one "$wt"; done ;;
  remove)
    [[ $# -eq 0 ]] || usage
    [[ -d "$base" ]] || exit 0
    rm -rf "$base" ;;
  *) usage ;;
esac
