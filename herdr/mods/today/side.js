// The sidebar's lists for the Today layout (the today mod with props {part: "side"}).
// Home, then one compact block per ticket, grouped Needs you / Running / Other:
//   ● TEST-3                       44m     status dot, ticket, wait time (or phase)
//     [Claude][Codex]  Choose where…        the agents' own icons, then the one line that matters
// Plan usage sits once at the bottom. Folded to a rail (the sidebar button): Home and ticket numbers.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, home as homeDir, run, setShared, settings, shared, spaces } from "herdr";
import { sidebarGroups, homeSpaceOf } from "./pages.js";

const MONO = "Geist Mono";
const SIGNAL = "#ff7a3d";
const RAIL_BELOW = 120;

// Home is the plain terminal's space with the dashboard above it; if that space is gone, make one.
export function goHome() {
  setShared("duo.page", "home");
  showHomeSpace();
}

// Progress: the weekly goal and today's quick wins, a page in the same place as Home.
export function goProgress() {
  setShared("duo.page", "progress");
  showHomeSpace();
}

// Tickets: your Linear tickets, a page of its own in the same place as Home.
export function goTickets() {
  setShared("duo.page", "tickets");
  showHomeSpace();
}

function showHomeSpace() {
  const h = homeSpaceOf(spaces());
  if (h) run("space.select", { id: h.id });
  else run("space.new", { name: "Home", folder: `${homeDir()}/Developer/work`, focus: true });
}

function openSpace(spaceId) {
  setShared("duo.page", "home");
  run("space.select", { id: spaceId });
}

const waiting = (s) => s === "needs" || s === "stopped";

function icon(name, size, color) {
  return svg(name).size(size).flex_none().text_color(color);
}

// An agent's own program icon (Claude's, Codex's), as Herdr's agent list draws it.
function programIcon(t, agent, size) {
  const p = agent?.program;
  if (!p?.icon) return null;
  if (p.tint) return svg(p.icon).size(size).flex_none().text_color(t.muted);
  return image(p.icon).size(size).flex_none();
}

function statusDot(t, status) {
  const dot = div().flex_none().w(7).h(7).rounded(7);
  if (waiting(status)) return dot.bg(SIGNAL);
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(10).flex_none().text_color(t.muted).spin(900);
  if (status === "done") return dot.bg(t.dim);
  return dot.border_1().border_color(t.dim);
}

// The one line that matters for a ticket right now.
function summary(e) {
  if (e.status === "stopped") return "Stopped by ChatGPT";
  if (e.status === "needs") return e.claude.text;
  const pr = shared("duo.pr")?.[e.ticket];
  if (pr) return pr.text;
  if (e.claude.tone === "working") return e.claude.text;
  return `ChatGPT: ${e.chatgpt.text.charAt(0).toLowerCase()}${e.chatgpt.text.slice(1)}`;
}

const ICON_W = 16;
const RIGHT_W = 52;

function rightCell(text, color) {
  // Words get a pill sized to the text, on one line; counts keep the fixed column.
  if (/[a-z]{3,}/i.test(text)) {
    return div().flex_none().px(6).h(18).rounded(5).flex().items_center().bg(`${color}22`)
      .whitespace_nowrap().text_size(11).font_weight(500).text_color(color).child(text);
  }
  return div().flex_none().w(RIGHT_W).text_right().font_family(MONO).text_size(11).text_color(color).child(text);
}

// A section heading drawn on the same grid as Home and Tickets, so the counts line up.
function sectionHead(t, iconName, label, count, color) {
  return h_flex().mx(8).mt(14).h(30).px(10).gap(10).items_center()
    .child(h_flex().w(ICON_W).flex_none().justify_center().child(icon(iconName, 14, color)))
    .child(div().flex_1().min_w(0).text_size(13).text_color(t.muted).child(label))
    .child(rightCell(String(count), color));
}

function ticketBlock(t, e, home) {
  const selected = e.active && !home;
  const mine = agents().filter((a) => a.space === e.spaceId);
  const icons = ["claude-code", "codex"].map((app) => programIcon(t, mine.find((a) => a.app === app), 13)).filter(Boolean);
  let right = t.dim;
  if (waiting(e.status)) right = SIGNAL;
  return v_flex().id(`side-${e.ticket}`).mx(8).px(10).py(6).gap(2).rounded(8).cursor_pointer()
    .when(selected, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .on_click(() => openSpace(e.spaceId))
    .child(h_flex().h(18).gap(10).items_center()
      .child(h_flex().w(ICON_W).flex_none().justify_center().child(statusDot(t, e.status)))
      .child(div().flex_1().min_w(0).truncate().font_family(MONO).text_size(12.5).text_color(t.foreground).child(e.ticket))
      .child(rightCell(e.right, right)))
    .child(h_flex().h(18).gap(8).items_center()
      .child(div().w(ICON_W + 2).flex_none())
      .when(icons.length > 0, (el) => el.child(h_flex().flex_none().gap(3).items_center().children(icons)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(summary(e))));
}

function plainRow(t, id, iconName, text, active, onClick, count, countColor) {
  return h_flex().id(id).mx(8).h(30).px(10).gap(10).items_center().rounded(8).cursor_pointer()
    .when(active, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover)).on_click(onClick)
    .child(h_flex().w(ICON_W).flex_none().justify_center().child(icon(iconName, 14, active ? t.foreground : t.muted)))
    .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(active ? t.foreground : t.muted).child(text))
    .when(count !== undefined && count !== null, (el) => el.child(rightCell(String(count), countColor ?? t.dim)));
}

function usageLine(t, letter, usage) {
  const fresh = usage && Date.now() - (usage.at ?? 0) < 6 * 3600 * 1000;
  const parts = ((fresh && usage.meters) || []).map((m) => `${m.key === "week" ? "week" : m.key} ${m.pct}%`);
  if (parts.length === 0) parts.push("idle");
  return h_flex().gap(8).text_size(11.5).text_color(t.dim)
    .child(div().w(56).flex_none().text_color(t.muted).child(letter)).child(div().font_family(MONO).text_size(11).child(parts.join("  ·  ")));
}

function rail(t, groups, home, needs, onTickets, onProgress) {
  const cell = (id, child, on, signal, onClick, tip) => h_flex().id(id).w_full().h(36).justify_center().items_center()
    .child(h_flex().relative().w(34).h(30).rounded(8).justify_center().items_center().cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).tooltip(tip).on_click(onClick)
      .child(child)
      .when(signal, (el) => el.child(div().absolute().top(5).right(5).w(6).h(6).rounded(6).bg(SIGNAL))));
  const tickets = groups.flatMap((g) => g.tickets).filter((e) => e.status !== "other");
  return v_flex().size_full().bg(t.chrome).pt(6)
    .child(cell("rail-home", icon("mods/today/home.svg", 15, home ? t.foreground : t.muted), home, needs > 0, goHome, "Home"))
    .child(cell("rail-progress", icon("mods/today/progress.svg", 15, onProgress ? t.foreground : t.muted), onProgress, false, goProgress, "Progress"))
    .child(cell("rail-tickets", icon("mods/workspace-chrome/layers.svg", 15, onTickets ? t.foreground : t.muted), onTickets, false, goTickets, "Tickets"))
    .child(div().h(1).mx(14).my(6).bg(t.border))
    .children(tickets.map((e) => cell(`rail-${e.ticket}`,
      div().font_family(MONO).text_size(12).text_color(e.active && !home ? t.foreground : t.muted).child(e.ticket.split("-")[1] ?? e.ticket),
      e.active && !home, waiting(e.status), () => openSpace(e.spaceId), e.ticket)));
}

/** The whole sidebar list. `waits`: space id -> minutes waiting on the user; `mod`: the view (remembers width). */
export function renderSide(t, dash, waits, mod) {
  const homeSpace = homeSpaceOf(spaces());
  const groups = sidebarGroups(dash, spaces().filter((s) => s.id !== homeSpace?.id), waits);
  const onHome = Boolean(homeSpace?.active);
  const ticketsPage = onHome && shared("duo.page") === "tickets";
  const progressPage = onHome && shared("duo.page") === "progress";
  const home = onHome && !ticketsPage && !progressPage;
  const needs = dash.cards.filter((c) => waiting(c.status)).length;
  const root = div().id("side").size_full().bg(t.chrome)
    .on_size_change((size, cx) => {
      const narrow = size.width / (settings().zoom || 1) < RAIL_BELOW;
      if (narrow !== mod.narrow) { mod.narrow = narrow; cx.notify(); }
    });
  if (mod.narrow) return root.child(rail(t, groups, home, needs, ticketsPage, progressPage));

  // Home's count is what needs you (signal colour); Tickets' is your open Linear tickets.
  const homeRow = plainRow(t, "side-home", "mods/today/home.svg", "Home", home, goHome, needs > 0 ? needs : null, SIGNAL);
  const sections = groups.map((g) => {
    let iconName = "mods/workspace-chrome/git-branch.svg";
    let color = t.dim;
    if (g.label === "Needs you") { iconName = "mods/workspace-chrome/clock.svg"; color = SIGNAL; }
    if (g.label === "Other") iconName = "mods/workspace-chrome/terminal.svg";
    const head = sectionHead(t, iconName, g.label, g.tickets.length, color);
    if (g.label === "Other") {
      return v_flex().child(head).children(g.tickets.map((e) => plainRow(t, `side-${e.spaceId}`, "mods/workspace-chrome/terminal.svg",
        e.ticket, e.active && !home, () => openSpace(e.spaceId))));
    }
    return v_flex().gap(1).child(head).children(g.tickets.map((e) => ticketBlock(t, e, home)));
  });
  const n = shared("duo.linear.open");
  const linearCount = typeof n === "number" ? n : null;
  const ticketsRow = plainRow(t, "side-tickets", "mods/workspace-chrome/layers.svg", "Tickets", ticketsPage, goTickets, linearCount, t.dim);
  const wk = shared("duo.week.done");
  const progressRow = plainRow(t, "side-progress", "mods/today/progress.svg", "Progress", progressPage, goProgress,
    typeof wk === "number" ? `${wk}/10` : null, t.dim);
  const list = v_flex().id("side-list").flex_1().min_h(0).overflow_y_scroll().pt(4)
    .child(homeRow)
    .child(ticketsRow)
    .child(progressRow)
    .children(sections)
    .child(div().mt(10).child(plainRow(t, "side-new", "mods/workspace-chrome/plus.svg", "New space", false, () => run("space.new"))));
  return root.child(v_flex().size_full()
    .child(list)
    .child(v_flex().flex_none().gap(4).px(18).py(12).border_t_1().border_color(t.border)
      .child(usageLine(t, "Claude", shared("duo.usage.claude-code")))
      .child(usageLine(t, "ChatGPT", shared("duo.usage.codex")))));
}
