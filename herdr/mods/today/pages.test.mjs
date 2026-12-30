// Run: node --test pages.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { lanes, ticketDetail, homeSummary, sidebarGroups } from "./pages.js";

const now = new Date("2026-12-08T12:00:00Z");
const iso = (minAgo) => new Date(now.getTime() - minAgo * 60000).toISOString().replace(/\.\d{3}Z$/, "Z");
const ev = (minAgo, rest) => `${iso(minAgo)} ${rest}`;

test("lanes: phases become clipped segments in time order", () => {
  const log = [ev(90, "phase 1 Intake"), ev(90, "phase 1 Intake"), ev(60, "phase 3 Plan"), ev(30, "phase 4 Build")].join("\n");
  const l = lanes(log, now, 120);
  assert.deepEqual(l.segments.map((s) => [s.n, s.name]), [[1, "Intake"], [3, "Plan"], [4, "Build"]]);
  assert.equal(l.segments[0].x0, 0.25);
  assert.equal(l.segments[0].x1, 0.5);
  assert.equal(l.segments[2].x1, 1);
});

test("lanes: a phase begun before the window starts at its edge", () => {
  const l = lanes([ev(300, "phase 6 Review"), ev(10, "phase 7 Ship")].join("\n"), now, 120);
  assert.equal(l.segments[0].x0, 0);
  assert.equal(l.segments[0].name, "Review");
});

test("lanes: gates approved by ChatGPT, approved by you, and still open", () => {
  const log = [
    ev(100, "phase 1 Intake"),
    ev(95, "gate-decision 1 APPROVE fits"),
    ev(80, "gate approve the plan"),
    ev(60, "gate --clear"),
    ev(20, "gate choose where sent state lives"),
    ev(19, "gate-decision 3 ESCALATE stored data"),
  ].join("\n");
  const l = lanes(log, now, 120);
  assert.deepEqual(l.markers.map((m) => m.by), ["chatgpt", "you", "pending"]);
  assert.deepEqual(l.waits.map((w) => [w.x0, w.x1]), [[40 / 120, 60 / 120], [100 / 120, 1]]);
});

test("lanes: a gate set before the window and never cleared hatches the whole lane", () => {
  const l = lanes([ev(400, "gate decide finding")].join("\n"), now, 120);
  assert.deepEqual(l.waits.map((w) => [w.x0, w.x1]), [[0, 1]]);
  assert.equal(l.waitingMinutes, 400);
});

test("lanes: activity ticks for each agent; junk lines are skipped", () => {
  const log = ["garbage", "", ev(30, "relay ping"), ev(29, "relay beat"), ev(20, "verdict 6 1 PASS /r.md"), ev(10, "state reviewing"), "2026-99-99 phase x"].join("\n");
  const l = lanes(log, now, 120);
  assert.deepEqual(l.claude, [90 / 120]);
  assert.deepEqual(l.chatgpt, [100 / 120, 110 / 120]);
});

test("lanes: empty or missing log gives empty lanes", () => {
  const l = lanes(null, now, 120);
  assert.deepEqual([l.segments, l.markers, l.waits, l.claude, l.chatgpt], [[], [], [], [], []]);
});

const board = (claude, checker = {}) => ({ claude: JSON.stringify({ phase: 4, phase_name: "Build", gate: null, ...claude }), checker: JSON.stringify({ gate_decisions: [], verdicts: [], ...checker }) });

test("ticketDetail: decision from ask, with ChatGPT's escalation reason", () => {
  const d = ticketDetail(board(
    { phase: 1, gate: "choose where sent state lives", gate_at: iso(3), ask: { question: "Where does sent state live?", options: [{ label: "Use outbox.log", recommended: true }, { label: "New file", recommended: false }], at: iso(3) } },
    { gate_decisions: [{ phase: 1, decision: "ESCALATE", reason: "stored data", at: iso(4) }] },
  ), now);
  assert.equal(d.decision.question, "Where does sent state live?");
  assert.equal(d.decision.options.length, 2);
  assert.equal(d.decision.why, "stored data");
  assert.equal(d.decision.ago, "3m");
});

test("ticketDetail: a gate without ask becomes a question with no options; old escalation ignored", () => {
  const d = ticketDetail(board({ gate: "decide finding, then ship", gate_at: iso(5) }, { gate_decisions: [{ phase: 1, decision: "ESCALATE", reason: "old", at: iso(50) }] }), now);
  assert.equal(d.decision.question, "Decide finding, then ship?");
  assert.deepEqual(d.decision.options, []);
  assert.equal(d.decision.why, null);
});

test("ticketDetail: no gate, no decision; stepper marks who approved", () => {
  const d = ticketDetail(board({ phase: 4 }, { gate_decisions: [{ phase: 1, decision: "APPROVE", reason: "fits", at: iso(30) }, { phase: 3, decision: "APPROVE", reason: "plan ok", at: iso(10) }] }), now);
  assert.equal(d.decision, null);
  assert.deepEqual(d.steps.map((s) => s.state), ["done", "done", "done", "now", "todo", "todo", "todo", "todo"]);
  assert.deepEqual(d.steps.map((s) => s.by), ["chatgpt", null, "chatgpt", null, null, null, null, "you"]);
  assert.deepEqual(d.madeForYou.map((m) => [m.name, m.reason, m.ago]), [["Plan", "plan ok", "10m"], ["Scope", "fits", "30m"]]);
});

test("ticketDetail: criteria and tests pass through; old boards have none", () => {
  const d = ticketDetail(board({ criteria: [{ text: "a", state: "done", note: "test" }], tests: { pass: 3, total: 4 } }), now);
  assert.deepEqual(d.criteria, [{ text: "a", state: "done", note: "test" }]);
  assert.deepEqual(d.tests, { pass: 3, total: 4 });
  const old = ticketDetail(board({}), now);
  assert.deepEqual([old.criteria, old.tests], [[], null]);
  assert.equal(ticketDetail({ claude: "not json", checker: null }, now).steps.length, 8);
});

test("homeSummary: held-up minutes, approvals today, decisions oldest first", () => {
  const details = {
    A: ticketDetail(board({ gate: "x", gate_at: iso(363) }, { gate_decisions: [{ phase: 6, decision: "APPROVE", reason: "r", at: iso(400) }] }), now),
    B: ticketDetail(board({ gate: "y", gate_at: iso(3) }, { gate_decisions: [{ phase: 1, decision: "APPROVE", reason: "r", at: iso(30) }, { phase: 3, decision: "APPROVE", reason: "r", at: iso(20) }] }), now),
    C: ticketDetail(board({}, { gate_decisions: [{ phase: 1, decision: "APPROVE", reason: "r", at: "2026-12-01T10:00:00Z" }] }), now),
  };
  const h = homeSummary(details, now);
  assert.equal(h.heldMinutes, 366);
  assert.equal(h.approvedToday, 3);
  assert.deepEqual(h.decisions.map((d) => d.ticket), ["A", "B"]);
});

test("sidebarGroups: needs you, running, other", () => {
  const view = {
    cards: [
      { ticket: "T3", spaceId: "s3", status: "needs", phase: { name: "Intake" }, claude: { text: "Q?" }, chatgpt: { text: "Escalated" }, watch: "ok", active: false },
      { ticket: "T2", spaceId: "s2", status: "working", phase: { n: 4, name: "Build" }, claude: { text: "Working" }, chatgpt: { text: "Approved plan for you" }, watch: "ok", active: true },
      { ticket: "T9", spaceId: "s9", status: "stopped", phase: { name: "Build" }, claude: { text: "Halted" }, chatgpt: { text: "Stopped Claude" }, watch: null, active: false },
    ],
  };
  const g = sidebarGroups(view, [{ id: "s0", name: "~" }, { id: "s2", name: "T2" }], new Map([["s3", 3], ["s9", 1]]));
  assert.deepEqual(g.map((x) => [x.label, x.tickets.map((t) => t.ticket)]), [["Needs you", ["T9", "T3"]], ["In progress", ["T2"]], ["Other", ["~"]]]);
  assert.deepEqual(g[0].tickets[1].right, "3m");
  assert.deepEqual(g[1].tickets[0].right, "4/8");
});

import { myTickets } from "./pages.js";
test("myTickets: backlog folded apart; running tickets know their space; order kept", () => {
  const list = [
    { id: "ACME-1", stateType: "started", state: "In Progress" },
    { id: "ACME-2", stateType: "backlog", state: "Backlog" },
    { id: "ACME-3", stateType: "unstarted", state: "Todo" },
  ];
  const m = myTickets(list, [{ id: "s1", name: "ACME-1" }, { id: "s0", name: "~" }]);
  assert.deepEqual(m.open.map((x) => [x.id, x.spaceId]), [["ACME-1", "s1"], ["ACME-3", null]]);
  assert.deepEqual(m.backlog.map((x) => x.id), ["ACME-2"]);
  assert.deepEqual(myTickets(null, []), { open: [], backlog: [] });
});

import { phaseLabel } from "./pages.js";
test("phaseLabel: phase number out of 8, with or without the name", () => {
  assert.equal(phaseLabel({ n: 6, name: "Review" }), "Phase 6/8 · Review");
  assert.equal(phaseLabel({ n: 6, name: "Review" }, true), "Phase 6/8");
  assert.equal(phaseLabel({ n: 0, name: "" }), "Starting");
  assert.equal(phaseLabel(undefined), "Starting");
});

test("audit: a gate whose text changes restarts the wait (matches board.sh's gate_at)", () => {
  const log = [ev(53, "gate approve the plan"), ev(23, "gate approve the revised plan")].join("\n");
  const l = lanes(log, now, 120);
  assert.equal(l.waitingMinutes, 23);
});

test("audit: unknown gate time never produces a huge 'held up' total; bad gate value doesn't throw", () => {
  const d = ticketDetail(board({ gate: "x", gate_at: null, updated_at: null }), now);
  assert.equal(homeSummary({ A: d }, now).heldMinutes, 0);
  assert.doesNotThrow(() => ticketDetail(board({ gate: 42, gate_at: iso(5) }), now));
  assert.equal(ticketDetail(board({ gate: 42, gate_at: iso(5) }), now).decision.question, "42?");
});

import { prSummary, weekLine, nextNeedsYou } from "./pages.js";
test("prSummary: merged, closed, conflicts, CI failing, CI running, approvals, ready", () => {
  const ok = [{ state: "completed", conclusion: "success" }];
  assert.deepEqual(prSummary(12, { mergedAt: "2026-12-09T01:00:00Z", checks: ok }), { text: "PR #12 merged", tone: "success" });
  assert.deepEqual(prSummary(12, { state: "closed", checks: ok }), { text: "PR #12 closed", tone: "dim" });
  assert.equal(prSummary(12, { state: "open", conflicts: ["a.ts"], checks: ok }).text, "PR #12 has conflicts");
  assert.deepEqual(prSummary(12, { state: "open", conflicts: [], checks: [{ conclusion: "failure" }, ...ok] }), { text: "PR #12 · CI failing", tone: "needs" });
  assert.equal(prSummary(12, { state: "open", conflicts: [], checks: [{ state: "in_progress", conclusion: null }] }).text, "PR #12 · CI running");
  assert.equal(prSummary(12, { state: "open", conflicts: [], checks: ok, approvalsMissing: 1, approvalsCounted: 1, approvalsRequired: 2 }).text, "PR #12 · CI passing · approvals 1/2");
  assert.deepEqual(prSummary(12, { state: "open", conflicts: [], checks: ok, approvalsMissing: 0 }), { text: "PR #12 · ready to merge", tone: "success" });
  assert.equal(prSummary(12, null), null);
});

test("weekLine: progress toward the weekly goal", () => {
  assert.equal(weekLine({ done: 4, review: 3 }, 10), "4 of 10 done this week · 3 in review");
  assert.equal(weekLine({ done: 0, review: 0 }, 10), "0 of 10 done this week");
  assert.equal(weekLine(null, 10), null);
});

test("nextNeedsYou: the first thing waiting (stops first, then oldest), as a space id", () => {
  const view = { attention: [{ ticket: "B" }, { ticket: "A" }], cards: [{ ticket: "A", spaceId: "sa" }, { ticket: "B", spaceId: "sb" }] };
  assert.equal(nextNeedsYou(view), "sb");
  assert.equal(nextNeedsYou({ attention: [], cards: [] }), null);
});

import { progressModel } from "./pages.js";
test("progressModel: this week, per day, last weeks, best week, pace", () => {
  const monday = "2026-12-06T14:00:00Z"; // Mon 7 Dec 00:00 at UTC+10
  const data = { monday, review: 3, completed: [
    "2026-12-07T02:00:00Z",                           // this Monday
    "2026-12-02T01:00:00Z", "2026-12-03T01:00:00Z", // last week: 2
    "2026-11-26T01:00:00Z", "2026-11-26T03:00:00Z", "2026-11-27T01:00:00Z", // 2 weeks ago: 3
    "2026-11-20T01:00:00Z", "2026-11-20T02:00:00Z",                         // 3 weeks ago: 2
  ] };
  const now = new Date("2026-12-09T00:30:00Z"); // Wed 9 Dec, 10:30 at UTC+10
  const p = progressModel(data, now, 10);
  assert.equal(p.done, 1);
  assert.equal(p.review, 3);
  assert.equal(p.toGo, 9);
  assert.deepEqual(p.perDay, [1, 0, 0, 0, 0]);
  assert.equal(p.todayIndex, 2);
  assert.equal(p.workdaysLeft, 3);
  assert.equal(p.perDayNeeded, 3);
  assert.deepEqual(p.weeks, [2, 3, 2, 1]);
  assert.equal(p.best, 3);
});

test("progressModel: goal reached, and no data", () => {
  const monday = "2026-12-06T14:00:00Z";
  const completed = Array.from({ length: 11 }, () => "2026-12-07T02:00:00Z");
  const p = progressModel({ monday, review: 0, completed }, new Date("2026-12-09T00:30:00Z"), 10);
  assert.equal(p.toGo, 0);
  assert.equal(p.perDayNeeded, 0);
  assert.equal(progressModel(null, new Date(), 10), null);
});

import { fromGitHub } from "./pages.js";
test("fromGitHub: gh pr view JSON maps onto the same PR summary", () => {
  const gh = { state: "OPEN", mergeable: "MERGEABLE", reviewDecision: "REVIEW_REQUIRED", mergedAt: null, url: "u",
    statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "IN_PROGRESS", conclusion: "" }] };
  assert.equal(prSummary(7, fromGitHub(gh)).text, "PR #7 · CI running");
  gh.statusCheckRollup = [{ status: "COMPLETED", conclusion: "FAILURE" }];
  assert.equal(prSummary(7, fromGitHub(gh)).text, "PR #7 · CI failing");
  gh.statusCheckRollup = [{ status: "COMPLETED", conclusion: "SUCCESS" }];
  assert.equal(prSummary(7, fromGitHub(gh)).text, "PR #7 · CI passing · approvals 0/1");
  gh.reviewDecision = "APPROVED";
  assert.equal(prSummary(7, fromGitHub(gh)).text, "PR #7 · ready to merge");
  assert.equal(prSummary(7, fromGitHub({ ...gh, mergeable: "CONFLICTING" })).text, "PR #7 has conflicts");
  assert.equal(prSummary(7, fromGitHub({ ...gh, state: "MERGED", mergedAt: "2026-12-09T00:00:00Z" })).text, "PR #7 merged");
  assert.equal(fromGitHub(null), null);
});

test("ticketDetail: the decision knows your feedback on this gate (not an older one)", () => {
  const c = { phase: 3, gate: "approve the plan", gate_at: iso(10) };
  const d = ticketDetail(board(c, { feedback: [{ gate_at: iso(60), verdict: "needed" }, { gate_at: iso(10), verdict: "not_needed" }] }), now);
  assert.equal(d.decision.feedback, "not_needed");
  assert.equal(ticketDetail(board(c, { feedback: [{ gate_at: iso(60), verdict: "needed" }] }), now).decision.feedback, null);
});

test("sidebarGroups: a wait under a minute reads now", () => {
  const view = { cards: [{ ticket: "T1", spaceId: "s1", status: "needs", phase: { n: 1, name: "Intake" }, claude: { text: "Q?" }, chatgpt: { text: "x" }, watch: null, active: false }] };
  assert.equal(sidebarGroups(view, [], new Map([["s1", 0]]))[0].tickets[0].right, "now");
});

import { timingOf } from "./pages.js";
test("timingOf: minutes per phase, the current one running to now, and time waiting on you", () => {
  const t0 = Date.parse("2026-12-11T04:30:00Z");
  const at = (m) => new Date(t0 + m * 60000).toISOString();
  const c = { size: "S", phase_log: [{ n: 1, name: "Intake", at: at(0) }, { n: 3, name: "Plan", at: at(4) }, { n: 4, name: "Review", at: at(26) }],
    waits: [{ from: at(30), to: at(63) }], gate_at: at(65), gate: "approve" };
  const r = timingOf(c, t0 + 70 * 60000);
  assert.deepEqual(r.phases, [{ name: "Intake", min: 4 }, { name: "Plan", min: 22 }, { name: "Review", min: 44 }]);
  assert.equal(r.waitingMin, 38); // 33 logged + 5 open
  assert.equal(r.size, "S");
  assert.equal(r.line, "S · Intake 4m · Plan 22m · Review 44m · waiting on you 38m");
  assert.equal(timingOf({}, t0), null);
  const d = ticketDetail({ claude: JSON.stringify(c), checker: "{}" }, new Date(t0 + 70 * 60000));
  assert.equal(d.timing.line, r.line);
});

test("progressModel: this week's done tickets, newest first, with the weekday", () => {
  const monday = "2026-12-07T00:00:00+10:00";
  const items = [
    { id: "ACME-1", title: "old one", url: "u1", completedAt: "2026-12-01T03:00:00Z" },
    { id: "ACME-2", title: "monday", url: "u2", completedAt: "2026-12-07T01:00:00Z" },
    { id: "ACME-3", title: "thursday", url: "u3", completedAt: "2026-12-10T05:00:00Z" },
  ];
  const p = progressModel({ monday, completed: items.map((x) => x.completedAt), review: 0, items }, new Date("2026-12-11T00:00:00Z"), 10);
  assert.deepEqual(p.doneThisWeek.map((x) => x.id), ["ACME-3", "ACME-2"]);
  assert.equal(p.doneThisWeek[0].url, "u3");
  assert.match(p.doneThisWeek[0].day, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
  assert.deepEqual(progressModel({ monday, completed: [], review: 0 }, new Date("2026-12-11T00:00:00Z"), 10).doneThisWeek, []);
});

import { visibleWins } from "./pages.js";
test("visibleWins: the top three not dismissed, spares counted, and when it's run out", () => {
  const picks = ["A", "B", "C", "D", "E"].map((id) => ({ id }));
  const r = visibleWins(picks, ["B"]);
  assert.deepEqual(r.shown.map((x) => x.id), ["A", "C", "D"]);
  assert.equal(r.spares, 1);
  assert.equal(r.allDismissed, false);
  const gone = visibleWins(picks, ["A", "B", "C", "D", "E"]);
  assert.deepEqual([gone.shown.length, gone.allDismissed], [0, true]);
  assert.equal(visibleWins([], []).allDismissed, false);
});

import { momentum } from "./pages.js";
test("momentum: ahead of pace, projection, best start, and what keeps it going", () => {
  const monday = "2026-12-14T00:00:00+10:00";
  const m0 = Date.parse(monday);
  const at = (d, h) => new Date(m0 + (d * 24 + h) * 3600000).toISOString();
  // three done on Monday; last weeks started slower
  const completed = [at(0, 15), at(0, 16), at(0, 17), at(-7, 10), at(-7 + 3, 10), at(-14, 11)];
  const p = progressModel({ monday, completed, review: 0 }, new Date(at(0, 18)), 10);
  const m = momentum(p, completed, Date.parse(at(0, 18)));
  assert.equal(m.state, "ahead");
  assert.equal(m.projection, 15);
  assert.equal(m.ahead, 1); // 2 expected by the end of Monday
  assert.equal(m.bestStart, true);
  assert.equal(m.headline, "3 merged on a Monday. On pace for 15.");
  assert.equal(m.sub, "Your best start in 8 weeks. 2 a day from here clears 10 with room to spare.");
  // on pace / behind / goal hit
  const one = progressModel({ monday, completed: [at(0, 9)], review: 0 }, new Date(at(1, 12)), 10);
  assert.equal(momentum(one, [at(0, 9)], Date.parse(at(1, 12))).state, "behind");
  const ten = Array.from({ length: 10 }, (_, i) => at(0, i));
  const done = progressModel({ monday, completed: ten, review: 0 }, new Date(at(2, 12)), 10);
  assert.equal(momentum(done, ten, Date.parse(at(2, 12))).state, "goal");
});

import { paceChart } from "./pages.js";
test("paceChart: steps for each completion, the pace line, the projection, and ten slots", () => {
  const monday = "2026-12-14T00:00:00+10:00";
  const m0 = Date.parse(monday);
  const at = (d, h) => new Date(m0 + (d * 24 + h) * 3600000).toISOString();
  const items = [{ id: "A", ticket: "ACME-1", completedAt: at(0, 15) }, { id: "B", completedAt: at(0, 16) }, { id: "C", completedAt: at(0, 17) }];
  const reviewItems = ["core #1", "core #2", "app #3", "app #4"].map((id) => ({ id, ticket: "ACME-9", url: `u-${id}` }));
  const data = { monday, completed: items.map((x) => x.completedAt), review: 4, items, reviewItems };
  const now = Date.parse(at(0, 18));
  const p = progressModel(data, new Date(now), 10);
  const c = paceChart(p, data, now);
  assert.deepEqual(c.steps.map((s) => s.y), [1, 2, 3]);
  assert.ok(c.steps[0].x > 0 && c.steps[0].x < 0.2); // Monday afternoon, of a 5-day week
  assert.ok(Math.abs(c.now.x - 0.15) < 0.01); // 18:00 Monday = 0.75 of day 1 → 0.15
  assert.equal(c.now.y, 3);
  assert.equal(c.projectionEnd, 15);
  assert.equal(c.yMax, 16); // room above the higher of goal and projection
  assert.deepEqual(c.slots.map((s) => s.kind), ["done", "done", "done", "review", "review", "review", "review", "empty", "empty", "empty"]);
  assert.equal(c.slots[0].id, "A");
  assert.equal(c.slots[0].ticket, "ACME-1");
  assert.deepEqual(c.slots.slice(3, 7).map((s) => s.id), ["core #1", "core #2", "app #3", "app #4"]);
  assert.equal(c.slots[3].ticket, "ACME-9");
  // mid-morning on Wednesday: the chart's projection is the headline's
  const wed = Date.parse(at(2, 11));
  const week = { monday, completed: Array.from({ length: 7 }, (_, i) => at(i % 3, 9)), review: 0, items: [] };
  const pw = progressModel(week, new Date(wed), 10);
  assert.equal(paceChart(pw, week, wed).projectionEnd, momentum(pw, week.completed, wed).projection);
  // more done than the goal: extra slots appear
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `T${i}`, completedAt: at(1, i) }));
  const d2 = { monday, completed: many.map((x) => x.completedAt), review: 0, items: many };
  const c2 = paceChart(progressModel(d2, new Date(Date.parse(at(2, 12))), 10), d2, Date.parse(at(2, 12)));
  assert.equal(c2.slots.length, 12);
});

import { progressFromGitHub } from "./pages.js";
test("progressFromGitHub: counts merged PRs (several per ticket); open PRs that aren't drafts are in review", () => {
  const now = new Date(2026, 11, 14, 18).getTime(); // a Monday, local time
  const at = (m, d, h) => new Date(2026, m, d, h).toISOString();
  const pr = (name, number, title, rest) => ({ repository: { name, nameWithOwner: `acme/${name}` }, number, title, url: `u${number}`, ...rest });
  const d = progressFromGitHub([
    pr("api", 1, "ACME-7: server", { closedAt: at(11, 14, 9) }), pr("web", 2, "ACME-7: client", { closedAt: at(11, 14, 10) }),
    pr("api", 3, "tidy up", { closedAt: at(11, 2, 10) }), pr("api", 4, "ancient", { closedAt: at(8, 1, 10) }),
  ], [pr("web", 5, "ACME-8 fix", { createdAt: at(11, 13, 9), isDraft: false }), pr("web", 6, "wip", { createdAt: at(11, 13, 9), isDraft: true })], now);
  assert.equal(Date.parse(d.monday), new Date(2026, 11, 14).getTime());
  assert.deepEqual(d.items.map((x) => [x.id, x.ticket]), [["web #2", "ACME-7"], ["api #1", "ACME-7"], ["api #3", null]]);
  assert.deepEqual(d.reviewItems, [{ id: "web #5", ticket: "ACME-8", title: "ACME-8 fix", url: "u5" }]);
  assert.equal(progressModel(d, new Date(now), 10).done, 2);
  assert.equal(d.review, 1);
});
