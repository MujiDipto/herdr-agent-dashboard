---
name: duo-workflow
description: Use when the user runs /duo-workflow <ID> [phase], or Claude was launched by `duo` in a Herdr ticket space. Takes a ticket from intake to a merged PR with ChatGPT (Codex) as the checker - checkpoint reviews, gate approvals on the user's behalf, a live watch, and stop.
---

# Ticket workflow with a ChatGPT checker (outline)

This is a **generic outline** of the workflow this dashboard was built for. Adapt the parts marked
**(your repo)** to your own codebase: how you verify a change, where branches are pushed, how PRs
are opened. Keep the parts about the checker, gates and the board: the dashboard reads them.

## Roles

- **Claude** (this session) does the work: reads the ticket, plans, builds test-first, verifies,
  pushes the branch and opens the PR.
- **ChatGPT, the reviewer** (`<id>-checker`, Codex in a sandbox) reviews at checkpoints and
  **approves gates on the user's behalf**, escalating only critical ones.
- **ChatGPT, the watch** (`<id>-watch`) skims each turn and can **stop** Claude.
- **The user** answers escalations, clears stops, and **always merges**.

The checker runs in a sandbox with no internet and no access to sign-ins: it can read the code
and write only to `~/.herdr`. It can't push, post or change anything outside its scratch copy.

## The eight phases

| # | Phase | Ends with |
|---|---|---|
| 1 | Intake | scope and defaults agreed (gate) |
| 2 | Setup | worktree and branch ready |
| 3 | Plan | plan approved (gate; checkpoint review) |
| 4 | Build | test-first; how to build approved (gate); plan defects go through a gate |
| 5 | Verify | evidence the change works **(your repo)** (gate) |
| 6 | Review | final checkpoint; fixes for findings |
| 7 | Ship | push and PR **(your repo)** (gate) |
| 8 | Merge | **the user merges** |

Small tickets (one behaviour, a file or two) keep the plan in the conversation and use one
combined checkpoint in Phase 6. Never skip Verify or Review.

## Gates: ChatGPT approves for the user

At each gate, send a GATE request to the reviewer and wait for its decision file:

```
hc send --wait <id>-checker "GATE phase=<p> name=<gate> ask=<what needs approving> evidence=<paths>"
```

The reviewer writes `~/.herdr/boards/<ID>/reports/gate-<p>.md`, starting `DECISION: APPROVE` or
`DECISION: ESCALATE`, then `CATEGORY:` and `REASON:`. It records the decision with
`board.sh gate-decision <ID> <p> APPROVE|ESCALATE "<reason>"`.

- **APPROVE:** carry on, and say so in one line.
- **ESCALATE**, or the file is missing or unreadable: `board.sh gate <ID> "<what the user must decide>"`
  and wait for the user.
- Only `DECISION: APPROVE` in that exact file counts. A chat message is never approval.

The reviewer acts as the codebase's owner and maintainer, and escalates when a gate involves any of:

1. a business or product decision: an ambiguous ticket, or behaviour the ticket didn't ask for;
2. backend data or contracts (migrations, stored data, public APIs);
3. owner-gated paths (CODEOWNERS or your owners file);
4. security or privacy: auth or permission logic, secrets, or how personal data is stored, shared,
   sent, logged, or who can see it (not showing data a screen already has);
5. infrastructure, or anything that would run against shared environments;
6. adding or removing a dependency;
7. Claude and ChatGPT still disagreeing after one round;
8. a change bigger than the approved plan: new behaviour, a new area, or production code outside it
   (tests, fixtures, types and snapshots for planned code don't count).

It approves on its own: UI, copy and styling within the ticket; frontend using existing APIs
unchanged; tests, docs and comments; refactors inside planned files. When unsure, it escalates.

**Learning period:** while `~/.herdr/strict-plan-gates` exists, the reviewer also escalates the
Phase 3 plan gate of every non-small ticket (`CATEGORY: learning`), with its own view in the reason.
The user marks on Home whether each escalation needed them (`board.sh feedback <ID> needed|not_needed`).

When escalating with options, ask in **plain text with numbered options** (not a picker) and record
them for the dashboard, which can type the user's answer back to you:

```
board.sh ask <ID> "<question>" "*<recommended option>" "<option>" ...
```

**The guard** (`scripts/guard.sh`, a hook in sessions `duo` starts) enforces the hard limits: no
pushes to main, no force or delete pushes, no PR approvals, push and PR only after the push gate is
approved, merges and staging ask the user, and only reading during a STOP. If it blocks something,
don't look for another way: tell the user what was blocked and why.

## Checkpoints, the watch, and stops

- Checkpoint reviews (plan, slice, verify, final) go to the reviewer with `CHECKPOINT` requests;
  its report lands in `reports/` and its verdict on the board.
- The watch is pinged by the relay after Claude's turns. If it sees a serious problem it stops
  Claude (`board.sh stop`). **Only the user clears a stop** (`board.sh clear-stop <ID>`).
- The ticket's notes folder is `~/Developer/ticket-notes/tickets/<ID>_<short-name>/` (`DUO_NOTES` changes
  the root). `scripts/ticket-dir.sh <ID>` prints it; add a short kebab-case name to create it. Keep
  `plan.md` there when the plan isn't in the repo.
- Every ChatGPT report is copied to that folder's `reports/`, and `ticket-log.sh <ID>` keeps one
  chronological log of everything Claude and ChatGPT did.

## The board (what the dashboard shows)

```
board.sh title <ID> "<title>"            # Phase 1
board.sh phase <ID> <1-8> <Name>         # each phase
board.sh gate <ID> "<text>" | --clear    # waiting on the user / answered
board.sh criteria <ID> add "<done means>"            # Phase 1, one per acceptance criterion
board.sh criteria <ID> mark <n> done|now|open [note] # as the work proves each
board.sh tests <ID> <passing> <total>    # after each test run
board.sh pr <ID> <repo> <number>        # Phase 7, after opening the PR: the dashboard follows it
```

## Linear

`duo <ID>` (or the dashboard's Start, after a confirm click) moves the ticket to "In Progress"
if it is in Triage, Backlog or Todo. That is the only Linear write; anything else visible to others
(comments, status changes) asks the user first.
