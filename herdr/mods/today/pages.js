// Pure logic for the Home and ticket pages: timeline lanes from a board's events.log, a ticket's
// detail (decision card, phase stepper, done-means, decisions made for you), the Home summary,
// and the sidebar's groups. No herdr imports: node tests it.

import { PHASES, ago } from "./model.js";

const STEP_GATE_NAMES = { 1: "Scope", 2: "Setup", 3: "Plan", 4: "Build mode", 5: "Verification", 6: "Review fixes", 7: "Push and PR" };
const CHATGPT_EVENTS = new Set(["verdict", "gate-decision"]);

function parse(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// "<ISO> <kind> <rest>" -> { t, kind, rest }, or null for anything else.
function parseLine(line) {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) (\S+) ?(.*)$/.exec(line);
  if (!m) return null;
  const t = Date.parse(m[1]);
  if (Number.isNaN(t)) return null;
  return { t, kind: m[2], rest: m[3] };
}

function isChatgptActivity(e) {
  if (CHATGPT_EVENTS.has(e.kind)) return true;
  if (e.kind === "state" && e.rest === "reviewing") return true;
  return false;
}

/** lanes(eventsText, now, windowMin) -> positions as 0..1 fractions of the window. */
export function lanes(eventsText, now, windowMin) {
  const end = now.getTime();
  const start = end - windowMin * 60000;
  const x = (t) => Math.min(1, Math.max(0, (t - start) / (end - start)));
  const events = String(eventsText ?? "").split("\n").map(parseLine).filter(Boolean).sort((a, b) => a.t - b.t);

  const phases = [];
  const waits = [];
  const markers = [];
  const claude = [];
  const chatgpt = [];
  let open = null; // the gate being waited on: { t, approvedByChatgpt }
  let waitingMinutes = 0;

  for (const e of events) {
    if (e.kind === "phase") {
      const m = /^([1-8]) (.+)$/.exec(e.rest);
      if (m && phases.at(-1)?.n !== Number(m[1])) phases.push({ n: Number(m[1]), name: m[2], t: e.t });
    } else if (e.kind === "gate") {
      if (e.rest === "--clear") {
        if (open) {
          waits.push({ t0: open.t, t1: e.t });
          if (!open.approvedByChatgpt) markers.push({ t: e.t, by: "you" });
        }
        open = null;
      } else if (!open || open.text !== e.rest) {
        // A new gate, or the same gate reworded (board.sh restarts gate_at then too).
        if (open) waits.push({ t0: open.t, t1: e.t });
        open = { t: e.t, text: e.rest, approvedByChatgpt: false };
      }
    } else if (e.kind === "gate-decision") {
      const m = /^([1-8]) (APPROVE|ESCALATE)/.exec(e.rest);
      if (m && m[2] === "APPROVE") {
        markers.push({ t: e.t, by: "chatgpt", phase: Number(m[1]) });
        if (open) open.approvedByChatgpt = true;
      }
    } else if (e.kind === "relay" && e.rest === "ping") {
      claude.push(e.t);
    }
    if (isChatgptActivity(e)) chatgpt.push(e.t);
  }
  if (open) {
    waits.push({ t0: open.t, t1: end });
    markers.push({ t: open.t, by: "pending" });
    waitingMinutes = Math.floor((end - open.t) / 60000);
  }

  const segments = phases.map((p, i) => ({ n: p.n, name: p.name, t0: p.t, t1: phases[i + 1]?.t ?? end }))
    .filter((s) => s.t1 > start)
    .map((s) => ({ n: s.n, name: s.name, x0: x(s.t0), x1: x(s.t1) }));
  const inWindow = (t) => t >= start && t <= end;
  return {
    segments,
    waits: waits.filter((w) => w.t1 > start).map((w) => ({ x0: x(w.t0), x1: x(w.t1) })),
    markers: markers.filter((m) => inWindow(m.t) || m.by === "pending")
      .sort((a, b) => a.t - b.t).map((m) => ({ x: x(m.t), by: m.by, phase: m.phase ?? null })),
    claude: claude.filter(inWindow).map(x),
    chatgpt: chatgpt.filter(inWindow).map(x),
    waitingMinutes,
  };
}

function asQuestion(text) {
  const t = String(text).trim().replace(/[.?!]+$/, "");
  return `${t.charAt(0).toUpperCase()}${t.slice(1)}?`;
}

function timeOf(at) {
  const t = Date.parse(at ?? "");
  if (Number.isNaN(t)) return 0;
  return t;
}

// The decision card: the gate Claude is waiting on, its question and options, and ChatGPT's
// escalation reason when it escalated this gate (a decision made after the gate was set).
function decisionOf(c, k, now) {
  if (!c?.gate) return null;
  const since = c.gate_at ?? null;
  const esc = (k?.gate_decisions ?? []).filter((g) => g.decision === "ESCALATE" && timeOf(g.at) >= timeOf(since) - 5 * 60000).at(-1);
  const ask = c.ask && timeOf(c.ask.at) >= timeOf(since) - 60000 ? c.ask : null;
  // Your verdict on this gate, if you've given one (matched by when the gate opened).
  const fb = (k?.feedback ?? []).filter((f) => f.gate_at === since).at(-1);
  return {
    question: ask?.question ?? asQuestion(c.gate),
    options: ask?.options ?? [],
    why: esc?.reason ?? null,
    at: since,
    ago: ago(since, now),
    feedback: fb?.verdict ?? null,
  };
}

function stepsOf(c, k) {
  const phase = c?.phase ?? 0;
  const approved = new Set((k?.gate_decisions ?? []).filter((g) => g.decision === "APPROVE").map((g) => g.phase));
  return PHASES.map((name, i) => {
    const n = i + 1;
    let state = "todo";
    if (n < phase) state = "done";
    if (n === phase) state = "now";
    let by = null;
    if (approved.has(n)) by = "chatgpt";
    if (n === 8) by = "you"; // merging is always the user's
    return { n, name, state, by };
  });
}

/** ticketDetail({claude, checker} texts, now) -> { decision, steps, criteria, tests, madeForYou } */
/** timingOf(board, now): where the time went. Phases from phase_log (the current one runs to now),
 *  and time spent waiting on the person (logged waits plus an open gate). Null with no log. */
export function timingOf(c, now) {
  const log = Array.isArray(c?.phase_log) ? c.phase_log : [];
  if (log.length === 0) return null;
  const end0 = now instanceof Date ? now.getTime() : now; // ticketDetail passes a Date
  const mins = (a, b) => Math.max(0, Math.round((b - a) / 60000));
  const phases = log.map((p, i) => {
    let end = end0;
    if (i + 1 < log.length) end = timeOf(log[i + 1].at);
    return { name: p.name, min: mins(timeOf(p.at), end) };
  });
  let waitingMin = 0;
  for (const w of c.waits ?? []) waitingMin += mins(timeOf(w.from), timeOf(w.to));
  if (c.gate && c.gate_at) waitingMin += mins(timeOf(c.gate_at), end0);
  const bits = phases.map((p) => `${p.name} ${p.min}m`);
  if (waitingMin > 0) bits.push(`waiting on you ${waitingMin}m`);
  if (c.size) bits.unshift(c.size);
  return { size: c.size ?? null, phases, waitingMin, line: bits.join(" · ") };
}

export function ticketDetail(texts, now) {
  const c = parse(texts?.claude);
  const k = parse(texts?.checker);
  const madeForYou = (k?.gate_decisions ?? []).filter((g) => g.decision === "APPROVE")
    .map((g) => ({ name: STEP_GATE_NAMES[g.phase] ?? `Phase ${g.phase}`, reason: g.reason, ago: ago(g.at, now), at: g.at }))
    .sort((a, b) => timeOf(b.at) - timeOf(a.at));
  return {
    decision: decisionOf(c, k, now),
    steps: stepsOf(c, k),
    criteria: Array.isArray(c?.criteria) ? c.criteria : [],
    tests: c?.tests ? { pass: c.tests.pass, total: c.tests.total } : null,
    madeForYou,
    timing: timingOf(c, now),
  };
}

function sameLocalDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** homeSummary({ticket: detail}, now) -> { heldMinutes, approvedToday, decisions (oldest first) } */
export function homeSummary(details, now) {
  let heldMinutes = 0;
  let approvedToday = 0;
  const decisions = [];
  for (const [ticket, d] of Object.entries(details)) {
    if (d.decision) {
      decisions.push({ ticket, ...d.decision });
      // An unknown start time (old or hand-edited board) adds nothing rather than decades.
      if (timeOf(d.decision.at) > 0) heldMinutes += Math.max(0, Math.floor((now.getTime() - timeOf(d.decision.at)) / 60000));
    }
    approvedToday += d.madeForYou.filter((m) => sameLocalDay(new Date(timeOf(m.at)), now)).length;
  }
  decisions.sort((a, b) => timeOf(a.at) - timeOf(b.at));
  return { heldMinutes, approvedToday, decisions };
}

function minutesLabel(m) {
  if (m === undefined || m === null) return "";
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

/** sidebarGroups(dashboardView, spaces, waitMinutesBySpaceId) -> [{ label, tickets }] */
export function sidebarGroups(view, spaces, waits) {
  const needs = view.cards.filter((c) => c.status === "stopped" || c.status === "needs")
    .sort((a, b) => (a.status === "stopped" ? 0 : 1) - (b.status === "stopped" ? 0 : 1));
  const running = view.cards.filter((c) => !needs.includes(c));
  const ticketSpaces = new Set(view.cards.map((c) => c.spaceId));
  const groups = [];
  const entry = (c, right) => ({ ticket: c.ticket, spaceId: c.spaceId, status: c.status, active: c.active, right, claude: c.claude, chatgpt: c.chatgpt, watch: c.watch });
  if (needs.length) groups.push({ label: "Needs you", tickets: needs.map((c) => entry(c, minutesLabel(waits.get(c.spaceId)))) });
  if (running.length) groups.push({ label: "In progress", tickets: running.map((c) => entry(c, phaseLabel(c.phase, true).replace("Phase ", ""))) });
  const other = spaces.filter((s) => !ticketSpaces.has(s.id) && !/^[A-Z]+-[0-9]+$/.test(s.name));
  if (other.length) groups.push({ label: "Other", tickets: other.map((s) => ({ ticket: s.name, spaceId: s.id, status: "other", active: Boolean(s.active), right: "" })) });
  return groups;
}

/** The space Home shows below the dashboard: the first space that isn't a ticket (the plain terminal). */
export function homeSpaceOf(spaces) {
  return spaces.find((s) => !/^[A-Z]+-[0-9]+$/.test(s.name)) ?? null;
}

/** myTickets(linearList, spaces) -> { open, backlog }: Linear tickets split for Home, each marked with
 *  the Herdr space already working it (by name), so the row offers Open instead of Start. */
export function myTickets(list, spaces) {
  const byName = new Map(spaces.map((s) => [s.name, s.id]));
  const rows = (list ?? []).map((x) => ({ ...x, spaceId: byName.get(x.id) ?? null }));
  return {
    open: rows.filter((x) => x.stateType !== "backlog"),
    backlog: rows.filter((x) => x.stateType === "backlog"),
  };
}

/** "Phase 6/8 · Review" (short: "Phase 6/8"); "Starting" before Phase 1 is recorded. */
export function phaseLabel(phase, short = false) {
  const n = phase?.n ?? 0;
  if (n < 1) return "Starting";
  if (short || !phase.name) return `Phase ${n}/8`;
  return `Phase ${n}/8 · ${phase.name}`;
}

const FAILED = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure"]);

/** prSummary(number, reachChecksJson) -> { text, tone } | null: one line on where the PR stands. */
export function prSummary(n, pr) {
  if (!pr) return null;
  if (pr.mergedAt) return { text: `PR #${n} merged`, tone: "success" };
  if (pr.state === "closed") return { text: `PR #${n} closed`, tone: "dim" };
  if ((pr.conflicts ?? []).length > 0) return { text: `PR #${n} has conflicts`, tone: "needs" };
  const checks = pr.checks ?? [];
  if (checks.some((c) => FAILED.has(c.conclusion))) return { text: `PR #${n} · CI failing`, tone: "needs" };
  if (checks.some((c) => !c.conclusion)) return { text: `PR #${n} · CI running`, tone: "muted" };
  if ((pr.approvalsMissing ?? 0) > 0) {
    return { text: `PR #${n} · CI passing · approvals ${pr.approvalsCounted ?? 0}/${pr.approvalsRequired ?? "?"}`, tone: "muted" };
  }
  return { text: `PR #${n} · ready to merge`, tone: "success" };
}

/** "4 of 10 done this week · 3 in review" */
export function weekLine(week, goal) {
  if (!week) return null;
  let line = `${week.done} of ${goal} done this week`;
  if (week.review > 0) line += ` · ${week.review} in review`;
  return line;
}

/** The space of the first thing waiting on the user (the attention list is already ordered). */
export function nextNeedsYou(view) {
  const first = view.attention[0];
  if (!first) return null;
  return view.cards.find((c) => c.ticket === first.ticket)?.spaceId ?? null;
}

const DAY_MS = 86400000;

/** progressModel({monday, completed[], review}, now, goal): this week's numbers for the Progress page.
 *  `monday` is this week's Monday 00:00 local, as an instant; weeks are 7-day steps from it. */
export function progressModel(data, now, goal) {
  if (!data?.monday) return null;
  const monday = Date.parse(data.monday);
  if (Number.isNaN(monday)) return null;
  const times = (data.completed ?? []).map((x) => Date.parse(x)).filter((t) => !Number.isNaN(t));
  const weekOf = (t) => Math.floor((t - monday) / (7 * DAY_MS)); // 0 = this week, -1 = last week …
  const done = times.filter((t) => weekOf(t) === 0).length;
  const perDay = [0, 0, 0, 0, 0];
  for (const t of times) {
    const d = Math.floor((t - monday) / DAY_MS);
    if (d >= 0 && d < 5) perDay[d] += 1;
  }
  const todayIndex = Math.floor((now.getTime() - monday) / DAY_MS);
  const workdaysLeft = Math.max(0, 5 - Math.max(0, todayIndex));
  const toGo = Math.max(0, goal - done);
  let perDayNeeded = 0;
  if (toGo > 0 && workdaysLeft > 0) perDayNeeded = Math.ceil(toGo / workdaysLeft);
  const count = (w) => times.filter((t) => weekOf(t) === w).length;
  const weeks = [count(-3), count(-2), count(-1), done];
  let best = 0;
  for (let w = -7; w <= -1; w++) best = Math.max(best, count(w));
  // The tickets behind this week's count, newest first.
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const doneThisWeek = (data.items ?? [])
    .map((x) => ({ ...x, t: Date.parse(x.completedAt) }))
    .filter((x) => !Number.isNaN(x.t) && weekOf(x.t) === 0)
    .sort((a, b) => b.t - a.t)
    .map((x) => ({ id: x.id, ticket: x.ticket ?? null, title: x.title, url: x.url, completedAt: x.completedAt, day: WD[new Date(x.t).getDay()] }));
  return { done, review: data.review ?? 0, goal, toGo, perDay, todayIndex, workdaysLeft, perDayNeeded, weeks, best, doneThisWeek };
}

/** GitHub's `gh pr view --json state,mergeable,reviewDecision,statusCheckRollup,mergedAt,url`
 *  in the shape prSummary reads (the Reach shape). */
export function fromGitHub(gh) {
  if (!gh) return null;
  const checks = (gh.statusCheckRollup ?? []).map((c) => {
    let conclusion = String(c.conclusion ?? c.state ?? "").toLowerCase() || null;
    if (c.status && c.status !== "COMPLETED") conclusion = null;
    if (conclusion === "error") conclusion = "failure";
    return { conclusion };
  });
  let state = "open";
  if (gh.state === "CLOSED") state = "closed";
  const approved = gh.reviewDecision === "APPROVED" || !gh.reviewDecision;
  return {
    state, mergedAt: gh.mergedAt ?? null, url: gh.url ?? null, checks,
    conflicts: gh.mergeable === "CONFLICTING" ? ["conflict"] : [],
    approvalsMissing: approved ? 0 : 1, approvalsCounted: approved ? 1 : 0, approvalsRequired: 1,
  };
}

/** visibleWins(picks, dismissedIds): the quick wins to show (top 3 not dismissed), how many spares
 *  are left behind them, and whether every pick has been dismissed (time to ask for more). */
export function visibleWins(picks, dismissedIds, n = 3) {
  const gone = new Set(dismissedIds ?? []);
  const left = (picks ?? []).filter((p) => !gone.has(p.id));
  return { shown: left.slice(0, n), spares: Math.max(0, left.length - n), allDismissed: (picks ?? []).length > 0 && left.length === 0 };
}

/** momentum(progress, completedTimes, now): how this week is going against the pace, in words.
 *  state: goal | ahead | on | behind. Ahead means more done than the goal's share of the workdays
 *  so far (today included). projection: this week's rate carried to Friday. bestStart: more done
 *  by this weekday than any of the last 7 weeks were. */
export function momentum(p, completed, now) {
  if (!p) return null;
  const elapsed = Math.min(5, Math.max(1, p.todayIndex + 1));
  const expected = Math.round((p.goal * elapsed) / 5);
  const ahead = p.done - expected;
  const projection = Math.round((p.done / elapsed) * 5);
  const monday = now - (p.todayIndex * DAY_MS) - (now - Date.parse(new Date(now).toDateString())); // local midnight Monday
  const times = (completed ?? []).map((x) => Date.parse(x)).filter((x) => !Number.isNaN(x));
  let bestPrior = 0;
  for (let w = 1; w <= 7; w++) {
    const start = monday - w * 7 * DAY_MS;
    const end = start + elapsed * DAY_MS;
    bestPrior = Math.max(bestPrior, times.filter((x) => x >= start && x < end).length);
  }
  const bestStart = p.done > 0 && p.done > bestPrior;
  const daysAfterToday = Math.max(0, 5 - elapsed);
  const WEEKDAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
  let state = "behind";
  if (ahead === 0) state = "on";
  if (ahead > 0) state = "ahead";
  if (p.toGo === 0) state = "goal";
  let headline = "";
  let sub = "";
  if (state === "goal") {
    headline = `Goal hit: ${p.done} merged this week.`;
    sub = "Everything from here is extra. Keep the quality bar where it is.";
  } else if (state === "ahead") {
    headline = `${p.done} merged ${elapsed === 1 ? "on a Monday" : `by ${WEEKDAY[elapsed - 1]}`}. On pace for ${projection}.`;
    const parts = [];
    if (bestStart) parts.push("Your best start in 8 weeks.");
    if (daysAfterToday > 0) {
      const perDay = Math.ceil(p.toGo / daysAfterToday);
      let room = "";
      if (perDay * daysAfterToday > p.toGo) room = " with room to spare";
      parts.push(`${perDay} a day from here clears ${p.goal}${room}.`);
    }
    sub = parts.join(" ");
  } else if (state === "on") {
    headline = `Right on pace: ${p.done} merged.`;
    sub = `Keep it up: ${p.perDayNeeded} a day gets you to ${p.goal}.`;
  }
  return { state, expected, ahead, projection, bestStart, headline, sub };
}

/** paceChart(progress, data, now): the Progress hero's chart and slots.
 *  x runs 0..1 across Monday 00:00 → Friday 24:00 (local); y counts PRs merged.
 *  steps: one per completion this week. now: today's point. projectionEnd: this week's rate
 *  carried to Friday. slots: the goal's tiles (done, then in review, then empty; more if done
 *  passes the goal). */
export function paceChart(p, data, now) {
  if (!p) return null;
  const monday = Date.parse(data?.monday ?? "");
  const span = 5 * DAY_MS;
  const xOf = (t) => Math.min(1, Math.max(0, (t - monday) / span));
  const done = (p.doneThisWeek ?? []).slice().sort((a, b) => Date.parse(a.completedAt) - Date.parse(b.completedAt));
  const steps = done.map((d, i) => ({ x: xOf(Date.parse(d.completedAt)), y: i + 1, id: d.id }));
  const nowX = xOf(now);
  const elapsedDays = Math.min(5, Math.max(1, p.todayIndex + 1)); // whole days, as momentum counts them: one projection on the page
  const projectionEnd = p.done > 0 ? Math.round((p.done / elapsedDays) * 5) : 0;
  const yMax = Math.max(p.goal, projectionEnd, p.done) + 1;
  const slots = [];
  for (const d of done) slots.push({ kind: "done", id: d.id, ticket: d.ticket ?? null, title: d.title, url: d.url, completedAt: d.completedAt });
  const inReview = data?.reviewItems ?? [];
  for (let i = 0; i < (p.review ?? 0) && slots.length < Math.max(p.goal, slots.length); i++) {
    const r = inReview[i] ?? {};
    slots.push({ kind: "review", id: r.id ?? null, ticket: r.ticket ?? null, title: r.title, url: r.url });
  }
  while (slots.length < p.goal) slots.push({ kind: "empty" });
  return { steps, now: { x: nowX, y: p.done }, projectionEnd, yMax, slots };
}

/** progressFromGitHub(merged, open, now): the Progress page's data from `gh search prs` results.
 *  Counts merged pull requests, not tickets: one ticket can take several. Drafts aren't in review.
 *  A merged PR's closedAt is when it merged. Shape is what progressModel and paceChart read. */
export function progressFromGitHub(merged, open, now) {
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const since = new Date(monday);
  since.setDate(since.getDate() - 49); // this week and the 7 before it
  const row = (p) => ({ id: `${p.repository?.name ?? "?"} #${p.number}`, title: p.title, url: p.url,
    ticket: String(p.title ?? "").match(/\b([A-Z]{2,}-\d+)\b/)?.[1] ?? null });
  const items = (merged ?? []).filter((p) => Date.parse(p.closedAt ?? "") >= since.getTime())
    .sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt))
    .map((p) => ({ ...row(p), completedAt: p.closedAt }));
  const reviewItems = (open ?? []).filter((p) => !p.isDraft)
    .sort((a, b) => Date.parse(a.createdAt ?? 0) - Date.parse(b.createdAt ?? 0)).map(row);
  return { since: since.toISOString(), monday: monday.toISOString(), completed: items.map((x) => x.completedAt),
    review: reviewItems.length, items, reviewItems };
}
