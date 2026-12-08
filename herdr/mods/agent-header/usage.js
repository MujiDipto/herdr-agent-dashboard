// Pure readers for the agent-header: model name and usage meters.
// Claude: the status line's cached input (~/.herdr/usage/claude/<session>.json).
// Codex: the tail of the session's rollout file (found via lsof on the terminal's pid).
// A meter whose source is missing is left out; data older than 6 hours is ignored.

const STALE_S = 6 * 3600;

/** "warn" past 60%, "danger" past 85%. */
export function meterTone(pct) {
  if (pct > 85) return "danger";
  if (pct > 60) return "warn";
  return "normal";
}

/** "gpt-6.2-astra" -> "GPT-6.2-Astra"; adds " · <effort>" when given. */
export function modelLabel(slug, effort) {
  const parts = String(slug ?? "").split("-").filter(Boolean);
  const words = parts.map((p, i) => {
    if (i === 0 && p.toLowerCase() === "gpt") return "GPT";
    if (/^[0-9.]+$/.test(p)) return p;
    return p.charAt(0).toUpperCase() + p.slice(1);
  });
  const name = words.join("-");
  if (effort) return `${name} · ${effort}`;
  return name;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function meter(key, pct, resetsAt) {
  return { key, pct: Math.round(pct), resetsAt: resetsAt ?? null };
}

// A limit whose window has already reset no longer means anything: leave it out.
function current(m, now) {
  return m.resetsAt === null || m.resetsAt * 1000 > now.getTime();
}

/** The status line records its Claude process ids; a terminal's pid picks its cache exactly. */
export function cacheMatchesPid(cacheText, pid) {
  const c = parseJson(cacheText ?? "");
  return Boolean(c && Array.isArray(c.pids) && c.pids.includes(pid));
}

/** claudeUsage(cacheText, now) -> { model, meters } | null */
export function claudeUsage(cacheText, now) {
  if (!cacheText) return null;
  const c = parseJson(cacheText);
  if (!c) return null;
  if (typeof c.cached_at === "number" && now.getTime() / 1000 - c.cached_at > STALE_S) return null;
  const meters = [];
  const rl = c.rate_limits ?? {};
  if (typeof rl.five_hour?.used_percentage === "number") meters.push(meter("5h", rl.five_hour.used_percentage, rl.five_hour.resets_at));
  if (typeof rl.seven_day?.used_percentage === "number") meters.push(meter("week", rl.seven_day.used_percentage, rl.seven_day.resets_at));
  if (typeof c.context_window?.used_percentage === "number") meters.push(meter("ctx", c.context_window.used_percentage, null));
  return { model: c.model?.display_name ?? "Claude", meters: meters.filter((m) => current(m, now)) };
}

// Codex windows: 300 minutes is the 5-hour limit, 10080 the weekly one.
function windowKey(minutes) {
  if (minutes === 300) return "5h";
  if (minutes === 10080) return "week";
  return null;
}

/** codexUsage(rolloutTail, now) -> { model, meters } | null */
export function codexUsage(tail, now) {
  if (!tail) return null;
  let model = null;
  let effort = null;
  let last = null;
  for (const line of tail.split("\n")) {
    const e = parseJson(line);
    if (!e) continue;
    if (e.type === "turn_context" && e.payload?.model) {
      model = e.payload.model;
      effort = e.payload.effort ?? null;
    }
    if (e.payload?.type === "token_count") last = e;
  }
  if (!model && !last) return null;
  const meters = [];
  const fresh = last && now.getTime() - Date.parse(last.timestamp) <= STALE_S * 1000;
  if (fresh) {
    const rl = last.payload.rate_limits ?? {};
    const windows = [rl.primary, rl.secondary].filter(Boolean)
      .map((w) => ({ key: windowKey(w.window_minutes), w }))
      .filter((x) => x.key)
      .sort((a, b) => a.w.window_minutes - b.w.window_minutes);
    for (const { key, w } of windows) meters.push(meter(key, w.used_percent, w.resets_at));
    const info = last.payload.info;
    if (info?.last_token_usage?.total_tokens && info?.model_context_window) {
      meters.push(meter("ctx", (100 * info.last_token_usage.total_tokens) / info.model_context_window, null));
    }
  }
  let label = null;
  if (model) label = modelLabel(model, effort);
  return { model: label, meters: meters.filter((m) => current(m, now)) };
}

/** The shared context map after one terminal's reading: only live terminals are kept. */
export function nextCtxMap(map, address, pct, live) {
  const next = {};
  for (const [a, v] of Object.entries(map ?? {})) if (live.has(a) && typeof v === "number") next[a] = v;
  if (typeof pct === "number") next[address] = pct;
  else delete next[address];
  return next;
}
