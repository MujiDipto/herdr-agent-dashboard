#!/usr/bin/env bash
# Tests for scripts/checker-scratch.sh. Run: bash tests/checker-scratch.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRATCH="$HERE/../scripts/checker-scratch.sh"
T="$(mktemp -d)"
export DUO_CHECKER_ROOT="$T/checker"
trap 'rm -rf "$T"' EXIT

fails=0
assert_eq() {
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi
}

wt="$T/core-test-1"
git init -q "$wt"
git -C "$wt" config user.email t@t && git -C "$wt" config user.name t
printf 'one\n' >"$wt/a.txt"
printf 'ignored.txt\nnode_modules/\n' >"$wt/.gitignore"
git -C "$wt" add . && git -C "$wt" commit -q -m init
printf 'two\n' >"$wt/a.txt"        # modified tracked
printf 'new\n' >"$wt/b.txt"        # untracked
printf 'secret\n' >"$wt/ignored.txt" # ignored
mkdir -p "$wt/node_modules/pkg" "$wt/packages/api/node_modules/dep" # installed deps (ignored)
printf 'v1\n' >"$wt/node_modules/pkg/index.js"
printf 'd1\n' >"$wt/packages/api/node_modules/dep/index.js"
printf 'lock-v1\n' >"$wt/pnpm-lock.yaml"
before="$(git -C "$wt" status --porcelain)"

out="$(bash "$SCRATCH" sync TEST-1 "$wt")"
s="$DUO_CHECKER_ROOT/TEST-1/core-test-1"
assert_eq "sync prints scratch path" "$s" "$out"
assert_eq "scratch has modified content" "two" "$(cat "$s/a.txt" 2>/dev/null)"
assert_eq "scratch has untracked file" "new" "$(cat "$s/b.txt" 2>/dev/null)"
assert_eq "scratch lacks ignored file" "no" "$([[ -e "$s/ignored.txt" ]] && echo yes || echo no)"
assert_eq "worktree status unchanged" "$before" "$(git -C "$wt" status --porcelain)"
assert_eq "deps copied from worktree" "v1" "$(cat "$s/node_modules/pkg/index.js" 2>/dev/null)"
assert_eq "nested deps copied" "d1" "$(cat "$s/packages/api/node_modules/dep/index.js" 2>/dev/null)"
assert_eq "scratch at worktree HEAD" "$(git -C "$wt" rev-parse HEAD)" "$(git -C "$s" rev-parse HEAD 2>/dev/null)"

printf 'three\n' >"$wt/a.txt"
rm "$wt/b.txt"
mkdir -p "$s/node_modules" && printf x >"$s/node_modules/keep" # deps survive a re-sync
bash "$SCRATCH" sync TEST-1 "$wt" >/dev/null
assert_eq "re-sync picks up later edit" "three" "$(cat "$s/a.txt")"
assert_eq "re-sync drops deleted untracked" "no" "$([[ -e "$s/b.txt" ]] && echo yes || echo no)"
assert_eq "re-sync keeps deps when lockfile unchanged" "yes" "$([[ -e "$s/node_modules/keep" ]] && echo yes || echo no)"
printf 'v2\n' >"$wt/node_modules/pkg/index.js"
printf 'lock-v2\n' >"$wt/pnpm-lock.yaml"
bash "$SCRATCH" sync TEST-1 "$wt" >/dev/null
assert_eq "re-sync recopies deps when lockfile changed" "v2" "$(cat "$s/node_modules/pkg/index.js")"

git -C "$wt" commit -q -am second
bash "$SCRATCH" sync TEST-1 "$wt" >/dev/null
assert_eq "re-sync follows new HEAD" "$(git -C "$wt" rev-parse HEAD)" "$(git -C "$s" rev-parse HEAD)"

bash "$SCRATCH" sync foo "$wt" >/dev/null 2>&1
assert_eq "bad id exits 2" "2" "$?"
bash "$SCRATCH" sync TEST-1 "$T/nope" >/dev/null 2>&1
assert_eq "non-repo exits 2" "2" "$?"

bash "$SCRATCH" remove TEST-1 >/dev/null
assert_eq "remove deletes folder" "no" "$([[ -e "$DUO_CHECKER_ROOT/TEST-1" ]] && echo yes || echo no)"
assert_eq "source repo has no worktree entry" "no" "$([[ -e "$wt/.git/worktrees" ]] && echo yes || echo no)"

# Inside the checker's real sandbox (Codex profile duo-checker: writes only under ~/.herdr):
# sync must work while the source repo is read-only to it, and must not write to the source repo.
if command -v codex >/dev/null; then
  B="$HOME/.herdr/sbx-test-$$"
  SRC="$HOME/.duo-sbx-src-$$/src-test-2" # outside ~/.herdr: read-only in the sandbox
  mkdir -p "$B/checker" "$(dirname "$SRC")"
  git init -q "$SRC"
  git -C "$SRC" config user.email t@t && git -C "$SRC" config user.name t
  printf 'one\n' >"$SRC/a.txt" && printf 'node_modules/\n' >"$SRC/.gitignore"
  git -C "$SRC" add . && git -C "$SRC" commit -q -m init
  printf 'two\n' >"$SRC/a.txt"
  mkdir -p "$SRC/node_modules/pkg" && printf 'v1\n' >"$SRC/node_modules/pkg/index.js"
  ( cd "$B/checker" && codex --profile duo-checker sandbox -- \
      env DUO_CHECKER_ROOT="$B/checker" bash "$SCRATCH" sync TEST-2 "$SRC" ) >"$B/out" 2>&1
  assert_eq "sandboxed sync succeeds" "0" "$?"
  assert_eq "sandboxed scratch has the change" "two" "$(cat "$B/checker/TEST-2/src-test-2/a.txt" 2>/dev/null)"
  assert_eq "sandboxed scratch has the deps" "v1" "$(cat "$B/checker/TEST-2/src-test-2/node_modules/pkg/index.js" 2>/dev/null)"
  assert_eq "source repo has no worktree entry" "no" "$([[ -e "$SRC/.git/worktrees" ]] && echo yes || echo no)"
  ( cd "$B/checker" && codex --profile duo-checker sandbox -- touch "$SRC/evil" ) >/dev/null 2>&1
  assert_eq "sandbox really blocks the source repo" "no" "$([[ -e "$SRC/evil" ]] && echo yes || echo no)"
  rm -rf "$B" "$(dirname "$SRC")"
else
  echo "skip sandbox case: codex not installed"
fi

echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
