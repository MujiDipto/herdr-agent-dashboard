// agent-header: the pane header in the Today layout. For Claude and Codex panes it shows the
// mark, name and its context meter; for anything else, the folder and branch. The plan meters
// (5h, week) are account-wide, so they go to the sidebar once: published as shared values
// "duo.usage.<app>", with each agent's context in the "duo.ctx" map (terminal -> %) for Home.
// Usage: Claude's status line caches its input in ~/.herdr/usage/claude/<session>.json;
// Codex keeps its session (rollout) file open, so lsof on the terminal's pid finds it.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, panes, terminals, theme, home, readTextFile, exec, hc, setShared, shared } from "herdr";
import { claudeUsage, codexUsage, meterTone, cacheMatchesPid, nextCtxMap } from "./usage.js";
import * as fs from "fs/promises";

const MARKS = {
  "claude-code": { letter: "C", bg: "#d97757", fg: "#1a0f0a", name: "Claude" },
  codex: { letter: "O", bg: "#10a37f", fg: "#04130e", name: "ChatGPT" },
};
const TONE_COLORS = { normal: "#9b958a", warn: "#e9a94b", danger: "#e9a94b" }; // Neutral: greys, one signal
const LABELS = { "5h": "5h", week: "Week", ctx: "Ctx" };
const MONO = "Geist Mono";
const REFRESH_MS = 30000;

// Herdr's JS engine ignores toLocale* options, so times are spelled out here: "6:30pm", "Wed 2am".
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function clock(d) {
  const h = d.getHours() % 12 || 12;
  const m = d.getMinutes();
  const suffix = d.getHours() < 12 ? "am" : "pm";
  if (m === 0) return `${h}${suffix}`;
  return `${h}:${String(m).padStart(2, "0")}${suffix}`;
}
function resetText(epochS) {
  if (!epochS) return "";
  const d = new Date(epochS * 1000);
  if (d.toDateString() === new Date().toDateString()) return `resets ${clock(d)}`;
  return `resets ${WEEKDAYS[d.getDay()]} ${clock(d)}`;
}

function sessionIdFromArgv(argv) {
  const i = (argv ?? []).indexOf("--session-id");
  if (i < 0) return null;
  return argv[i + 1] ?? null;
}

const pidCache = new Map(); // terminal address -> process id (fixed for the terminal's life)
const rolloutCache = new Map(); // codex pid -> its open session file

async function pidOf(address) {
  if (pidCache.has(address)) return pidCache.get(address);
  const got = await hc(["get", address, "--json"]).catch(() => null);
  let pid = null;
  try {
    pid = JSON.parse(got?.stdout || "{}").pid ?? null;
  } catch {
    pid = null;
  }
  if (pid) pidCache.set(address, pid);
  return pid;
}

// The status line records its Claude process ids in each cache, so the terminal's pid finds
// its own session exactly (also after /clear, and with two Claudes in one folder).
async function claudeCacheFor(term, pid) {
  const dir = `${home()}/.herdr/usage/claude`;
  // (No fs.stat: Herdr's engine lacks it. Read the caches and keep the newest match.)
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith(".json"));
  let best = null;
  let bestAt = -1;
  for (const n of names) {
    const text = await readTextFile(`${dir}/${n}`).catch(() => null);
    if (!pid || !cacheMatchesPid(text, pid)) continue;
    const at = JSON.parse(text).cached_at ?? 0;
    if (at > bestAt) { best = text; bestAt = at; }
  }
  if (best) return best;
  // Older caches without pids: duo's session id from the command line.
  const sid = sessionIdFromArgv(term?.argv);
  if (sid) return readTextFile(`${dir}/${sid}.json`).catch(() => null);
  return null;
}

async function codexTailFor(pid) {
  let path = rolloutCache.get(pid);
  if (!path) {
    const files = await exec("lsof", ["-p", String(pid), "-Fn"]).catch(() => null);
    path = (files?.stdout ?? "").split("\n").map((l) => l.slice(1)).find((p) => /\/sessions\/.*rollout-.*\.jsonl$/.test(p));
    if (!path) return null;
    rolloutCache.set(pid, path);
  }
  // The last 256 KB is plenty for the latest model and token_count events.
  const tail = await exec("tail", ["-c", "262144", path]).catch(() => null);
  return tail?.stdout ?? null;
}

// Plan meters for the sidebar and context for Home (setShared re-renders every mod: only on change,
// which refresh already guarantees).
function publish(app, address, usage) {
  const ctx = usage?.meters?.find((m) => m.key === "ctx");
  // One map for every terminal ("duo.ctx"), pruned to live terminals, so old entries don't pile up.
  const live = new Set(terminals().filter((x) => x.state === "live").map((x) => x.address));
  const before = shared("duo.ctx");
  const next = nextCtxMap(before, address, ctx ? ctx.pct : null, live);
  if (JSON.stringify(next) !== JSON.stringify(before ?? {})) setShared("duo.ctx", next);
  const plan = (usage?.meters ?? []).filter((m) => m.key !== "ctx");
  if (plan.length > 0) setShared(`duo.usage.${app}`, { meters: plan, at: Date.now() });
}

export default class AgentHeader extends View {
  init(_props, cx) {
    this.usage = null;
    this.usageKey = "null";
    this.refresh(cx);
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx));
  }

  info() {
    const p = props() ?? {};
    const pane = panes().find((x) => x.pane === p.pane) ?? null;
    const term = terminals().find((t) => t.address === (p.terminal ?? pane?.terminal)) ?? null;
    return { pane, term };
  }

  // Reads usage in a cx.spawn task (AGENTS.md: never keep a cx across an await) and redraws
  // only when the numbers changed. Plain terminals have nothing to read.
  refresh(cx) {
    const { pane, term } = this.info();
    const app = pane?.app;
    if (!term || (app !== "claude-code" && app !== "codex")) return;
    cx.spawn(async (cx) => {
      const pid = await pidOf(term.address);
      let usage = null;
      if (app === "claude-code") usage = claudeUsage(await claudeCacheFor(term, pid), new Date());
      if (app === "codex" && pid) usage = codexUsage(await codexTailFor(pid), new Date());
      // Long turns can push the model line out of the tail we read: keep the last name seen.
      if (usage?.model) this.lastModel = usage.model;
      else if (usage) usage = { ...usage, model: this.lastModel ?? null };
      const key = JSON.stringify(usage);
      if (key === this.usageKey) return;
      this.usageKey = key;
      this.usage = usage;
      publish(app, term.address, usage);
      cx.notify();
    });
  }

  meter(t, m) {
    const color = TONE_COLORS[meterTone(m.pct)];
    return div().id(`m-${m.key}`).flex_none().w(64).flex().flex_col().gap(3)
      .tooltip(resetText(m.resetsAt) || `${LABELS[m.key]} used`)
      .child(h_flex().justify_between()
        .child(div().font_family(MONO).text_size(9.5).text_color(t.dim).child(LABELS[m.key].toUpperCase()))
        .child(div().font_family(MONO).text_size(9.5).text_color(t.muted).child(`${m.pct}%`)))
      .child(div().h(3).w_full().rounded(3).bg(t.raised)
        .child(div().h_full().rounded(3).bg(color).w(Math.max(2, Math.round((64 * Math.min(m.pct, 100)) / 100)))));
  }

  render() {
    const t = theme();
    const { pane } = this.info();
    const mark = MARKS[pane?.app ?? ""];
    const row = h_flex().size_full().px(13).gap(8).items_center().bg(t.background);

    if (!mark) {
      const folder = (pane?.cwd ?? "").replace(home(), "~");
      // Plain terminals: the program name, its folder, and the git branch in a pill.
      return row
        .child(div().flex_none().w(10).font_family(MONO).text_size(11).text_color(t.dim).child("›"))
        .child(div().flex_none().text_size(12.5).text_color(t.foreground).child(pane?.program?.name ?? "Terminal"))
        .child(div().text_size(12.5).text_color(t.dim).truncate().child(folder))
        .child(div().flex_1())
        .when(Boolean(pane?.branch), (el) => el.child(div().flex_none().font_family(MONO).text_size(11).text_color(t.dim).child(pane.branch)));
    }

    const u = this.usage;
    return row
      .child(div().flex_none().w(10).font_family(MONO).text_size(11).text_color(t.dim).child(mark.letter))
      .child(div().flex_none().text_size(12.5).text_color(t.foreground).child(mark.name))
      // No model pill: both agents' own status lines already show the model.
      .child(div().flex_1())
      .child(h_flex().flex_none().gap(12).children((u?.meters ?? []).filter((m) => m.key === "ctx").map((m) => this.meter(t, m))));
  }
}
