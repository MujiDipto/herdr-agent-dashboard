// Run: node --test model.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboard, ago } from "./model.js";

const now = new Date("2026-12-08T12:00:00Z");
const iso = (minAgo) => new Date(now.getTime() - minAgo * 60000).toISOString();
const space = (name, active = false) => ({ id: `sp-${name}`, name, named: true, active, tabs: [] });
const agent = (spaceName, app, status, address) => ({ address, space: `sp-${spaceName}`, space_name: spaceName, app, status, pane: `p-${address}`, title: "" });
const term = (address, name, report) => ({ address, name, report, state: "live" });
const claudeJ = (o = {}) => JSON.stringify({ ticket: "X", title: "A title", phase: 4, phase_name: "Build", gate: null, gate_at: null, updated_at: iso(1), ...o });
const checkerJ = (o = {}) => JSON.stringify({ state: "idle", verdicts: [], stop: null, edits_detected: false, watch_state: "watching", watch_at: iso(1), relay_at: iso(0), ping_at: iso(2), updated_at: iso(1), ...o });

function input({ spaces, agents = [], terminals = [], boards = {} }) {
  return { spaces, agents, terminals, boards };
}

test("no tickets: nothing running", () => {
  const d = dashboard(input({ spaces: [space("~", true)] }), now);
  assert.equal(d.headline, "Nothing running.");
  assert.deepEqual(d.attention, []);
  assert.deepEqual(d.cards, []);
  assert.equal(d.other, null);
});

test("one stop and one gate: two tickets need you; stops first", () => {
  const d = dashboard(input({
    spaces: [space("ACME-1"), space("ACME-2")],
    agents: [agent("ACME-1", "claude-code", "idle", "t1"), agent("ACME-2", "claude-code", "idle", "t2")],
    boards: {
      "ACME-1": { claude: claudeJ({ phase: 3, phase_name: "Plan", gate: "approve the plan", gate_at: iso(12) }), checker: checkerJ() },
      "ACME-2": { claude: claudeJ(), checker: checkerJ({ stop: { reason: "edited a file outside the ticket", at: iso(3) } }) },
    },
  }), now);
  assert.equal(d.headline, "Two tickets need you.");
  assert.deepEqual(d.attention.map((a) => [a.ticket, a.kind]), [["ACME-2", "stopped"], ["ACME-1", "needs"]]);
  assert.equal(d.attention[1].ago, "12m");
  assert.deepEqual(d.cards.map((c) => [c.ticket, c.status]), [["ACME-2", "stopped"], ["ACME-1", "needs"]]);
});

test("only a stop: one ticket is stopped", () => {
  const d = dashboard(input({ spaces: [space("ACME-2")], boards: { "ACME-2": { claude: claudeJ(), checker: checkerJ({ stop: { reason: "r", at: iso(1) } }) } } }), now);
  assert.equal(d.headline, "One ticket is stopped.");
});

test("all clear counts working agents", () => {
  const d = dashboard(input({
    spaces: [space("ACME-3")],
    agents: [agent("ACME-3", "claude-code", "working", "t3"), agent("ACME-3", "codex", "working", "t4"), agent("ACME-3", "codex", "idle", "t5")],
    boards: { "ACME-3": { claude: claudeJ({ phase: 5, phase_name: "Verify" }), checker: checkerJ() } },
  }), now);
  assert.equal(d.headline, "Nothing needs you.");
  assert.equal(d.sub, "1 ticket in progress · 2 agents working");
  assert.equal(d.cards[0].status, "working");
});

test("a blocked agent (permission prompt) means needs you", () => {
  const d = dashboard(input({ spaces: [space("ACME-4")], agents: [agent("ACME-4", "claude-code", "blocked", "t6")], boards: { "ACME-4": { claude: claudeJ(), checker: checkerJ() } } }), now);
  assert.equal(d.cards[0].status, "needs");
  assert.equal(d.attention[0].reason, "permission prompt");
});

test("done: phase 8, no gate, Claude idle; sorted last and dimmed", () => {
  const d = dashboard(input({
    spaces: [space("ACME-5"), space("ACME-6")],
    agents: [agent("ACME-5", "claude-code", "idle", "t7"), agent("ACME-6", "claude-code", "working", "t8")],
    boards: { "ACME-5": { claude: claudeJ({ phase: 8, phase_name: "Merge" }), checker: checkerJ() }, "ACME-6": { claude: claudeJ(), checker: checkerJ() } },
  }), now);
  assert.deepEqual(d.cards.map((c) => [c.ticket, c.status]), [["ACME-6", "working"], ["ACME-5", "done"]]);
});

test("six tickets give six cards; a non-ticket space with agents is 'other'; '~' without agents is nothing", () => {
  const names = ["A-1", "A-2", "A-3", "A-4", "A-5", "A-6"];
  const boards = Object.fromEntries(names.map((n) => [n, { claude: claudeJ(), checker: checkerJ() }]));
  const d = dashboard(input({ spaces: [...names.map((n) => space(n)), space("website"), space("~")], agents: [agent("website", "claude-code", "working", "t9")], boards }), now);
  assert.equal(d.cards.length, 6);
  assert.equal(d.other.ticket, "website");
  assert.equal(d.other.claude.text, "Working");
});

test("ticket space without a board still gets a card with a warning", () => {
  const d = dashboard(input({ spaces: [space("ACME-7")], agents: [agent("ACME-7", "claude-code", "working", "t10")], boards: { "ACME-7": { claude: null, checker: null } } }), now);
  assert.deepEqual(d.cards[0].warnings, ["board unreadable"]);
  assert.equal(d.cards[0].status, "working");
});

test("what Claude is doing: stop, gate, report, status", () => {
  const mk = (claude, checker, status, report) => dashboard(input({
    spaces: [space("ACME-8")], agents: [agent("ACME-8", "claude-code", status, "t11")],
    terminals: [term("t11", null, report)], boards: { "ACME-8": { claude, checker } },
  }), now).cards[0].claude.text;
  assert.equal(mk(claudeJ(), checkerJ({ stop: { reason: "r", at: iso(1) } }), "idle", null), "Halted, waiting for your go");
  assert.equal(mk(claudeJ({ gate: "approve the plan", gate_at: iso(1) }), checkerJ(), "idle", null), "Approve the plan?");
  assert.equal(mk(claudeJ(), checkerJ(), "working", { msg: "Running pnpm test catalog", state: "working" }), "Running pnpm test catalog");
  assert.equal(mk(claudeJ(), checkerJ(), "working", null), "Working");
});

test("ChatGPT line: reviewing, latest verdict with report, skipped has no report", () => {
  const mk = (checker) => dashboard(input({ spaces: [space("ACME-9")], boards: { "ACME-9": { claude: claudeJ(), checker } } }), now).cards[0].chatgpt;
  assert.equal(mk(checkerJ({ state: "reviewing" })).text, "Reviewing");
  const v = mk(checkerJ({ verdicts: [{ phase: 3, n: 1, verdict: "PASS", report: "/Users/x/.herdr/boards/ACME-9/reports/3-1.md", at: iso(5) }] }));
  assert.equal(v.text, "Plan review passed");
  assert.equal(v.report, "/Users/x/.herdr/boards/ACME-9/reports/3-1.md");
  const s = mk(checkerJ({ verdicts: [{ phase: 4, n: 1, verdict: "SKIPPED", report: "-", at: iso(5) }] }));
  assert.equal(s.report, null);
});

test("watch health: ok, silent, down", () => {
  const w = (o) => dashboard(input({ spaces: [space("ACME-10")], agents: [agent("ACME-10", "claude-code", "working", "t50")], boards: { "ACME-10": { claude: claudeJ(), checker: checkerJ(o) } } }), now).cards[0].watch;
  assert.equal(w({}), "ok");
  assert.equal(w({ ping_at: iso(11), watch_at: iso(20) }), "silent");
  assert.equal(w({ relay_at: iso(4) }), "down");
});

test("active card follows the shown space", () => {
  const d = dashboard(input({ spaces: [space("ACME-11"), space("ACME-12", true)], boards: { "ACME-11": { claude: claudeJ(), checker: checkerJ() }, "ACME-12": { claude: claudeJ(), checker: checkerJ() } } }), now);
  assert.deepEqual(d.cards.map((c) => [c.ticket, c.active]), [["ACME-11", false], ["ACME-12", true]]);
});

test("ago formatting", () => {
  assert.equal(ago(iso(0), now), "now");
  assert.equal(ago(iso(12), now), "12m");
  assert.equal(ago(iso(130), now), "2h");
  assert.equal(ago(null, now), "");
});

test("review fixes: sort by real time, done tickets don't warn about the relay, hyphenated repos, safe reports, plain other card", () => {
  // attention sort: an older gate comes before a newer permission prompt
  const d = dashboard(input({
    spaces: [space("ACME-20"), space("ACME-21")],
    agents: [agent("ACME-20", "claude-code", "blocked", "t40")],
    boards: { "ACME-20": { claude: claudeJ(), checker: checkerJ() }, "ACME-21": { claude: claudeJ({ gate: "approve", gate_at: iso(30) }), checker: checkerJ() } },
  }), now);
  d.attention[0].ticket === "ACME-21" || assert.fail(`older gate should come first, got ${d.attention.map((a) => a.ticket)}`);
  // done ticket with Claude closed: no relay-down warning
  const done = dashboard(input({ spaces: [space("ACME-22")], boards: { "ACME-22": { claude: claudeJ({ phase: 8 }), checker: checkerJ({ relay_at: iso(30) }) } } }), now).cards[0];
  assert.equal(done.status, "done");
  assert.deepEqual(done.warnings, []);
  // hyphenated repo names
  const sp = { ...space("ACME-23"), folder: "/Users/x/Developer/work/chief-of-staff-acme-23" };
  assert.equal(dashboard(input({ spaces: [sp], boards: { "ACME-23": { claude: claudeJ(), checker: checkerJ() } } }), now).cards[0].repo, "chief-of-staff");
  // reports: only .md files under the ticket's reports folder are clickable
  const rep = (path) => dashboard(input({ spaces: [space("ACME-24")], boards: { "ACME-24": { claude: claudeJ(), checker: checkerJ({ verdicts: [{ phase: 3, n: 1, verdict: "PASS", report: path, at: iso(1) }] }) } } }), now).cards[0].chatgpt.report;
  assert.equal(rep("/Users/x/.herdr/boards/ACME-24/reports/3-1.md"), "/Users/x/.herdr/boards/ACME-24/reports/3-1.md");
  assert.equal(rep("/Applications/Evil.app"), null);
  assert.equal(rep("/Users/x/.herdr/boards/ACME-24/reports/../../../x.md"), null);
  // other card: no phase line
  const o = dashboard(input({ spaces: [space("website")], agents: [agent("website", "claude-code", "working", "t41")] }), now).other;
  assert.equal(o.phase.n, 0);
  assert.equal(o.plain, true);
});

test("skipped checkpoints don't hide the last real review", () => {
  const line = (verdicts) => dashboard(input({ spaces: [space("ACME-30")], boards: { "ACME-30": { claude: claudeJ(), checker: checkerJ({ verdicts }) } } }), now).cards[0].chatgpt.text;
  const v = (phase, verdict) => ({ phase, n: 1, verdict, report: "-", at: iso(1) });
  assert.equal(line([v(3, "SKIPPED"), v(4, "SKIPPED"), v(5, "SKIPPED")]), "Final review pending");
  assert.equal(line([v(3, "PASS"), v(4, "SKIPPED")]), "Plan review passed");
});

test("sub line counts tickets in progress (not done) and agents working", () => {
  const d = dashboard(input({
    spaces: [space("ACME-40"), space("ACME-41"), space("ACME-42")],
    agents: [agent("ACME-40", "claude-code", "working", "t60"), agent("ACME-42", "claude-code", "idle", "t61")],
    boards: { "ACME-40": { claude: claudeJ(), checker: checkerJ() }, "ACME-41": { claude: claudeJ(), checker: checkerJ({ stop: { reason: "r", at: iso(1) } }) }, "ACME-42": { claude: claudeJ({ phase: 8 }), checker: checkerJ() } },
  }), now);
  assert.equal(d.sub, "1 stopped · 1 ticket in progress · 1 agent working");
});

test("gate decisions show on the ChatGPT line (latest of decisions and verdicts wins)", () => {
  const line = (o) => dashboard(input({ spaces: [space("ACME-50")], boards: { "ACME-50": { claude: claudeJ(), checker: checkerJ(o) } } }), now).cards[0].chatgpt;
  const approved = line({ verdicts: [{ phase: 3, n: 1, verdict: "PASS", report: "-", at: iso(10) }],
    gate_decisions: [{ phase: 3, decision: "APPROVE", reason: "frontend only", at: iso(2) }] });
  assert.equal(approved.text, "Approved plan for you");
  assert.equal(approved.tone, "success");
  const esc = line({ gate_decisions: [{ phase: 4, decision: "ESCALATE", reason: "database migration", at: iso(1) }] });
  assert.equal(esc.text, "Escalated to you: database migration");
  assert.equal(esc.tone, "needs");
  const newerVerdict = line({ gate_decisions: [{ phase: 3, decision: "APPROVE", reason: "x", at: iso(9) }],
    verdicts: [{ phase: 4, n: 1, verdict: "PASS", report: "-", at: iso(1) }] });
  assert.equal(newerVerdict.text, "Slice review passed");
});

test("Ship (phase 7) with Claude idle is not done yet: only Merge (phase 8) is", () => {
  const d = dashboard(input({
    spaces: [space("ACME-7")], agents: [agent("ACME-7", "claude-code", "idle", "t7")],
    boards: { "ACME-7": { claude: claudeJ({ phase: 7, phase_name: "Ship" }), checker: checkerJ() } },
  }), now);
  assert.equal(d.cards[0].status, "idle");
});

test("audit: a verdict without a verdict field or a non-string gate doesn't blank the dashboard", () => {
  assert.doesNotThrow(() => dashboard(input({
    spaces: [space("ACME-8")],
    boards: { "ACME-8": { claude: claudeJ({ gate: 7, gate_at: iso(3) }), checker: checkerJ({ verdicts: [{ phase: 3, at: iso(1) }] }) } },
  }), now));
});
