// Run: node --test usage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeUsage, codexUsage, modelLabel, meterTone, cacheMatchesPid } from "./usage.js";

const now = new Date("2026-12-08T12:00:00Z");
const nowS = now.getTime() / 1000;
const claudeCache = (o = {}) => JSON.stringify({
  session_id: "s1", model: { display_name: "Opus 5.5" },
  rate_limits: { five_hour: { used_percentage: 34, resets_at: nowS + 3600 }, seven_day: { used_percentage: 61, resets_at: nowS + 86400 } },
  context_window: { used_percentage: 42 }, cached_at: nowS - 60, ...o });

test("claude: model and three meters", () => {
  const u = claudeUsage(claudeCache(), now);
  assert.equal(u.model, "Opus 5.5");
  assert.deepEqual(u.meters.map((m) => [m.key, m.pct]), [["5h", 34], ["week", 61], ["ctx", 42]]);
  assert.equal(u.meters[0].resetsAt, nowS + 3600);
});

test("claude: missing parts are left out, not zero", () => {
  const u = claudeUsage(claudeCache({ rate_limits: { seven_day: { used_percentage: 5 } }, context_window: undefined }), now);
  assert.deepEqual(u.meters.map((m) => m.key), ["week"]);
});

test("claude: null, bad JSON or older than 6h gives null", () => {
  assert.equal(claudeUsage(null, now), null);
  assert.equal(claudeUsage("{oops", now), null);
  assert.equal(claudeUsage(claudeCache({ cached_at: nowS - 7 * 3600 }), now), null);
});

const tc = (o) => JSON.stringify({ timestamp: "2026-12-08T11:59:00Z", type: "event_msg", payload: { type: "token_count", ...o } });
const ctxLine = JSON.stringify({ timestamp: "2026-12-08T11:58:00Z", type: "turn_context", payload: { model: "gpt-6.2-astra", effort: "max" } });

test("codex: weekly and context, no 5h when secondary is null", () => {
  const tail = [ctxLine, tc({ info: { last_token_usage: { total_tokens: 33777 }, model_context_window: 258400 },
    rate_limits: { primary: { used_percent: 23, window_minutes: 10080, resets_at: 1797307049 }, secondary: null } })].join("\n");
  const u = codexUsage(tail, now);
  assert.equal(u.model, "GPT-6.2-Astra · max");
  assert.deepEqual(u.meters.map((m) => [m.key, m.pct]), [["week", 23], ["ctx", 13]]);
});

test("codex: a 300-minute window is the 5h meter", () => {
  const tail = [ctxLine, tc({ rate_limits: { primary: { used_percent: 9, window_minutes: 300 }, secondary: { used_percent: 40, window_minutes: 10080 } } })].join("\n");
  assert.deepEqual(codexUsage(tail, now).meters.map((m) => [m.key, m.pct]), [["5h", 9], ["week", 40]]);
});

test("codex: no token_count yet gives model only; nothing gives null", () => {
  assert.deepEqual(codexUsage(ctxLine, now), { model: "GPT-6.2-Astra · max", meters: [] });
  assert.equal(codexUsage(null, now), null);
  assert.equal(codexUsage("", now), null);
});

test("codex: stale data (over 6h) drops the meters", () => {
  const old = JSON.stringify({ timestamp: "2026-12-08T04:00:00Z", type: "event_msg", payload: { type: "token_count", rate_limits: { primary: { used_percent: 5, window_minutes: 10080 } } } });
  assert.deepEqual(codexUsage([ctxLine, old].join("\n"), now).meters, []);
});

test("labels and tones", () => {
  assert.equal(modelLabel("gpt-6.2-astra", null), "GPT-6.2-Astra");
  assert.equal(meterTone(40), "normal");
  assert.equal(meterTone(61), "warn");
  assert.equal(meterTone(86), "danger");
});

test("a meter whose window has reset is dropped (no stale 92%)", () => {
  const past = nowS - 60;
  const u = claudeUsage(claudeCache({ rate_limits: { five_hour: { used_percentage: 92, resets_at: past }, seven_day: { used_percentage: 30, resets_at: nowS + 3600 } } }), now);
  assert.deepEqual(u.meters.map((m) => m.key), ["week", "ctx"]);
  const tail = [ctxLine, tc({ rate_limits: { primary: { used_percent: 50, window_minutes: 10080, resets_at: past } } })].join("\n");
  assert.deepEqual(codexUsage(tail, now).meters, []);
});

test("claude cache matches a terminal by process id", () => {
  assert.equal(cacheMatchesPid(claudeCache({ pids: [111, 222] }), 222), true);
  assert.equal(cacheMatchesPid(claudeCache({ pids: [111, 222] }), 333), false);
  assert.equal(cacheMatchesPid(claudeCache(), 111), false);
});

test("codex: a tail without turn_context gives no model name (the header keeps the last one)", () => {
  const tail = tc({ rate_limits: { primary: { used_percent: 4, window_minutes: 10080, resets_at: nowS + 3600 } } });
  const u = codexUsage(tail, now);
  assert.equal(u.model, null);
  assert.deepEqual(u.meters.map((m) => m.key), ["week"]);
});

import { nextCtxMap } from "./usage.js";
test("nextCtxMap: one shared map of context per terminal; closed terminals are dropped", () => {
  const live = new Set(["t1", "t2"]);
  assert.deepEqual(nextCtxMap({ t1: 10, t9: 50 }, "t2", 33, live), { t1: 10, t2: 33 });
  assert.deepEqual(nextCtxMap(null, "t1", null, live), {});
  assert.deepEqual(nextCtxMap({ t1: 10 }, "t1", 12, live), { t1: 12 });
});
