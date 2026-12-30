// today: the top of the Today layout, in one of three shapes, drawn in the Neutral look:
// greys only, hairlines instead of boxes, and one signal colour for "needs you".
//   Home (the plain terminal's space is shown): what's waiting on you, then a two-hour timeline
//     lane per ticket, with that terminal below.
//   Ticket (a ticket space is shown): the "waiting on you" strip, then that ticket's cockpit:
//     phase stepper (who approved each gate), change, done-means, decisions made for you.
//   Strip (any other space): the "waiting on you" strip, or one quiet line.
// The same mod draws the sidebar's lists (props {part: "side"}, side.js).
// Reads Herdr's spaces/agents/terminals and the duo boards in ~/.herdr/boards/<ID>/.

import { View, div, PathBuilder } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, agents, terminals, theme, home, readTextFile, writeTextFile, watchFolder, notify, run, exec, hc, shared, setShared, props, nextCommand, layout, settings } from "herdr";
import * as fs from "fs/promises";
import { dashboard } from "./model.js";
import { lanes, ticketDetail, homeSummary, homeSpaceOf, myTickets, phaseLabel, prSummary, nextNeedsYou, progressModel, fromGitHub, progressFromGitHub, visibleWins, momentum, paceChart } from "./pages.js";
import { renderSide, goHome, goTickets, goProgress } from "./side.js";

const MONO = "Geist Mono";
export const SIGNAL = "#ff7a3d"; // orange: what needs a look
export const BEIGE = "#e4d5bc"; // what is done
const TICKET = /^[A-Z]+-[0-9]+$/;
const WINDOW_MIN = 120;
const STRIP_H = 44;
const COCKPIT_H = 268; // room for the timing bar
const LINEAR_EVERY_MS = 5 * 60000;
const WEEKLY_GOAL = 10; // merged pull requests a week
// Where pull requests live, for PR status after Ship: "reach" (reach pr checks) or "github" (gh pr view).
const PR_HOST = "github";
const PR_OWNER = "your-org"; // the Reach space or GitHub owner the repos belong to
const WORK_BLOCKS = ["tabs", "work-body", "work-bottom"];
const LABEL_W = 210;
const NEXT_W = 240;
const PAD_X = 36;

// Herdr's JS engine ignores toLocaleDateString options, so the date is spelled out here.
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function metaLine() {
  const d = new Date();
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
const clock = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function duration(min) {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

const NUMBER_WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
function homeHeadline(n, anything) {
  if (n === 0) {
    if (anything) return "Nothing is waiting on you.";
    return "Nothing running.";
  }
  if (n === 1) return "One decision is waiting on you.";
  return `${NUMBER_WORDS[n] ?? String(n)} decisions are waiting on you.`;
}

function statusWord(status) {
  if (status === "needs") return "needs you";
  if (status === "stopped") return "stopped";
  if (status === "done") return "done";
  if (status === "idle") return "idle";
  return "running";
}

function agoText(at) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  return `${Math.floor(m / 1440)}d ago`;
}

// PR tones: amber when it needs action (CI failing, conflicts), bright when ready, grey otherwise.
function prColor(t, tone) {
  if (tone === "needs") return SIGNAL;
  if (tone === "success") return t.foreground;
  return t.muted;
}

function cockpitLine(card, d) {
  if (card.status === "stopped") return "Stopped by ChatGPT. Read its report, then give Claude your go.";
  if (d.decision?.why) return `Waiting on you. ChatGPT escalated: ${d.decision.why}`;
  if (d.decision) return `Waiting on you: ${d.decision.question}`;
  if (card.status === "done") return "Done. The PR is yours to review and merge.";
  if (card.status === "idle") return "Idle.";
  const n = d.madeForYou.length;
  if (n > 0) return `Working on its own. ChatGPT approved ${plural(n, "gate")} for you.`;
  return "Working on its own.";
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

// A gate dot: filled = ChatGPT approved, ring = you approved, signal = waiting on you.
function gateDot(t, by, size) {
  const dot = div().flex_none().w(size).h(size).rounded(size);
  if (by === "pending") return dot.bg(SIGNAL);
  if (by === "you") return dot.border_1().border_color(t.muted).bg(t.canvas);
  return dot.bg(t.muted);
}

export default class Today extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "top";
    this.root = `${home()}/.herdr/boards`;
    this.boards = {};
    this.git = {};
    this.sent = {};
    this.details = {};
    this.seenStops = new Map();
    this.seenGates = new Map();
    this.width = 1200;
    this.seq = 0;
    this.loaded = false; // nothing is toasted or resized until the boards have been read once
    this.shape = null;
    this.linear = { list: null, error: null };
    this.issues = {}; // ticket -> Linear data
    this.prs = {}; // ticket -> { text, tone, url }
    this.progressData = null;
    this.quickwins = null;
    this.refreshingWins = false;
    this.starting = {};
    this.showBacklog = false;
    cx.spawn(async (cx) => {
      await this.load(cx);
      if (this.part === "top") await this.loadGit(cx);
      for (;;) {
        this.watch = watchFolder(this.root);
        try {
          await this.watch;
        } catch {
          await cx.sleep(5000);
        }
        await this.load(cx);
      }
    });
    // "today.home" (palette, keys.json or herdr-app do) opens Home.
    // Both copies listen: Herdr may deliver "today.<command>" to either one.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "home") goHome();
        if (c === "tickets") goTickets();
        if (c === "progress") goProgress();
        if (c === "next" && this.part === "top") this.jumpToNext(); // one copy answers, or it toasts twice
        cx.notify();
      }
    });
    if (this.part === "top") {
      cx.spawn(async () => this.clearOldShared());
      cx.spawn(async (cx) => this.loadLinear(cx));
      cx.timer.every(LINEAR_EVERY_MS, (cx) => cx.spawn(async (cx) => this.loadLinear(cx)));
    }
    cx.timer.every(60000, (cx) => cx.spawn(async (cx) => {
      await this.load(cx);
      if (this.part === "top") await this.loadGit(cx);
    }));
  }

  async close() {
    this.watch?.cancel();
  }

  // Retired shared keys from earlier versions (per-terminal context, the old view switch): blank them once.
  async clearOldShared() {
    const text = await readTextFile(`${home()}/.config/herdr-app/shared.json`).catch(() => null);
    let keys = [];
    try { keys = Object.keys(JSON.parse(text ?? "{}")); } catch { keys = []; }
    for (const k of keys) {
      if ((k.startsWith("duo.ctx.") || k === "duo.view") && shared(k) !== null && shared(k) !== undefined) setShared(k, null);
    }
  }

  // Boards of live ticket spaces only; a newer load that finishes first wins (sequence number).
  async load(cx) {
    const seq = ++this.seq;
    const live = new Set(spaces().map((s) => s.name).filter((n) => TICKET.test(n)));
    const names = await fs.readdir(this.root).catch(() => []);
    const boards = {};
    for (const name of names.filter((n) => live.has(n))) {
      const read = (f) => readTextFile(`${this.root}/${name}/${f}`).catch(() => null);
      boards[name] = { claude: await read("claude.json"), checker: await read("checker.json"), events: await read("events.log") };
    }
    if (seq !== this.seq) return;
    this.boards = boards;
    this.loaded = true;
    cx.notify();
  }

  // Lines changed and commits per ticket, from its worktrees (<work>/<repo>-<id>) against origin/main.
  async loadGit(cx) {
    const base = `${home()}/Developer/work`;
    const names = await fs.readdir(base).catch(() => []);
    const git = {};
    for (const s of spaces().filter((x) => TICKET.test(x.name))) {
      const suffix = `-${s.name.toLowerCase()}`;
      const sum = { added: 0, removed: 0, files: 0, commits: 0 };
      let found = false;
      for (const n of names.filter((x) => x.endsWith(suffix))) {
        const dir = `${base}/${n}`;
        const diff = await exec("git", ["-C", dir, "diff", "--shortstat", "origin/main"]).catch(() => null);
        if (!diff || diff.code !== 0) continue;
        found = true;
        sum.files += Number(/(\d+) files? changed/.exec(diff.stdout)?.[1] ?? 0);
        sum.added += Number(/(\d+) insertions?/.exec(diff.stdout)?.[1] ?? 0);
        sum.removed += Number(/(\d+) deletions?/.exec(diff.stdout)?.[1] ?? 0);
        const count = await exec("git", ["-C", dir, "rev-list", "--count", "origin/main..HEAD"]).catch(() => null);
        sum.commits += Number(count?.stdout?.trim() || 0);
      }
      if (found) git[s.name] = sum;
    }
    this.git = git;
    cx.notify();
  }

  // ⌘⇧J: the oldest thing waiting on you (stops first).
  jumpToNext() {
    const view = dashboard({ spaces: spaces(), agents: agents(), terminals: terminals(), boards: this.boards }, new Date());
    const id = nextNeedsYou(view);
    if (!id) {
      notify({ title: "Nothing is waiting on you", body: "Every ticket is moving on its own.", level: "info" });
      return;
    }
    setShared("duo.page", "home");
    run("space.select", { id });
  }

  // Each ticket's pull request, once Ship has recorded it (board.sh pr): read-only Reach checks.
  async loadPRs() {
    const prs = {};
    for (const [ticket, texts] of Object.entries(this.boards)) {
      let pr = null;
      try { pr = JSON.parse(texts?.claude ?? "{}").pr ?? null; } catch { pr = null; }
      if (!pr?.repo || !pr?.number) continue;
      let r = null;
      if (PR_HOST === "github") {
        r = await exec("gh", ["pr", "view", String(pr.number), "-R", `${PR_OWNER}/${pr.repo}`, "--json",
          "state,mergeable,reviewDecision,statusCheckRollup,mergedAt,url"], { timeout: 30000 }).catch(() => null);
      } else {
        r = await exec("reach", ["pr", "checks", String(pr.number), "-R", `${PR_OWNER}/${pr.repo}`, "--json",
          "state,mergeable,conflicts,approvalsCounted,approvalsRequired,approvalsMissing,checks,mergedAt,url"], { timeout: 30000 }).catch(() => null);
      }
      let data = null;
      if (r && r.stdout) { try { data = JSON.parse(r.stdout); } catch { data = null; } }
      if (data && PR_HOST === "github") data = fromGitHub(data);
      const s = prSummary(pr.number, data);
      if (s) prs[ticket] = { ...s, url: data?.url ?? null };
    }
    this.prs = prs;
    // The sidebar is another copy of this mod: share the one-liners (only on change).
    const brief = Object.fromEntries(Object.entries(prs).map(([k, v]) => [k, { text: v.text, tone: v.tone }]));
    if (JSON.stringify(shared("duo.pr") ?? {}) !== JSON.stringify(brief)) setShared("duo.pr", brief);
  }

  async loadQuickWins() {
    const text = await readTextFile(`${home()}/.herdr/quickwins.json`).catch(() => null);
    try { this.quickwins = JSON.parse(text ?? "null"); } catch { this.quickwins = null; }
    const d = await readTextFile(`${home()}/.herdr/quickwins-dismissed.json`).catch(() => null);
    try { this.dismissedWins = JSON.parse(d ?? "[]"); } catch { this.dismissedWins = []; }
    if (!Array.isArray(this.dismissedWins)) this.dismissedWins = [];
  }

  // "Not interested": hide a quick win (nothing changes in Linear) and show the next one.
  // The list lives in ~/.herdr/quickwins-dismissed.json; quickwins.sh never offers those again.
  dismissWin(id, cx) {
    if (this.dismissedWins.some((x) => x.id === id)) return;
    this.dismissedWins = [...this.dismissedWins, { id, at: new Date().toISOString() }];
    this.lastDismissed = id;
    this.saveDismissed(cx);
    // Every pick dismissed: ask the agent for more (it skips the dismissed ones).
    if (visibleWins(this.quickwins?.picks, this.dismissedWins.map((x) => x.id)).allDismissed) this.refreshWins(cx);
  }

  undoDismiss(cx) {
    const id = this.lastDismissed;
    if (!id) return;
    this.dismissedWins = this.dismissedWins.filter((x) => x.id !== id);
    this.lastDismissed = null;
    this.saveDismissed(cx);
  }

  saveDismissed(cx) {
    cx.notify();
    const body = JSON.stringify(this.dismissedWins, null, 1);
    const path = `${home()}/.herdr/quickwins-dismissed.json`;
    cx.spawn(async () => {
      // writeTextFile replaces only what it last read: read the current text first.
      const before = await readTextFile(path).catch(() => null);
      await writeTextFile(path, body, before).catch((e) =>
        notify({ title: "Couldn't save the dismissed list", body: String(e).slice(0, 200), level: "warning" }));
    });
  }

  // "Refresh now": the same read-only agent the 8:45 schedule runs (takes a few minutes).
  refreshWins(cx) {
    if (this.refreshingWins) return;
    this.refreshingWins = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(`${home()}/.claude/skills/duo-workflow/scripts/quickwins.sh`, [], { timeout: 600000 }).catch(() => null);
      this.refreshingWins = false;
      if (!r || r.code !== 0) notify({ title: "Quick wins didn't refresh", body: (r?.stderr || "the agent failed").slice(-200), level: "warning" });
      await this.loadQuickWins();
      cx.notify();
    });
  }

  linearScript() {
    return `${home()}/.claude/skills/duo-workflow/scripts/linear.sh`;
  }

  // My open Linear tickets (the script reads the key from the Keychain).
  async loadLinear(cx) {
    if (this.linearBusy) return;
    this.linearBusy = true;
    try {
      await this.loadLinearNow(cx);
    } finally {
      this.linearBusy = false;
    }
  }

  // Progress counts your merged pull requests on GitHub (gh), and shows the open ones as in review.
  // PR_OWNER limits it to one owner once you've set it. A failed read keeps the last good data.
  async loadProgress() {
    const day = new Date(Date.now() - 57 * 86400000).toISOString().slice(0, 10);
    const search = async (args, fields) => {
      const owner = PR_OWNER === "your-org" ? [] : [`--owner=${PR_OWNER}`];
      const r = await exec("gh", ["search", "prs", "--author=@me", ...owner, ...args, "--json", fields], { timeout: 30000 }).catch(() => null);
      if (!r || r.code !== 0) return null;
      try { return JSON.parse(r.stdout); } catch { return null; }
    };
    const merged = await search(["--merged", `--merged-at=>=${day}`, "--limit=500"], "number,title,url,repository,closedAt");
    const open = await search(["--state=open", "--limit=100"], "number,title,url,repository,createdAt,isDraft");
    this.progressFailed = !merged || !open;
    if (!this.progressFailed) this.progressData = progressFromGitHub(merged, open, Date.now());
    // The sidebar's Progress count (another copy of this mod), only on change.
    const pm = progressModel(this.progressData, new Date(), WEEKLY_GOAL);
    if (pm && shared("duo.week.done") !== pm.done) setShared("duo.week.done", pm.done);
  }

  async loadLinearNow(cx) {
    const r = await exec(this.linearScript(), ["mine"], { timeout: 30000 }).catch(() => null);
    if (r && r.code === 0) {
      try {
        this.linear = { list: JSON.parse(r.stdout), error: null };
        // The sidebar's Tickets count (only on change: setShared re-renders every mod).
        const n = this.linear.list.filter((x) => x.stateType !== "backlog").length;
        if (shared("duo.linear.open") !== n) setShared("duo.linear.open", n);
      } catch {
        this.linear = { list: this.linear.list, error: "Linear sent something unreadable" };
      }
    } else {
      this.linear = { list: this.linear.list, error: (r?.stderr || "Linear unavailable").replace(/^linear\.sh: /, "").trim() };
    }
    await this.loadProgress();
    await this.loadQuickWins();
    await this.loadPRs();
    // Each running ticket's Linear side, for its page (made-up tickets just come back empty).
    for (const s of spaces().filter((x) => TICKET.test(x.name))) {
      const one = await exec(this.linearScript(), ["issue", s.name], { timeout: 30000 }).catch(() => null);
      let data = null;
      if (one && one.code === 0) { try { data = JSON.parse(one.stdout); } catch { data = null; } }
      this.issues[s.name] = data;
    }
    cx.notify();
  }

  // Start: duo moves the ticket to In Progress in Linear and opens its space.
  startTicket(id, cx) {
    this.starting[id] = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(`${home()}/.local/bin/duo`, [id], { timeout: 180000 }).catch((e) => ({ code: 1, stderr: String(e) }));
      delete this.starting[id];
      setShared("duo.page", "home");
      if (r.code !== 0) notify({ title: `${id}: couldn't start`, body: (r.stderr || r.stdout || "duo failed").slice(-300), level: "error" });
      await this.loadLinear(cx);
    });
  }

  // One Herdr toast per new stop or gate (the relay also sends a macOS one).
  toastNew(view) {
    if (!this.loaded) return;
    for (const item of view.attention) {
      if (item.reason === "permission prompt") continue;
      const seen = item.kind === "stopped" ? this.seenStops : this.seenGates;
      const key = `${item.reason}@${item.at}`;
      const before = seen.get(item.ticket);
      seen.set(item.ticket, key);
      if (!this.primed || before === key) continue;
      const card = view.cards.find((c) => c.ticket === item.ticket);
      const title = item.kind === "stopped" ? `${item.ticket} stopped by ChatGPT` : `${item.ticket}: Claude is waiting on you`;
      notify({ title, body: item.reason, level: item.kind === "stopped" ? "error" : "warning",
        action: card ? { name: "space.select", args: { id: card.spaceId } } : undefined });
    }
    this.primed = true;
  }

  // Show or hide the terminals and size this block, only when the shape changes.
  // The block itself never hides: a hidden mod couldn't show itself again.
  applyShape(shape, px) {
    if (!this.loaded) return;
    const key = `${shape}:${px}`;
    // A layout reload (theme switch, file edit) resets what we hid: check the real tree too.
    const terminalsHidden = Boolean(findNode(layout(), "work-body")?.hidden);
    const full = px === "full"; // the whole column, terminals hidden (the Tickets board)
    if (this.shape === key && terminalsHidden === full) return;
    this.shape = key;
    run("layout.show", { id: "today" });
    if (full) {
      for (const id of WORK_BLOCKS) run("layout.hide", { id });
      run("layout.resize", { id: "today", weight: 1 });
      return;
    }
    for (const id of WORK_BLOCKS) run("layout.show", { id });
    run("layout.resize", { id: "today", px });
  }

  // Opening a ticket from the dashboard also puts Home back on its normal page, so the board
  // only shows when you click Tickets.
  open(card) {
    setShared("duo.page", "home");
    run("space.select", { id: card.spaceId });
  }

  // Answer a decision by typing it to Claude, only while Claude is idle at its prompt.
  answer(card, n, label, key, cx) {
    const claude = agents().find((a) => a.space === card.spaceId && a.app === "claude-code");
    if (!claude || claude.status !== "idle") {
      notify({ title: `${card.ticket}: answer in Claude's terminal`, body: "Claude isn't at its prompt right now (busy or showing a dialog).",
        level: "warning", action: { name: "space.select", args: { id: card.spaceId } } });
      return;
    }
    this.sent[key] = label;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["send", "--if", "idle", claude.address, `${n}. ${label}`]).catch(() => null);
      if (!r || r.code !== 0) {
        delete this.sent[key];
        notify({ title: `${card.ticket}: couldn't send your answer`, body: (r?.stderr || "hc send failed").slice(0, 200), level: "error" });
      }
      cx.notify();
    });
  }

  ctxOf(spaceId, app) {
    const a = agents().find((x) => x.space === spaceId && x.app === app);
    if (!a) return null;
    const v = shared("duo.ctx")?.[a.address];
    if (typeof v !== "number") return null;
    return v;
  }

  // ---------- shared pieces ----------

  label(t, text) {
    return div().font_family(MONO).text_size(10.5).text_color(t.dim).child(text);
  }

  hairline(t) {
    return div().h(1).w_full().bg(t.border);
  }

  // "Waiting on you": ticket · question · how long, separated by hairlines. No boxes.
  queue(t, view, details) {
    const items = view.cards.filter((c) => details[c.ticket]?.decision || c.status === "stopped");
    const row = h_flex().id("queue").h(STRIP_H - 10).gap(18).items_center().overflow_x_scroll()
      .child(div().flex_none().text_size(11).text_color(t.dim).child("Waiting on you"));
    if (items.length === 0) return row.child(div().text_size(12).text_color(t.dim).child("Nothing. Home shows every ticket."));
    return row.children(items.map((c, i) => {
      const d = details[c.ticket]?.decision;
      let text = d?.question ?? "";
      if (c.status === "stopped") text = "Stopped by ChatGPT";
      return h_flex().id(`q-${c.ticket}`).flex_none().gap(10).items_center().pl(i === 0 ? 0 : 18).border_l_1().border_color(i === 0 ? t.canvas : t.border)
        .cursor_pointer().on_click(() => this.open(c))
        .child(div().font_family(MONO).text_size(12).text_color(c.active ? t.foreground : t.muted).child(c.ticket))
        .child(div().max_w(340).truncate().text_size(12.5).text_color(t.foreground).hover((s) => s.text_color(t.muted)).child(text))
        .when(Boolean(d?.ago), (el) => el.child(div().font_family(MONO).text_size(11).text_color(SIGNAL).child(d.ago)));
    }));
  }

  // ---------- Home ----------

  // An answer goes to Claude on the second click: the first only arms it (6 s), so a stray click
  // can't approve an escalated gate.
  option(t, card, o, n, sent, key) {
    const chosen = sent === o.label;
    const armed = this.armed?.key === key && this.armed?.n === n;
    let right = "";
    if (o.recommended) right = "recommended";
    if (armed) right = "click again to send";
    if (chosen) right = "sent";
    let rightColor = t.dim;
    if (chosen) rightColor = t.foreground;
    if (armed) rightColor = SIGNAL;
    return h_flex().id(`opt-${card.ticket}-${n}`).py(7).gap(10).items_center().border_t_1().border_color(t.border)
      .when(Boolean(sent) && !chosen, (el) => el.opacity(0.4))
      .when(armed, (el) => el.bg(t.hover))
      .when(!sent, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (armed) { this.armed = null; this.answer(card, n, o.label, key, cx); return; }
          const mine = { key, n };
          this.armed = mine;
          cx.notify();
          cx.timer.after(6000, (cx) => { if (this.armed === mine) { this.armed = null; cx.notify(); } });
        }))
      .child(div().flex_none().w(14).font_family(MONO).text_size(11).text_color(o.recommended ? t.foreground : t.dim).child(String(n)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(o.label))
      .child(div().flex_none().text_size(11.5).text_color(rightColor).child(right));
  }

  // One decision, always the same four rows so cards line up: header (ticket, title, gate, wait),
  // the question, ChatGPT's line (why it escalated, else its latest word), and the answers.
  decision(t, card, d) {
    const key = `${card.ticket}@${d.at}`; // a new gate gets fresh answers
    const sent = this.sent[key];
    let chatgpt = `ChatGPT: ${card.chatgpt.text}`;
    if (d.why) chatgpt = `ChatGPT escalated: ${d.why}`;
    let answers = div().id(`open-${card.ticket}`).h(32).flex().items_center().border_t_1().border_color(t.border)
      .text_size(12.5).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click(() => this.open(card)).child("Answer in Claude's terminal  →");
    if (d.options.length > 0) answers = v_flex().children(d.options.map((o, i) => this.option(t, card, o, i + 1, sent, key)));
    return v_flex().id(`dec-${card.ticket}`).flex_1().min_w(0).px(20).pt(16).pb(8)
      .rounded(10).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(10).items_center().cursor_pointer().on_click(() => this.open(card))
        .child(div().flex_none().font_family(MONO).text_size(12).text_color(t.foreground).child(card.ticket))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(card.title))
        .child(div().flex_none().text_size(12).text_color(t.dim).child(phaseLabel(card.phase)))
        .child(div().flex_none().w(36).font_family(MONO).text_size(12).text_color(SIGNAL).text_right().child(d.ago)))
      .child(div().mt(12).text_size(16).font_weight(500).text_color(t.foreground).truncate().child(d.question))
      .child(div().mt(6).text_size(12.5).text_color(t.muted).truncate().child(chatgpt))
      .child(div().flex_1().min_h(14))
      .child(answers)
      .when("feedback" in d, (el) => el.child(this.feedbackRow(t, card, d)));
  }

  // "Did this need you?": your verdict on a gate, saved for tuning when ChatGPT asks (board.sh feedback).
  feedbackRow(t, card, d) {
    const key = `${card.ticket}@${d.at}`;
    const given = this.feedbackSent?.[key] ?? d.feedback;
    const row = h_flex().id(`fb-${card.ticket}`).h(30).gap(10).items_center().border_t_1().border_color(t.border).text_size(12);
    if (given) {
      let text = "Noted: this needed you.";
      if (given === "not_needed") text = "Noted: ChatGPT could have decided this.";
      return row.child(div().text_color(t.dim).child(text));
    }
    const send = (verdict) => (_e, cx) => {
      cx.stop_propagation();
      this.feedbackSent = { ...(this.feedbackSent ?? {}), [key]: verdict };
      cx.notify();
      cx.spawn(async (cx) => {
        const r = await exec(`${home()}/.claude/skills/duo-workflow/scripts/board.sh`, ["feedback", card.ticket, verdict], { timeout: 10000 }).catch(() => null);
        if (!r || r.code !== 0) {
          delete this.feedbackSent[key];
          notify({ title: "Feedback not saved", body: (r?.stderr || "board.sh failed").slice(0, 200), level: "warning" });
        }
        cx.notify();
      });
    };
    const btn = (id, label, verdict) => div().id(id).px(8).py(1).rounded(5).border_1().border_color(t.input).text_color(t.muted)
      .cursor_pointer().hover((s) => s.text_color(t.foreground).border_color(t.muted)).on_click(send(verdict)).child(label);
    return row.child(div().text_color(t.dim).child("Did this need you?"))
      .child(btn(`fb-yes-${card.ticket}`, "Yes", "needed"))
      .child(btn(`fb-no-${card.ticket}`, "No, ChatGPT could decide", "not_needed"));
  }

  lane(t, card, l, trackW) {
    const at = (x) => Math.round(x * trackW);
    const LINE = 19;
    const g = this.git[card.ticket];
    const tests = this.details[card.ticket]?.tests;
    const ctxC = this.ctxOf(card.spaceId, "claude-code");
    const ctxO = this.ctxOf(card.spaceId, "codex");
    const stats = [];
    if (g) stats.push(`+${g.added} −${g.removed}`);
    if (tests) stats.push(`${tests.pass}/${tests.total} tests`);
    const pct = (v) => (v === null ? "–" : `${v}%`);
    if (ctxC !== null || ctxO !== null) stats.push(`ctx ${pct(ctxC)} · ${pct(ctxO)}`);
    const waiting = card.status === "needs" || card.status === "stopped";
    const lastWait = l.waits.at(-1);

    const track = div().relative().flex_none().w(trackW).h(40)
      // Activity ticks hug the line (Claude just above, ChatGPT just below); labels sit higher.
      .children(l.claude.map((x) => div().absolute().left(at(x)).top(LINE - 6).w(1).h(3).bg(t.dim)))
      .children(l.chatgpt.map((x) => div().absolute().left(at(x)).top(LINE + 5).w(1).h(3).bg(t.dim)))
      .children(l.segments.map((s, i) => {
        const last = i === l.segments.length - 1;
        let color = t.dim;
        if (!last) color = t.muted;
        if (last && card.status === "working") color = t.foreground;
        const w = Math.max(1, at(s.x1) - at(s.x0));
        const labelled = w >= 44 && !(waiting && last);
        return div().absolute().left(at(s.x0)).top(LINE).h(2).w(w).bg(color)
          .when(labelled, (el) => el.child(div().absolute().left(0).top(-19).font_family(MONO).text_size(10).text_color(t.dim).child(s.name)));
      }))
      .children(l.waits.map((w) => div().absolute().left(at(w.x0)).top(LINE).h(2).w(Math.max(2, at(w.x1) - at(w.x0))).bg(SIGNAL)))
      .children(l.markers.map((m) => div().absolute().left(at(m.x) - 4).top(LINE - 3).child(gateDot(t, m.by, 8))))
      .child(div().absolute().left(trackW - 1).top(0).w(1).h(40).bg(t.input));
    if (waiting && lastWait && l.waitingMinutes > 0) {
      // On the page colour, so activity ticks never show through the words.
      track.child(div().absolute().left(Math.min(at(lastWait.x0) + 10, trackW - 120)).top(0).px(4).bg(t.canvas)
        .font_family(MONO).text_size(10).text_color(SIGNAL).child(`waiting ${duration(l.waitingMinutes)}`));
    }

    const d = this.details[card.ticket]?.decision;
    let next = div().text_size(12).text_color(t.muted).truncate().child(card.claude.text);
    const pr = this.prs[card.ticket];
    if (pr) next = div().text_size(12).text_color(prColor(t, pr.tone)).truncate().child(pr.text);
    if (d) next = div().text_size(12).text_color(t.foreground).truncate().child(d.question);
    return h_flex().id(`lane-${card.ticket}`).h(64).items_center().border_t_1().border_color(t.border).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.open(card))
      .child(v_flex().w(LABEL_W).flex_none().gap(1)
        .child(h_flex().gap(8).items_center()
          .child(div().font_family(MONO).text_size(13).text_color(t.foreground).child(card.ticket))
          .child(div().text_size(11.5).text_color(waiting ? SIGNAL : t.dim).child(statusWord(card.status)))
          .child(div().font_family(MONO).text_size(10.5).text_color(t.dim).child(phaseLabel(card.phase, true))))
        .child(div().max_w(LABEL_W - 20).truncate().text_size(12).text_color(t.dim).child(card.title || card.phaseLine))
        .when(stats.length > 0, (el) => el.child(div().font_family(MONO).text_size(10.5).text_color(t.dim).child(stats.join("  ")))))
      .child(track)
      .child(v_flex().w(NEXT_W).flex_none().pl(20).gap(1)
        .child(next)
        .child(div().text_size(11.5).text_color(t.dim).truncate().child(`ChatGPT: ${card.chatgpt.text}`)));
  }

  legend(t) {
    const key = (el, text) => h_flex().gap(7).items_center().child(el).child(div().child(text));
    return h_flex().gap(22).pt(10).border_t_1().border_color(t.border).text_size(11.5).text_color(t.dim)
      .child(key(gateDot(t, "chatgpt", 7), "approved by ChatGPT"))
      .child(key(gateDot(t, "you", 7), "approved by you"))
      .child(key(div().w(16).h(2).bg(SIGNAL), "waiting on you"))
      .child(key(div().w(1).h(6).bg(t.dim), "activity: Claude above, ChatGPT below"));
  }

  timeline(t, cards) {
    const trackW = Math.max(240, this.width - PAD_X * 2 - LABEL_W - NEXT_W);
    const now = new Date();
    const ticks = [];
    for (let i = 0; i <= 4; i++) {
      if (i === 4) ticks.push(div().child("now"));
      else ticks.push(div().child(clock(new Date(now.getTime() - (WINDOW_MIN - i * 30) * 60000))));
    }
    return v_flex().border_t_1().border_color(t.border)
      .child(h_flex().py(10).font_family(MONO).text_size(11).text_color(t.dim)
        .child(div().w(LABEL_W).flex_none().font_family("Geist").child("Last 2 hours"))
        .child(h_flex().w(trackW).flex_none().justify_between().children(ticks))
        .child(div().w(NEXT_W).flex_none()))
      .children(cards.map((c) => this.lane(t, c, lanes(this.boards[c.ticket]?.events, now, WINDOW_MIN), trackW)))
      .child(this.legend(t));
  }

  // ---------- Progress ----------

  // Ten slots for the goal: merged PRs as beige tiles, open PRs (in review) outlined, the rest empty.
  slots(t, chart) {
    const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const when = (at) => {
      const d = new Date(at);
      let h = d.getHours() % 12;
      if (h === 0) h = 12;
      return `${DAY[d.getDay()]} ${h}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "am" : "pm"}`;
    };
    const INK = "#2a2216";
    return h_flex().gap(10).children(chart.slots.map((s, i) => {
      const tile = v_flex().id(`slot-${i}`).flex_1().min_w(0).h(112).rounded(12).p(10).justify_between();
      const n = (color) => div().font_family(MONO).text_size(10).text_color(color).child(String(i + 1));
      const open = () => { if (s.url) exec("open", [s.url]); };
      if (s.kind === "done") {
        return tile.bg(BEIGE).border_t_1().border_color("#f4ecdc").cursor_pointer()
          .tooltip(`${s.id}${s.title ? `: ${s.title}` : ""} · merged ${when(s.completedAt)}`)
          .on_click(open)
          .child(n("#2a221680"))
          .child(v_flex().gap(1)
            .child(div().font_family(MONO).text_size(11.5).font_weight(600).text_color(INK).truncate().child(s.id))
            .child(div().font_family(MONO).text_size(10.5).text_color("#2a2216aa").truncate().child(s.ticket ?? "no ticket"))
            .child(div().text_size(10.5).text_color("#2a2216aa").truncate().child(when(s.completedAt))));
      }
      if (s.kind === "review") {
        return tile.border_1().border_color(`${BEIGE}70`).bg(`${BEIGE}0d`)
          .when(Boolean(s.url), (el) => el.cursor_pointer().hover((st) => st.bg(`${BEIGE}1a`)).on_click(open))
          .when(Boolean(s.id), (el) => el.tooltip(`${s.id}${s.title ? `: ${s.title}` : ""} · counts when it merges`))
          .child(n(t.dim))
          .child(v_flex().gap(1)
            .child(div().font_family(MONO).text_size(11.5).font_weight(600).text_color(BEIGE).truncate().child(s.id ?? "in review"))
            .when(Boolean(s.id), (el) => el.child(div().font_family(MONO).text_size(10.5).text_color(t.muted).truncate().child(s.ticket ?? "no ticket")))
            .child(div().text_size(10.5).text_color(t.muted).child("in review")));
      }
      return tile.border_1().border_color(t.border).child(n(t.dim));
    }));
  }

  // The week as a chart: your steps (beige), the pace line for the goal (dashed), the goal, and the projection (orange).
  paceChartView(t, p, chart) {
    const W = Math.max(480, (this.width || 1000) - (PAD_X + 4) * 2);
    const H = 176;
    const TOP = 22;
    const BOTTOM = 24;
    const x = (f) => Math.round(f * (W - 2)) + 1;
    const y = (v) => Math.round(TOP + (1 - v / chart.yMax) * (H - TOP - BOTTOM));
    const paint = (path, bg) => globalThis.window.paint_path(path, bg).absolute().top(0).left(0).size_full();
    const line = (pts, w, dash) => {
      let b = PathBuilder.stroke(w).move_to(pts[0][0], pts[0][1]);
      for (const q of pts.slice(1)) b = b.line_to(q[0], q[1]);
      if (dash) b = b.dash_array(dash);
      return b.build();
    };
    const dot = (cx, cy, r) => PathBuilder.fill().move_to(cx + r, cy).arc_to(r, r, 0, true, true, cx - r, cy).arc_to(r, r, 0, true, true, cx + r, cy).close().build();
    // Your line: flat until each completion, then a step up; on to now.
    const pts = [[x(0), y(0)]];
    let level = 0;
    for (const s of chart.steps) { pts.push([x(s.x), y(level)]); level = s.y; pts.push([x(s.x), y(level)]); }
    pts.push([x(chart.now.x), y(level)]);
    const box = div().relative().w(W).h(H);
    for (let d = 0; d <= 5; d++) box.child(paint(line([[x(d / 5), TOP - 8], [x(d / 5), H - BOTTOM]], 1), t.border));
    box.child(paint(line([[x(0), y(p.goal)], [x(1), y(p.goal)]], 1, [2, 6]), `${SIGNAL}66`));
    box.child(paint(line([[x(0), y(0)], [x(1), y(p.goal)]], 1.5, [5, 5]), t.dim));
    if (chart.projectionEnd > 0 && chart.now.x < 1) {
      box.child(paint(line([[x(chart.now.x), y(chart.now.y)], [x(1), y(chart.projectionEnd)]], 2), `${SIGNAL}88`));
    }
    box.child(paint(PathBuilder.fill().add_polygon([...pts, [x(chart.now.x), y(0)]], true).build(), `${BEIGE}18`));
    box.child(paint(line(pts, 3), BEIGE));
    for (const s of chart.steps) box.child(paint(dot(x(s.x), y(s.y), 3.5), BEIGE));
    box.child(paint(dot(x(chart.now.x), y(chart.now.y), 6), BEIGE));
    // Labels: days, goal, now, projection.
    ["MON", "TUE", "WED", "THU", "FRI"].forEach((d, i) => box.child(div().absolute().left(x(i / 5) + 4).top(H - 16)
      .font_family(MONO).text_size(10).text_color(t.dim).child(d)));
    box.child(div().absolute().left(W - 70).top(y(p.goal) - 16).font_family(MONO).text_size(10).text_color(`${SIGNAL}cc`).child(`GOAL ${p.goal}`));
    box.child(div().absolute().left(Math.min(x(chart.now.x) + 12, W - 70)).top(y(chart.now.y) - 18).text_size(11.5).text_color(t.foreground).child(`now · ${chart.now.y}`));
    if (chart.projectionEnd > 0 && chart.now.x < 1) {
      box.child(div().absolute().left(W - 250).top(Math.max(0, y(chart.projectionEnd) - 20)).text_size(11.5).text_color(SIGNAL)
        .child(`at this rate: ${chart.projectionEnd} by Friday`));
    }
    const key = (el, text) => h_flex().gap(7).items_center().child(el).child(div().child(text));
    return v_flex().gap(10)
      .child(box)
      .child(h_flex().gap(22).text_size(11.5).text_color(t.dim)
        .child(key(div().w(16).h(2).bg(BEIGE), "you"))
        .child(key(div().w(16).h(2).bg(t.dim), `pace for ${p.goal}`))
        .child(key(div().w(16).h(2).bg(`${SIGNAL}88`), "projection")));
  }

  headline(t, p, m) {
    const big = (parts) => h_flex().flex_wrap().text_size(30).font_weight(500).text_color(t.foreground).children(parts);
    const span = (s, color) => div().text_color(color ?? t.foreground).child(s);
    if (m?.state === "goal") return big([span(m.headline, SIGNAL)]);
    // Ahead or on pace: say so, with the projection in the accent colour.
    if (m?.state === "ahead") {
      const i = m.headline.indexOf("On pace for");
      return big([span(m.headline.slice(0, i)), span(m.headline.slice(i), SIGNAL)]);
    }
    if (m?.state === "on") return big([span(m.headline)]);
    if (p.workdaysLeft === 0) return big([span(`${p.done} of ${p.goal} this week. `), span("Rest up.", t.muted)]);
    return big([span(`${p.toGo} to go. That's about\u00a0`), span(`${p.perDayNeeded} a day`, SIGNAL), span(".")]);
  }

  winCard(t, w, view) {
    const running = spaces().find((s) => s.name === w.id);
    const x = { id: w.id, title: w.title, url: w.url, state: "Todo", stateType: "unstarted", spaceId: running?.id ?? null };
    let action = "Start";
    if (x.spaceId) action = "Open";
    if (this.starting[x.id]) action = "Starting…";
    const chip = (s, good) => div().flex_none().px(7).py(1).rounded(5).bg(good ? "#173323" : t.raised)
      .font_family(MONO).text_size(11).text_color(good ? "#6fdc9d" : t.muted).child(s);
    const quick = /30 min|1 h/.test(w.size ?? "");
    // Fixed-height rows (two lines each) so cards line up; the card grows to fit with even padding.
    return v_flex().id(`win-${w.id}`).flex_1().min_w(0).px(18).pt(16).pb(16).gap(10).rounded(12).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(div().font_family(MONO).text_size(11.5).text_color(t.dim).child(w.id)).child(div().flex_1())
        .child(chip(w.size ?? "?", quick)).child(chip(`${w.files ?? "?"} file${w.files === 1 ? "" : "s"}`, false))
        .when(!x.spaceId && !this.starting[x.id], (el) => el.child(div().id(`win-dismiss-${w.id}`).flex_none().ml(2).px(5).h(20).rounded(5)
          .flex().items_center().text_size(13).text_color(t.dim).cursor_pointer()
          .hover((s) => s.text_color(t.foreground).bg(t.hover)).tooltip("Not interested: show me another (Linear is unchanged)")
          .on_click((_e, cx) => this.dismissWin(w.id, cx)).child("×"))))
      .child(div().flex_none().w_full().h(44).overflow_hidden().whitespace_normal().text_size(14).font_weight(500).text_color(t.foreground).child(w.title))
      .child(div().flex_none().w_full().h(38).overflow_hidden().whitespace_normal().text_size(12).text_color(t.muted).child(String(w.why ?? "").replace(/`/g, "")))
      .child(div().flex_none().h(4))
      .when(this.confirming === x.id, (el) => el.child(this.confirmRow(t, x)))
      .when(this.confirming !== x.id, (el) => el.child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(w.area ?? ""))
        .child(div().id(`win-go-${x.id}`).flex_none().px(12).h(24).rounded(6).flex().items_center().text_size(12).font_weight(500)
          .when(action === "Start", (b) => b.bg(t.foreground).text_color(t.canvas))
          .when(action !== "Start", (b) => b.border_1().border_color(t.input).text_color(t.foreground))
          .when(!this.starting[x.id], (b) => b.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
            if (x.spaceId) { setShared("duo.page", "home"); run("space.select", { id: x.spaceId }); }
            else this.askToStart(x.id, cx);
          }))
          .child(action))));
  }

  progressPage(t, view) {
    const p = progressModel(this.progressData, new Date(), WEEKLY_GOAL);
    const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const today = DAYS_LONG[new Date().getDay()];
    let reading = "Reading your pull requests from GitHub…";
    if (this.progressFailed) reading = "Couldn't read your pull requests. Check that gh is installed and signed in (gh auth status).";
    let top = div().text_size(13).text_color(t.dim).child(reading);
    if (p) {
      let left = `${p.workdaysLeft} working day${p.workdaysLeft === 1 ? "" : "s"} left`;
      if (p.workdaysLeft === 0) left = "the weekend";
      const m = momentum(p, this.progressData?.completed, Date.now());
      // The hero: chips + headline, ten slots (done / in review / empty), one summary line, the pace chart.
      const chart = paceChart(p, this.progressData, Date.now());
      let summary = "Nothing in review yet: the quick wins below are the fastest way up.";
      if (p.review > 0) {
        const after = p.done + p.review;
        let rest = `${p.goal - after} more from the goal.`;
        if (after >= p.goal) rest = `that clears ${p.goal}.`;
        summary = `Merge your ${p.review} in review and you're at ${after}: ${rest}`;
      }
      if (m?.state === "goal") summary = m.sub;
      let best = `Best week ${p.best} · ${Math.max(0, p.best + 1 - p.done)} more beats it`;
      if (p.done > p.best) best = `New best week (was ${p.best})`;
      top = v_flex().gap(22)
        .child(h_flex().items_end()
          .child(v_flex().flex_1().min_w(0).gap(8)
            .child(div().text_size(12).text_color(t.dim).child(`${today} · ${left}`))
            .child(this.headline(t, p, m))
            .when(Boolean(m?.sub) && m?.state !== "behind" && m?.state !== "goal", (el) => el.child(div().text_size(13.5).text_color(t.muted).child(m.sub))))
          .child(h_flex().flex_none().gap(8).items_center()
            .when(m?.state === "ahead", (el) => el.child(div().px(8).h(22).rounded(6).flex().items_center().bg("#3fbf7a22")
              .text_size(11.5).font_weight(500).text_color("#3fbf7a").child(`▲ ${m.ahead} ahead of pace`)))
            .when(Boolean(m?.bestStart) && m?.state !== "goal", (el) => el.child(div().px(8).h(22).rounded(6).flex().items_center()
              .bg(`${SIGNAL}22`).text_size(11.5).font_weight(500).text_color(SIGNAL).child("best start in 8 weeks")))))
        .child(this.slots(t, chart))
        .child(h_flex().gap(16).items_center()
          .child(div().flex_1().min_w(0).text_size(13.5).text_color(t.muted).child(summary))
          .child(div().flex_none().text_size(12).text_color(t.dim).child(`${best}  ·  last 4 weeks ${p.weeks.join(" · ")}`)))
        .child(div().h(1).bg(t.border))
        .child(this.paceChartView(t, p, chart));
    }
    const vis = visibleWins(this.quickwins?.picks, (this.dismissedWins ?? []).map((x) => x.id));
    const wins = vis.shown;
    let when = "";
    if (this.quickwins?.generated_at) {
      const d = new Date(this.quickwins.generated_at);
      when = `refreshed ${DAYS_LONG[d.getDay()].slice(0, 3)} ${clock(d)}`;
    }
    if (this.refreshingWins) when = "refreshing… (a few minutes)";
    const rows = [];
    for (let i = 0; i < wins.length; i += 3) rows.push(wins.slice(i, i + 3));
    return v_flex().id("progress-page").size_full().overflow_y_scroll().px(PAD_X + 4).pt(30).pb(30).gap(36)
      .child(top)
      .child(v_flex().gap(12)
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(15).font_weight(500).text_color(t.foreground).child("Quick wins"))
          .child(div().text_size(12).text_color(t.dim).child("· small tickets an agent picks at 8:45 am on weekdays, after reading your tickets and the code"))
          .child(div().flex_1())
          .child(div().text_size(12).text_color(t.dim).child(when))
          .when(!this.refreshingWins, (el) => el.child(div().id("wins-refresh").ml(10).text_size(12).text_color(t.muted).cursor_pointer()
            .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.refreshWins(cx)).child("Refresh now"))))
        .when(wins.length === 0, (el) => el.child(div().text_size(13).text_color(t.dim)
          .child(vis.allDismissed ? "You've dismissed every pick. Finding more…" : "No picks yet. They arrive at 8:45 am on the next weekday, or press Refresh now.")))
        // After a dismiss: undo, and how many picks are left behind these.
        .when(Boolean(this.lastDismissed) || (wins.length > 0 && vis.spares === 0), (el) => el.child(h_flex().gap(10).items_center()
          .text_size(12).text_color(t.dim)
          .when(Boolean(this.lastDismissed), (e) => e.child(div().child(`Dismissed ${this.lastDismissed}.`))
            .child(div().id("wins-undo").text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => this.undoDismiss(cx)).child("Undo")))
          .when(vis.spares === 0 && wins.length > 0, (e) => e.child(div().child(`${this.lastDismissed ? "· " : ""}No more spares: Refresh now finds new picks.`)))))
        .children(rows.map((r) => h_flex().items_stretch().gap(12).children([...r.map((w) => this.winCard(t, w, view)),
          ...Array.from({ length: 3 - r.length }, () => div().flex_1())]))))
      .when(Boolean(p), (el) => el.child(this.doneThisWeek(t, p)));
  }

  // ---------- Tickets board ----------

  // Linear-style priority: urgent is a filled "!", then 3/2/1 lit bars; none is three dim bars.
  priorityMark(t, x) {
    if (x.priority === 1) return div().flex_none().w(14).h(14).rounded(3).bg(SIGNAL).flex().items_center().justify_center()
      .child(div().text_size(10).font_weight(700).text_color(t.canvas).child("!"));
    const lit = { 2: 3, 3: 2, 4: 1 }[x.priority] ?? 0;
    return h_flex().flex_none().gap(2).items_end().h(12).tooltip(x.priorityLabel)
      .children([5, 8, 11].map((h, i) => div().w(3).h(h).rounded(1).bg(i < lit ? t.muted : t.input)));
  }

  // Herdr's side of a Linear ticket that already has a space: phase and who it's waiting on.
  herdrLine(t, x, view) {
    const c = view.cards.find((k) => k.ticket === x.id);
    if (!c) return null;
    let color = t.muted;
    let text = `${phaseLabel(c.phase)} · ${c.claude.text}`;
    if (c.status === "needs" || c.status === "stopped") { color = SIGNAL; text = `${phaseLabel(c.phase)} · needs you`; }
    return h_flex().gap(6).items_center().min_w(0)
      .child(div().flex_none().w(6).h(6).rounded(6).bg(color))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(color).child(text));
  }

  ticketCard(t, x, view) {
    let action = "Start";
    if (x.spaceId) action = "Open";
    if (this.starting[x.id]) action = "Starting…";
    const busy = Boolean(this.starting[x.id]);
    const meta = [x.project, x.cycle ? `Cycle ${x.cycle}` : null].filter(Boolean);
    const herdr = this.herdrLine(t, x, view);
    return v_flex().id(`card-${x.id}`).w_full().h(this.confirming === x.id ? 196 : 154).p(14).gap(6).rounded(10).bg(t.surface).border_1()
      .border_color(x.spaceId ? t.input : t.border).hover((s) => s.border_color(t.input))
      .child(h_flex().gap(8).items_center()
        .child(div().font_family(MONO).text_size(11.5).text_color(t.dim).child(x.id))
        .child(div().flex_1())
        .child(this.priorityMark(t, x)))
      .child(div().flex_none().w_full().h(42).overflow_hidden().whitespace_normal().text_size(13.5).text_color(t.foreground).child(x.title))
      .child(h_flex().gap(8).items_center().min_w(0).text_size(11.5).text_color(t.dim)
        .when(meta.length > 0, (el) => el.child(div().flex_none().child(meta.join(" · "))))
        .children((x.labels ?? []).slice(0, 2).map((l) => h_flex().flex_none().gap(4).items_center()
          .child(div().w(7).h(7).rounded(7).bg(l.color)).child(div().child(l.name))))
        .child(div().flex_1())
        .child(div().flex_none().font_family(MONO).text_size(11).child(agoText(x.updatedAt).replace(" ago", ""))))
      .child(div().flex_1())
      .when(this.confirming === x.id, (el) => el.child(this.confirmRow(t, x)))
      .when(this.confirming !== x.id, (el) => el.child(h_flex().gap(10).items_center()
        .child(div().flex_1().min_w(0).when(Boolean(herdr), (el) => el.child(herdr)))
        .child(div().id(`lin-open-${x.id}`).flex_none().text_size(11.5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).on_click(() => exec("open", [x.url])).child("Linear ↗"))
        .child(div().id(`lin-go-${x.id}`).flex_none().px(12).h(24).rounded(6).flex().items_center().text_size(12).font_weight(500)
          .when(action === "Start", (el) => el.bg(t.foreground).text_color(t.canvas))
          .when(action !== "Start", (el) => el.border_1().border_color(t.input).text_color(t.foreground))
          .when(!busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
            if (x.spaceId) { setShared("duo.page", "home"); run("space.select", { id: x.spaceId }); }
            else this.askToStart(x.id, cx);
          }))
          .child(action))));
  }

  // Start is real work: Linear changes and agents start. The first click only asks.
  askToStart(id, cx) {
    this.confirming = id;
    cx.notify();
    cx.timer.after(10000, (cx) => {
      if (this.confirming === id) { this.confirming = null; cx.notify(); }
    });
  }

  confirmRow(t, x) {
    let what = "Moves it to In Progress in Linear, then starts Claude and ChatGPT.";
    if (x.stateType === "started") what = `Starts Claude and ChatGPT. Linear stays ${x.state}.`;
    // Message on its own line, buttons under it: fits narrow cards without overlapping.
    return v_flex().gap(8)
      .child(div().w_full().text_size(11.5).text_color(SIGNAL).whitespace_normal().child(what))
      .child(h_flex().gap(10).items_center().justify_end()
      .child(div().id(`lin-cancel-${x.id}`).flex_none().text_size(12).text_color(t.muted).cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.confirming = null; cx.notify(); }).child("Cancel"))
      .child(div().id(`lin-confirm-${x.id}`).flex_none().px(12).h(24).rounded(6).flex().items_center().bg(SIGNAL)
        .text_size(12).font_weight(600).text_color(t.canvas).cursor_pointer().hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => { this.confirming = null; this.startTicket(x.id, cx); }).child("Start work")));
  }

  board(t, view) {
    const rows = myTickets(this.linear.list, spaces());
    const all = [...rows.open, ...rows.backlog];
    const order = ["Backlog", "Todo", "In Progress", "In Review"];
    const names = [...new Set([...order.filter((n) => all.some((x) => x.state === n)), ...all.map((x) => x.state)])];
    const running = all.filter((x) => x.spaceId).length;
    const urgent = all.filter((x) => x.priority === 1).length;
    const sub = [`${plural(rows.open.length, "open ticket")}`, `${rows.backlog.length} in backlog`];
    if (running > 0) sub.push(`${running} running in Herdr`);
    if (urgent > 0) sub.push(`${urgent} urgent`);
    const column = (name) => {
      const items = all.filter((x) => x.state === name);
      return v_flex().flex_1().min_w(0).gap(8)
        .child(h_flex().h(28).gap(8).items_center()
          .child(div().text_size(12.5).font_weight(500).text_color(name === "Backlog" ? t.muted : t.foreground).child(name))
          .child(div().font_family(MONO).text_size(11.5).text_color(t.dim).child(String(items.length))))
        .children(items.map((x) => this.ticketCard(t, x, view)));
    };
    let body = h_flex().items_start().gap(14).children(names.map(column));
    if (this.linear.list === null) body = div().text_size(13).text_color(t.dim).child(this.linear.error ?? "Loading your tickets from Linear…");
    return v_flex().id("tickets-page").size_full().overflow_y_scroll().px(PAD_X).pt(24).pb(24).gap(22)
      .child(h_flex().items_end().gap(16)
        .child(v_flex()
          .child(div().font_family(MONO).text_size(11).text_color(t.dim).child(metaLine()))
          .child(div().mt(10).text_size(28).font_weight(500).text_color(t.foreground).child("My tickets"))
          .when(this.linear.list !== null, (el) => el.child(div().mt(8).text_size(13).text_color(t.muted).child(sub.join(" · ")))))
        .child(div().flex_1())
        .when(Boolean(this.linear.error) && this.linear.list !== null, (el) => el.child(div().text_size(12).text_color(SIGNAL).child(this.linear.error)))
        .child(div().id("lin-refresh").text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => cx.spawn(async (cx) => this.loadLinear(cx))).child("Refresh")))
      .child(body);
  }

  homePage(t, view, details) {
    const summary = homeSummary(details, new Date());
    const decisionCards = view.cards.filter((c) => details[c.ticket]?.decision);
    const sub = [];
    if (summary.heldMinutes > 0) sub.push(`Agents held up for ${duration(summary.heldMinutes)}.`);
    const running = view.cards.filter((c) => c.status === "working").map((c) => c.ticket);
    if (running.length === 1) sub.push(`${running[0]} is working on its own.`);
    if (running.length > 1) sub.push(`${running.join(", ")} are working on their own.`);
    if (summary.approvedToday > 0) sub.push(`ChatGPT approved ${plural(summary.approvedToday, "gate")} for you today.`);
    return v_flex().id("home").size_full().overflow_y_scroll().px(PAD_X).pt(24).pb(12).gap(24)
      .child(v_flex()
        .child(div().font_family(MONO).text_size(11).text_color(t.dim).child(metaLine()))
        .child(div().mt(10).text_size(28).font_weight(500).text_color(t.foreground).child(homeHeadline(decisionCards.length, view.cards.length > 0)))
        .when(sub.length > 0, (el) => el.child(div().mt(8).text_size(13).text_color(t.muted).child(sub.join(" ")))))
      .when(decisionCards.length > 0, (el) => el.child(h_flex().items_stretch().gap(12)
        .children(decisionCards.slice(0, 3).map((c) => this.decision(t, c, details[c.ticket].decision)))))
      .when(view.cards.length > 0, (el) => el.child(this.timeline(t, view.cards)))
      .when(view.cards.length === 0, (el) => el.child(div().text_size(13).text_color(t.dim).child("Start one from Tickets, or type duo <ID> in the terminal below.")));
  }

  // ---------- Ticket cockpit ----------

  stepper(t, steps) {
    return h_flex().gap(6).children(steps.map((s) => {
      let bar = t.input;
      let label = t.dim;
      if (s.state === "done") bar = t.muted;
      if (s.state === "now") { bar = t.foreground; label = t.foreground; }
      return v_flex().flex_1().min_w(0).gap(6)
        .child(div().h(2).bg(bar))
        .child(h_flex().gap(5).items_center()
          .child(div().font_family(MONO).text_size(10).text_color(label).child(s.name))
          .when(Boolean(s.by), (el) => el.child(gateDot(t, s.by, 6))));
    }));
  }

  criterion(t, c, i) {
    let mark = "○";
    let markColor = t.dim;
    if (c.state === "done") { mark = "●"; markColor = t.muted; }
    if (c.state === "now") { mark = "◐"; markColor = t.foreground; }
    let right = c.note ?? "";
    if (c.state === "now") right = "now";
    return h_flex().gap(10).items_start().py(5).when(i > 0, (el) => el.border_t_1().border_color(t.border))
      .child(div().flex_none().w(10).text_size(10).text_color(markColor).child(mark))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(c.state === "done" ? t.muted : t.foreground).child(c.text))
      .child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(right));
  }

  criteriaList(t, d) {
    if (d.criteria.length === 0) return div().text_size(12.5).text_color(t.dim).child("Claude lists the ticket's done-means here at intake.");
    return v_flex().children(d.criteria.slice(0, 6).map((c, i) => this.criterion(t, c, i)));
  }

  // Where a ticket's time went: a bar of phases (width = minutes), with time waiting on you in amber.
  timingBar(t, timing, ticket) {
    const total = timing.phases.reduce((n, p) => n + p.min, 0) || 1;
    const W = 320;
    const tones = [t.muted, t.dim, t.input];
    const phases = timing.phases.map((p) => `${p.name} ${p.min}m`).join(" · ");
    return v_flex().mt(6).gap(4)
      .child(h_flex().w(W).h(5).rounded(3).overflow_hidden().gap(1)
        .children(timing.phases.map((p, i) => div().id(`tb-${ticket}-${i}`).h_full().w(Math.max(3, Math.round((W * p.min) / total)))
          .bg(tones[i % tones.length]).tooltip(`${p.name}: ${p.min} min`))))
      .child(h_flex().gap(8).items_center().font_family(MONO).text_size(11)
        .when(Boolean(timing.size), (el) => el.child(div().text_color(t.muted).child(timing.size)))
        .child(div().min_w(0).truncate().text_color(t.dim).child(phases))
        .when(timing.waitingMin > 0, (el) => el.child(div().flex_none().text_color(SIGNAL).child(`· waiting on you ${timing.waitingMin}m`))));
  }

  // The pull requests behind the week's count, newest first.
  doneThisWeek(t, p) {
    const items = p.doneThisWeek ?? [];
    return v_flex().gap(12)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(15).font_weight(500).text_color(t.foreground).child("Merged this week"))
        .child(div().text_size(12).text_color(t.dim).child(`· ${p.done} of ${p.goal} pull requests merged since Monday`)))
      .when(items.length === 0, (el) => el.child(div().text_size(13).text_color(t.dim).child("Nothing merged yet this week.")))
      .when(items.length > 0, (el) => el.child(v_flex().rounded(12).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
        .children(items.map((x, i) => h_flex().id(`done-${x.id}`).gap(14).items_center().px(16).py(10)
          .when(i > 0, (e) => e.border_t_1().border_color(t.border))
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => { if (x.url) exec("open", [x.url]); })
          .child(div().flex_none().w(14).text_size(12).text_color("#3fbf7a").child("✓"))
          .child(div().flex_none().w(34).text_size(12).text_color(t.dim).child(x.day))
          .child(div().flex_none().w(84).font_family(MONO).text_size(11.5).text_color(t.muted).child(x.id))
          .child(div().flex_none().w(84).font_family(MONO).text_size(11.5).text_color(t.muted).child(x.ticket ?? "no ticket"))
          .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(x.title ?? ""))
          .child(div().flex_none().text_size(12).text_color(t.dim).child("PR ↗"))))));
  }

  madeList(t, d) {
    if (d.madeForYou.length === 0) return div().text_size(12.5).text_color(t.dim).child("None yet.");
    // Each reason is one line; click (or hover) to read it in full.
    this.openMade = this.openMade ?? new Set();
    return v_flex().children(d.madeForYou.slice(0, 5).map((m, i) => {
      const key = `${m.name}|${m.at}`;
      const open = this.openMade.has(key);
      return h_flex().id(`made-${i}-${m.at}`).gap(10).items_start().py(5).cursor_pointer()
        .when(i > 0, (el) => el.border_t_1().border_color(t.border))
        .hover((s) => s.bg(t.hover)).tooltip(open ? "Click to collapse" : m.reason ?? "")
        .on_click((_e, cx) => { if (open) this.openMade.delete(key); else this.openMade.add(key); cx.notify(); })
        .child(div().flex_none().w(90).text_size(12.5).text_color(t.foreground).child(m.name))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted)
          .when(open, (el) => el.whitespace_normal())
          .when(!open, (el) => el.truncate())
          .child(m.reason ?? ""))
        .child(div().flex_none().font_family(MONO).text_size(10.5).text_color(t.dim).child(`${m.ago} ${open ? "▾" : "▸"}`));
    }));
  }


  // Linear's side of the ticket: status · priority · assignee · latest comment, and a link.
  linearLine(t, ticket) {
    const x = this.issues[ticket];
    if (!x) return div().mt(4).text_size(12).text_color(t.dim).child("Not in Linear");
    const parts = [x.state, x.priorityLabel, x.assignee ?? "unassigned"].filter(Boolean);
    let comment = "no comments";
    if (x.comment) comment = `${x.comment.author}, ${agoText(x.comment.at)}: “${x.comment.body}”`;
    return h_flex().mt(4).gap(10).items_center().min_w(0)
      .child(div().flex_none().text_size(12).text_color(t.dim).child("Linear"))
      .child(div().flex_none().text_size(12).text_color(t.muted).child(parts.join(" · ")))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(comment))
      .child(div().id(`lin-page-${ticket}`).flex_none().text_size(12).text_color(t.muted).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).on_click(() => exec("open", [x.url])).child("Open in Linear ↗"));
  }

  cockpit(t, card, d) {
    const g = this.git[card.ticket];
    const col = (title, body) => v_flex().flex_1().min_w(0).h_full().gap(8).pl(24).border_l_1().border_color(t.border)
      .child(div().text_size(11).text_color(t.dim).child(title))
      .child(div().id(`col-${title.length}`).flex_1().min_h(0).overflow_y_scroll().child(body));
    const branch = spaces().find((s) => s.id === card.spaceId)?.branch;
    const stat = (label, value) => v_flex().gap(3).child(div().text_size(11).text_color(t.dim).child(label)).child(value);
    let change = div().font_family(MONO).text_size(12.5).text_color(t.dim).child("none yet");
    if (g) change = div().font_family(MONO).text_size(12.5).text_color(t.foreground).child(`+${g.added} −${g.removed}  ${plural(g.files, "file")}`);
    const attention = Boolean(d.decision) || card.status === "stopped";
    return h_flex().id(`cockpit-${card.ticket}`).flex_1().items_start().pt(14).border_t_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0).pr(24)
        .child(div().font_family(MONO).text_size(11).text_color(t.dim).truncate()
          .child([card.ticket, phaseLabel(card.phase), card.repo, branch].filter(Boolean).join("  ·  ")))
        .child(div().mt(6).text_size(20).font_weight(500).text_color(t.foreground).truncate().child(card.title || card.ticket))
        .child(div().mt(4).text_size(12.5).text_color(attention ? SIGNAL : t.muted).truncate().child(cockpitLine(card, d)))
        .when(Boolean(d.timing), (el) => el.child(this.timingBar(t, d.timing, card.ticket)))
        .child(this.linearLine(t, card.ticket))
        .child(div().mt(16).child(this.stepper(t, d.steps)))
        .child(h_flex().mt(16).gap(28)
          .child(stat("Change", change))
          .child(stat("Commits", div().font_family(MONO).text_size(12.5).text_color(t.foreground).child(String(g?.commits ?? 0))))
          .when(Boolean(this.prs[card.ticket]), (el) => el.child(stat("Pull request", div().id(`pr-${card.ticket}`).text_size(12.5)
            .text_color(prColor(t, this.prs[card.ticket].tone)).cursor_pointer()
            .on_click(() => { if (this.prs[card.ticket].url) exec("open", [this.prs[card.ticket].url]); })
            .child(this.prs[card.ticket].text.replace(/^PR /, "")))))
          .when(Boolean(d.tests), (el) => el.child(stat("Tests", div().font_family(MONO).text_size(12.5).text_color(t.foreground)
            .child(`${d.tests.pass}/${d.tests.total}`))))
          .child(stat("Claude", div().text_size(12.5).text_color(t.muted).max_w(240).truncate().child(card.claude.text)))))
      .child(col("Done means", this.criteriaList(t, d)))
      .child(col("Decided for you by ChatGPT", this.madeList(t, d)));
  }

  render() {
    const t = theme();
    const now = new Date();
    const view = dashboard({ spaces: spaces(), agents: agents(), terminals: terminals(), boards: this.boards }, now);
    if (this.part === "side") {
      const waits = new Map();
      for (const a of view.attention) {
        const c = view.cards.find((x) => x.ticket === a.ticket);
        const t0 = typeof a.at === "number" ? a.at : Date.parse(a.at ?? "");
        if (c && !Number.isNaN(t0)) waits.set(c.spaceId, Math.max(0, Math.floor((now.getTime() - t0) / 60000)));
      }
      return renderSide(t, view, waits, this);
    }
    const details = {};
    for (const c of view.cards) {
      try {
        details[c.ticket] = ticketDetail(this.boards[c.ticket], now);
      } catch {
        details[c.ticket] = ticketDetail(null, now);
      }
      // The sidebar counts every ticket that needs you; Home and the strip show the same set.
      if (!details[c.ticket].decision && (c.status === "needs" || c.status === "stopped")) {
        const a = view.attention.find((x) => x.ticket === c.ticket);
        details[c.ticket].decision = { question: c.claude.text, options: [], why: null, at: a?.at ?? null, ago: a?.ago ?? "" };
      }
    }
    this.details = details;
    this.toastNew(view);
    const active = spaces().find((s) => s.active);
    const card = view.cards.find((c) => c.spaceId === active?.id);
    let shape = "strip";
    if (card) shape = "ticket";
    if (active && active.id === homeSpaceOf(spaces())?.id) shape = "home";

    const root = div().id("today").relative().size_full().overflow_hidden().bg(t.canvas)
      // Sizes arrive in window pixels: divide by the zoom to get the pixels this page is written in.
      .on_size_change((size, cx) => {
        const width = size.width / (settings().zoom || 1);
        if (Math.abs(width - this.width) > 8) { this.width = width; cx.notify(); }
      });

    if (shape === "home" && shared("duo.page") === "progress") {
      this.applyShape("progress", "full");
      return root.child(this.progressPage(t, view));
    }
    if (shape === "home" && shared("duo.page") === "tickets") {
      this.applyShape("tickets", "full");
      return root.child(this.board(t, view));
    }
    if (shape === "home") {
      // As tall as the dashboard needs (it scrolls past that), leaving the rest to the terminal.
      const decisions = view.cards.some((c) => details[c.ticket]?.decision);
      let px = 150;
      if (decisions) px += 190;
      if (view.cards.length > 0) px += 96 + 64 * view.cards.length;
      this.applyShape("home", Math.min(px, 620));
      return root.child(this.homePage(t, view, details));
    }
    const queue = this.queue(t, view, details);
    if (shape === "ticket") {
      this.applyShape("ticket", COCKPIT_H + STRIP_H);
      return root.child(v_flex().size_full().px(PAD_X - 12).pt(8).pb(10)
        .child(queue)
        .child(this.cockpit(t, card, details[card.ticket])));
    }
    this.applyShape("strip", STRIP_H + 4);
    return root.child(v_flex().size_full().px(PAD_X - 12).pt(8).child(queue));
  }
}
