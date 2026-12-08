// Pure logic for the Today dashboard: Herdr's spaces/agents/terminals plus duo board files in,
// a view model out (headline, attention row, ticket cards). No herdr imports: node tests it.

export const PHASES = ["Intake", "Setup", "Plan", "Build", "Verify", "Review", "Ship", "Merge"];
const TICKET = /^[A-Z]+-[0-9]+$/;
const ORDER = { stopped: 0, needs: 1, working: 2, idle: 3, done: 4 };
const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const GATE_NAMES = { 1: "scope", 2: "setup", 3: "plan", 4: "build step", 5: "verification", 6: "review fixes", 7: "push and PR" };
const REVIEW_NAMES = { 3: "Plan review", 4: "Slice review", 5: "Verify check", 6: "Final review" };
const VERDICT_WORDS = { PASS: "passed", CONCERNS: "raised concerns", STOP: "stopped Claude", SKIPPED: "skipped" };
const SILENT_AFTER_MIN = 10;
const RELAY_DOWN_AFTER_MIN = 3;

function parse(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function minutesSince(isoOrMs, now) {
  const t = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  return Math.floor((now.getTime() - t) / 60000);
}

/** "now", "12m", "2h", "3d", or "" when unknown. */
export function ago(isoOrMs, now) {
  if (isoOrMs === null || isoOrMs === undefined) return "";
  const m = minutesSince(isoOrMs, now);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

function capitalise(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function asQuestion(gate) {
  const t = capitalise(String(gate).trim()).replace(/[.?!]+$/, "");
  return `${t}?`;
}

function reportText(terminal) {
  const r = terminal?.report;
  if (!r) return null;
  if (typeof r === "string") return r;
  return r.msg ?? null;
}

function watchHealth(c, now) {
  if (!c || !c.relay_at) return null;
  if (minutesSince(c.relay_at, now) > RELAY_DOWN_AFTER_MIN - 1) return "down";
  const unanswered = c.ping_at && (!c.watch_at || Date.parse(c.watch_at) < Date.parse(c.ping_at));
  if (unanswered && minutesSince(c.ping_at, now) >= SILENT_AFTER_MIN) return "silent";
  return "ok";
}

// Only a checker report for this ticket may be opened: an .md file directly in its reports/ folder.
function safeReport(path, ticket) {
  if (typeof path !== "string") return false;
  if (path.includes("/../") || path.includes("/./")) return false;
  return new RegExp(`/\\.herdr/boards/${ticket}/reports/[^/]+\\.md$`).test(path);
}

function chatgptLine(c, ticket) {
  if (!c) return { text: "Not started", tone: "dim", report: null };
  if (c.stop) return { text: "Stopped Claude", tone: "stopped", report: null };
  if (c.state === "reviewing") return { text: "Reviewing", tone: "working", report: null };
  const all = c.verdicts ?? [];
  const v = all.filter((x) => x.verdict !== "SKIPPED").at(-1);
  // A gate decision made on the user's behalf shows when it is newer than the latest review.
  const g = (c.gate_decisions ?? []).at(-1);
  if (g && (!v || timeOf(g.at) >= timeOf(v.at))) {
    const name = GATE_NAMES[g.phase] ?? `phase ${g.phase}`;
    // The decision file, relative to the home folder (main.js adds home()).
    const gatePath = `/.herdr/boards/${ticket}/reports/gate-${g.phase}.md`;
    if (g.decision === "APPROVE") return { text: `Approved ${name} for you`, tone: "success", report: null, gatePath };
    return { text: `Escalated to you: ${g.reason}`, tone: "needs", report: null, gatePath };
  }
  if (!v && all.length > 0) return { text: "Final review pending", tone: "muted", report: null };
  if (!v) return { text: "Ready", tone: "muted", report: null };
  const name = REVIEW_NAMES[v.phase] ?? `Phase ${v.phase} review`;
  const tones = { PASS: "success", CONCERNS: "needs", STOP: "stopped", SKIPPED: "dim" };
  let report = null;
  if (safeReport(v.report, ticket)) report = v.report;
  return { text: `${name} ${VERDICT_WORDS[v.verdict] ?? String(v.verdict ?? "reported").toLowerCase()}`, tone: tones[v.verdict] ?? "muted", report };
}

function claudeLine(claudeAgent, terminal, board, stop) {
  if (stop) return { text: "Halted, waiting for your go", tone: "stopped" };
  if (board?.gate) return { text: asQuestion(board.gate), tone: "needs" };
  if (!claudeAgent) return { text: "Not running", tone: "dim" };
  if (claudeAgent.status === "blocked") return { text: "Waiting on a permission prompt", tone: "needs" };
  const said = reportText(terminal);
  if (said && claudeAgent.status === "working") return { text: said, tone: "working" };
  return { text: capitalise(claudeAgent.status), tone: claudeAgent.status === "working" ? "working" : "muted" };
}

function repoOf(space) {
  const folder = String(space.folder ?? "");
  const m = /\/([a-z0-9_.-]+)-[a-z]+-[0-9]+\/?$/.exec(folder);
  if (m) return m[1];
  return "";
}

function ticketCard(space, agents, terminals, boardTexts, now) {
  const board = parse(boardTexts?.claude);
  const checker = parse(boardTexts?.checker);
  const warnings = [];
  if (!board || !checker) warnings.push("board unreadable");
  const mine = agents.filter((a) => a.space === space.id);
  const claudeAgent = mine.find((a) => a.app === "claude-code") ?? null;
  const claudeTerm = claudeAgent ? terminals.find((t) => t.address === claudeAgent.address) : null;
  const stop = checker?.stop ?? null;
  const blocked = mine.find((a) => a.status === "blocked") ?? null;
  const phaseN = board?.phase ?? 0;
  const done = phaseN >= 8 && !board?.gate && !stop && (!claudeAgent || ["idle", "done"].includes(claudeAgent.status));

  let status = "idle";
  if (stop) status = "stopped";
  else if (board?.gate || blocked) status = "needs";
  else if (done) status = "done";
  else if (mine.some((a) => a.status === "working")) status = "working";

  // A finished ticket (or one whose Claude has exited) has no relay any more: not a problem.
  let watch = watchHealth(checker, now);
  if (status === "done" || !claudeAgent) watch = null;
  if (watch === "silent") warnings.push("watch not answering");
  if (watch === "down") warnings.push("watch relay down");
  if (checker?.edits_detected) warnings.push("checker changed files");

  const phaseName = PHASES[phaseN - 1] ?? "";
  let phaseLine = phaseName;
  if (board?.gate) phaseLine = `${phaseName} · ${board.gate}`;

  let attention = null;
  if (stop) attention = { ticket: space.name, kind: "stopped", reason: stop.reason, ago: ago(stop.at, now), at: stop.at };
  else if (board?.gate) attention = { ticket: space.name, kind: "needs", reason: board.gate, ago: ago(board.gate_at, now), at: board.gate_at };
  else if (blocked) attention = { ticket: space.name, kind: "needs", reason: "permission prompt", ago: ago(blocked.since, now), at: blocked.since };

  return {
    card: {
      ticket: space.name,
      spaceId: space.id,
      repo: repoOf(space),
      title: board?.title && board.title !== space.name ? board.title : "",
      status,
      phase: { n: phaseN, name: phaseName },
      phaseLine,
      claude: claudeLine(claudeAgent, claudeTerm, board, stop),
      chatgpt: chatgptLine(checker, space.name),
      watch,
      warnings,
      active: Boolean(space.active),
    },
    attention,
  };
}

function otherCard(space, agents, terminals) {
  const mine = agents.filter((a) => a.space === space.id);
  const claudeAgent = mine.find((a) => a.app === "claude-code") ?? null;
  const codex = mine.find((a) => a.app === "codex") ?? null;
  const claudeTerm = claudeAgent ? terminals.find((t) => t.address === claudeAgent.address) : null;
  let chatgpt = { text: "Not running", tone: "dim", report: null };
  if (codex) chatgpt = { text: capitalise(codex.status), tone: codex.status === "working" ? "working" : "muted", report: null };
  return {
    ticket: space.name, spaceId: space.id, repo: "", title: "", status: mine.some((a) => a.status === "working") ? "working" : "idle",
    phase: { n: 0, name: "" }, phaseLine: "", claude: claudeLine(claudeAgent, claudeTerm, null, null), chatgpt,
    watch: null, warnings: [], active: Boolean(space.active), plain: true,
  };
}

function headlineFor(stopped, needs, working, anything) {
  const total = stopped + needs;
  if (total === 0) {
    if (!anything) return "Nothing running.";
    return "Nothing needs you.";
  }
  if (needs === 0 && stopped === 1) return "One ticket is stopped.";
  const word = NUMBER_WORDS[total] ?? String(total);
  if (total === 1) return `${word} ticket needs you.`;
  return `${word} tickets need you.`;
}

// ISO strings (board files) and epoch ms (Herdr) on one scale; unknown sorts last.
function timeOf(at) {
  if (typeof at === "number") return at;
  const t = Date.parse(at ?? "");
  if (Number.isNaN(t)) return Number.MAX_SAFE_INTEGER;
  return t;
}

/** dashboard({spaces, agents, terminals, boards}, now) -> { headline, sub, attention, cards, other } */
export function dashboard({ spaces, agents, terminals, boards }, now) {
  const cards = [];
  const attention = [];
  let other = null;
  for (const space of spaces) {
    if (TICKET.test(space.name) && Object.hasOwn(boards, space.name)) {
      const { card, attention: item } = ticketCard(space, agents, terminals, boards[space.name], now);
      cards.push(card);
      if (item) attention.push(item);
    } else if (!other && agents.some((a) => a.space === space.id)) {
      other = otherCard(space, agents, terminals);
    }
  }
  cards.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  attention.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "stopped" ? -1 : 1;
    return timeOf(a.at) - timeOf(b.at); // oldest first

  });
  const stopped = cards.filter((c) => c.status === "stopped").length;
  const needs = cards.filter((c) => c.status === "needs").length;
  const working = agents.filter((a) => a.status === "working").length;
  const inProgress = cards.filter((c) => c.status === "working" || c.status === "idle").length;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts = [];
  if (stopped) parts.push(`${stopped} stopped`);
  if (needs) parts.push(`${needs} waiting on you`);
  if (inProgress) parts.push(`${plural(inProgress, "ticket")} in progress`);
  parts.push(`${plural(working, "agent")} working`);
  return {
    headline: headlineFor(stopped, needs, working, cards.length > 0 || agents.length > 0),
    sub: parts.join(" · "),
    attention,
    cards,
    other,
  };
}
