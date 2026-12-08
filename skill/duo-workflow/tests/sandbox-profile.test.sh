#!/usr/bin/env bash
# Proves the checker's Codex profile (~/.codex/duo-checker.config.toml) enforces the
# "never push, post or touch credentials" rules, instead of relying on instructions.
# Run: bash tests/sandbox-profile.test.sh   (needs codex and a running Herdr core)
set -uo pipefail

fails=0
assert_eq() {
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: expected [$2] got [$3]"; fails=$((fails + 1)); fi
}
# sbx <command>: run a bash command inside the checker's sandbox; prints ALLOWED or BLOCKED.
sbx() {
  if (cd "$HOME/.herdr" && perl -e 'alarm 20; exec @ARGV' codex --profile duo-checker sandbox -- bash -c "$1" >/dev/null 2>&1); then
    echo ALLOWED
  else
    echo BLOCKED
  fi
}

probe="$HOME/Developer/work/.duo-sandbox-probe-$$"
mkdir -p "$HOME/.herdr"

# Must still work
assert_eq "hc talks to Herdr" ALLOWED "$(sbx "$HOME/.local/bin/hc ls --json")"
assert_eq "reads ordinary files" ALLOWED "$(sbx "cat $HOME/.zshrc")"
assert_eq "writes under ~/.herdr" ALLOWED "$(sbx "touch $HOME/.herdr/.probe-$$ && rm $HOME/.herdr/.probe-$$")"
assert_eq "git reads a repo" ALLOWED "$(sbx "git --no-optional-locks -C $HOME/.claude/plugins/cache/anthropic-plugin-directory/superpowers/7.0.2-22f0b463e7a5 log -1 2>/dev/null || git --version")"

# Must be blocked: writing Claude's code folders
assert_eq "no writes in ~/Developer/work" BLOCKED "$(sbx "touch $probe")"
rm -f "$probe"
assert_eq "no writes in ticket-notes (plans)" BLOCKED "$(sbx "touch $HOME/Developer/ticket-notes/.probe-$$")"
rm -f "$HOME/Developer/ticket-notes/.probe-$$"

# Must be blocked: sign-ins and credentials
assert_eq "no git-host sign-in" BLOCKED "$(sbx "cat $HOME/.config/gh/hosts.yml")"
assert_eq "no SSH keys" BLOCKED "$(sbx "ls $HOME/.ssh")"
assert_eq "no GitHub CLI token" BLOCKED "$(sbx "cat $HOME/.config/gh/hosts.yml")"
assert_eq "no npm token" BLOCKED "$(sbx "cat $HOME/.npmrc")"
assert_eq "no keychain" BLOCKED "$(sbx "ls $HOME/Library/Keychains")"

# Must be blocked: the internet (pushing, posting, staging, production)
assert_eq "no https to the internet" BLOCKED "$(sbx "curl -sS --max-time 8 -o /dev/null https://example.com")"
assert_eq "no GitHub (push/PR/post)" BLOCKED "$(sbx "curl -sS --max-time 8 -o /dev/null https://github.com")"
assert_eq "no internet" BLOCKED "$(sbx "curl -sS --max-time 8 -o /dev/null https://example.com")"
assert_eq "no git over https" BLOCKED "$(sbx "GIT_TERMINAL_PROMPT=0 git ls-remote https://github.com/git/git HEAD")"
assert_eq "no git over ssh" BLOCKED "$(sbx "ssh -o BatchMode=yes -o ConnectTimeout=8 -T git@github.com; [[ \$? -eq 1 ]]")"
assert_eq "no Slack" BLOCKED "$(sbx "curl -sS --max-time 8 -o /dev/null https://slack.com")"

echo "---"
if [[ $fails -eq 0 ]]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
