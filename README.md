# herdr-agent-dashboard

A [Herdr](https://herdr.dev) setup for working tickets with two AI agents side by side:
**Claude Code** does the work, and **ChatGPT (Codex CLI)** reviews it, approves routine decisions
on your behalf, and can stop Claude. You only get pulled in for what's critical, and you always merge.

![Home](docs/screenshots/home.png)

## What you get

- **Home:** everything waiting on you as decision cards (the question, ChatGPT's reason for
  escalating, and the answers), plus a two-hour timeline per ticket: phases, gates (who approved
  each), each agent's activity, and how long a ticket has been waiting on you. Your plain terminal
  sits below.
- **Ticket pages:** a cockpit per ticket: phase stepper (`Phase 4/8`), lines changed, commits,
  tests, the ticket's "done means" checklist, the decisions ChatGPT made for you, and the Linear
  status. Claude and ChatGPT run in the panes below.
- **Tickets:** your Linear tickets as a board (Backlog, Todo, In Progress, In Review). Start asks
  for a second click, then moves the ticket to In Progress and opens Claude and ChatGPT on it.

![Tickets board (demo data)](docs/screenshots/tickets-board.png)
- **Progress:** your weekly goal, counted in **merged pull requests** (10 by default; one ticket can
  take several). Ten slots fill as PRs merge, with open ones outlined as in review; a chart shows your
  week against the pace you need and where this rate ends up by Friday; the headline tells you when
  you're ahead ("3 merged on a Monday. On pace for 15."). Below: **quick wins**, small tickets a
  read-only agent picks every weekday morning after reading your tickets (backlog included) and the
  code. Dismiss one you don't want (× on the card) and the next pick takes its place; nothing changes
  in Linear, and it isn't suggested again. Last: every PR merged this week.
- **PR status after Ship:** once Claude opens the PR, the card follows it: CI running or failing,
  approvals, conflicts, ready to merge, merged (GitHub via `gh`, or Reach).
- **Learning when to ask you:** every gate card on Home asks "Did this need you?" (Yes / No,
  ChatGPT could decide); answers go on the ticket's board and into `~/.herdr/gate-feedback.jsonl`,
  the data for tuning when ChatGPT escalates. While `~/.herdr/strict-plan-gates` exists (the
  learning period), ChatGPT also escalates the plan gate of every non-small ticket, giving its own
  view first; delete the file to end it.
- **Reminders:** a second notification when a decision has waited an hour, and one at 5 pm.
- **Shortcuts:** ⌘⇧H Home, ⌘⇧T Tickets, ⌘⇧G Progress, ⌘⇧J jump to whatever has waited longest.
- **Sidebar:** Home, Tickets, Progress, and every ticket grouped *Needs you* / *In progress*, with the
  agents' icons and one line on what matters now. Plan usage for both agents at the bottom.
- **Pane headers:** each agent's context meter.

![Ticket page](docs/screenshots/ticket-page.png)

![Progress](docs/screenshots/progress.png)

*The screenshots were taken before the `espresso` theme and the new Progress page (slots and pace chart).*

## How a ticket flows

`duo ACME-123` opens a Herdr space with Claude on the left and the ChatGPT reviewer on the right,
plus a hidden ChatGPT "watch" and a relay that pings it after Claude's turns. The ticket goes
through eight phases: Intake, Setup, Plan, Build, Verify, Review, Ship, Merge.

- **Checkpoints:** ChatGPT reviews the plan, the build, the evidence and the final diff.
- **Gates:** Claude asks ChatGPT instead of you. ChatGPT approves unless the gate touches one of
  eight critical areas (product decisions, stored data or APIs, owner-gated paths, security or
  privacy, infrastructure, dependencies, an unresolved disagreement, or scope beyond the plan).
  Those come to you as an amber card and a notification.
- **Stops:** the watch can halt Claude. Only you clear a stop.
- **Merge:** always yours.

**The guard** (`skill/duo-workflow/scripts/guard.sh`) is a Claude Code hook that only acts in
sessions `duo` starts (it marks them with `DUO_TICKET`), so your other Claude sessions are untouched.
In a ticket session it blocks pushes to `main`/`master`, force and delete pushes, pushes to
read-only remotes (`DUO_READONLY_REMOTES`) and PR approvals; allows `git push` and opening the PR only
after ChatGPT approved the push gate; asks you before any merge and anything matching
`DUO_STAGING_PATTERN` (default: `staging`); and while ChatGPT's STOP is active, allows only reading.
A script Claude writes and runs could still get round it: for a hard guarantee, give Claude its own
git-host account that can push branches and open PRs but can't merge.

ChatGPT runs in a Codex sandbox (`codex/duo-checker.config.toml`): no internet, no access to
your sign-ins, and it can write only to `~/.herdr`. It decides; Claude does the work.

See [`skill/duo-workflow/SKILL.md`](skill/duo-workflow/SKILL.md) for the workflow outline
Claude follows. Adapt the parts marked *(your repo)*: how you verify, push and open PRs.

## Requirements

- macOS, [Herdr](https://herdr.dev) (the app and `hc`, herdr-core)
- [Claude Code](https://claude.com/claude-code) and the [Codex CLI](https://github.com/openai/codex)
- `jq`, `git`, `curl`, `node` (for the tests)
- The [GitHub CLI](https://cli.github.com) (`gh`), signed in, for Progress and PR status
- Optional: a Linear personal API key for the Tickets board

## Install

```sh
git clone https://github.com/MujiDipto/herdr-agent-dashboard.git
cd herdr-agent-dashboard
./install.sh --dry-run   # see what goes where
./install.sh             # never replaces existing files unless you add --force (then backs them up)
```

It installs:

| From | To |
|---|---|
| `herdr/mods/today`, `herdr/mods/agent-header` | `~/.config/herdr-app/mods/` |
| `herdr/layouts/today.json`, `herdr/themes/*` | `~/.config/herdr-app/layouts/`, `themes/` |
| `herdr-core/templates/checker*.md` | `~/.config/herdr-core/templates/` (ChatGPT's instructions) |
| `codex/duo-checker.config.toml` | `~/.codex/` (ChatGPT's sandbox; your home folder is filled in) |
| `bin/duo` | `~/.local/bin/duo` |
| `skill/duo-workflow` | `~/.claude/skills/duo-workflow` (workflow outline and scripts) |

### After installing

1. **Pick the layout:** Herdr's palette → *Switch to Today*.
2. **Claude's usage meters (optional):** add the block in
   [`docs/statusline-cache-snippet.sh`](docs/statusline-cache-snippet.sh) to your Claude Code status
   line script. It caches the status line's input so the dashboard can show plan usage and context.
3. **Linear (optional):** create a personal API key in Linear (Settings → Security & access) and
   store it in the Keychain from a real terminal (it prompts without echoing):

   ```sh
   security add-generic-password -a "$USER" -s linear-api-key -w
   ```

   The key is only read by `skill/duo-workflow/scripts/linear.sh`, passed to curl on stdin,
   and never printed or written to a file. The only thing it ever changes in Linear is moving a
   ticket to In Progress when you start it.
4. **Where your code lives:** `duo` looks for worktrees named `<repo>-<ticket-id>` under
   `~/Developer/work` (set `DUO_WORK_ROOT` to change it). The dashboard reads the same folder for
   lines changed and commits (`WORK` paths in `herdr/mods/today/main.js`).

5. **The guard:** merge [`docs/claude-settings-snippet.json`](docs/claude-settings-snippet.json)
   into `~/.claude/settings.json` (keep your existing hooks).
6. **Shortcuts:** merge [`docs/keys-snippet.json`](docs/keys-snippet.json) into
   `~/.config/herdr-app/keys.json`.
7. **Quick wins every weekday at 8:45 (optional):** fill in and load
   [`docs/local.duo.quickwins.plist`](docs/local.duo.quickwins.plist). The agent
   (`skill/duo-workflow/scripts/quickwins.sh`) runs `claude -p` with only Read, Grep and Glob: it
   can't run commands, edit, push or post. It reads repos under `~/Developer/work` (`QW_ROOT`) and
   writes `~/.herdr/quickwins.json`; an unusable answer keeps the previous picks. **Refresh now**
   on the page runs it by hand.
8. **PR status:** set `PR_HOST` (`"github"` or `"reach"`) and `PR_OWNER` at the top of
   `herdr/mods/today/main.js`. The weekly goal is `WEEKLY_GOAL` there too. Progress always reads GitHub:
   your PRs under `PR_OWNER`, or everywhere until you set it.
9. **Ticket notes:** each ticket's plan, reports and log live in
   `~/Developer/ticket-notes/tickets/<ID>_<short-name>/` (`DUO_NOTES` changes the root). Logs from
   earlier versions stay where they were, in `<ID> log/`.

## Use

```sh
duo ACME-123          # start or resume a ticket
duo ACME-123 verify   # jump to a phase
```

Or open **Tickets** in the sidebar and press **Start** (twice) on a card.

After a restart, `duo resume` lists every unfinished ticket without a space and reopens them
(it asks first; `--yes` skips the question).

## Tests

```sh
cd herdr/mods/today && node --test
cd herdr/mods/agent-header && node --test
for t in skill/duo-workflow/tests/*.test.sh; do bash "$t"; done
```

`sandbox-profile.test.sh` needs Codex and a running Herdr core; it proves the ChatGPT sandbox
blocks the internet and sign-ins. `duo.test.sh` only does dry runs.

## Themes

`espresso` (default in the layout: warm brown, beige for done, orange for what needs you), `warm-dark`,
`ayu-dark` and `neutral`. Change the `theme` field in
`herdr/layouts/today.json`, or pick one in Herdr's theme picker.

## License

MIT
