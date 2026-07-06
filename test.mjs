// Offline tests — pure window/date math + query-URL building. No live network.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProjectUrl,
  restBase,
  adminBase,
  parseTs,
  isoWindows,
  buildRestCountUrl,
  windowCountsFromTimestamps,
} from "./index.js";

const DAY = 86400000;

test("normalizeProjectUrl adds https, trims trailing slashes", () => {
  assert.equal(normalizeProjectUrl("xxxx.supabase.co"), "https://xxxx.supabase.co");
  assert.equal(normalizeProjectUrl("https://xxxx.supabase.co/"), "https://xxxx.supabase.co");
  assert.equal(normalizeProjectUrl("  https://a.co///  "), "https://a.co");
  assert.equal(normalizeProjectUrl(""), "");
  assert.equal(normalizeProjectUrl(null), "");
});

test("restBase / adminBase build the right endpoints", () => {
  assert.equal(restBase("https://a.supabase.co"), "https://a.supabase.co/rest/v1");
  assert.equal(restBase("https://a.supabase.co/"), "https://a.supabase.co/rest/v1");
  assert.equal(adminBase("https://a.supabase.co"), "https://a.supabase.co/auth/v1/admin/users");
});

test("parseTs handles ISO, Z, and junk", () => {
  assert.equal(parseTs("2024-01-01T00:00:00Z"), Date.parse("2024-01-01T00:00:00+00:00"));
  assert.equal(parseTs("  2024-06-15T12:00:00Z  "), Date.parse("2024-06-15T12:00:00+00:00"));
  assert.equal(parseTs(""), null);
  assert.equal(parseTs(null), null);
  assert.equal(parseTs(12345), null);
  assert.equal(parseTs("not-a-date"), null);
});

test("isoWindows returns cutoffs at 1/7/30 days back", () => {
  const now = Date.parse("2024-06-30T00:00:00Z");
  const w = isoWindows(now);
  assert.equal(w["1d"], new Date(now - DAY).toISOString());
  assert.equal(w["7d"], new Date(now - 7 * DAY).toISOString());
  assert.equal(w["30d"], new Date(now - 30 * DAY).toISOString());
});

test("buildRestCountUrl encodes select + where filters", () => {
  const base = "https://a.supabase.co/rest/v1";
  const url = buildRestCountUrl(base, "users", { where: { created_at: "gte.2024-01-01T00:00:00.000Z" } });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://a.supabase.co/rest/v1/users");
  assert.equal(u.searchParams.get("select"), "id");
  assert.equal(u.searchParams.get("created_at"), "gte.2024-01-01T00:00:00.000Z");
});

test("buildRestCountUrl defaults to select=id with no where", () => {
  const url = buildRestCountUrl("https://a.supabase.co/rest/v1", "profiles");
  const u = new URL(url);
  assert.equal(u.pathname, "/rest/v1/profiles");
  assert.equal(u.searchParams.get("select"), "id");
  assert.equal([...u.searchParams.keys()].length, 1);
});

test("windowCountsFromTimestamps buckets active/new by window", () => {
  const now = Date.parse("2024-06-30T00:00:00Z");
  const signIns = [
    now - 1 * 3600000,        // ~1h ago  -> in 1d,7d,30d
    now - 3 * DAY,            // 3d ago    -> in 7d,30d
    now - 20 * DAY,           // 20d ago   -> in 30d
    now - 40 * DAY,           // 40d ago   -> in none
    null,                      // ignored
  ];
  const signups = [
    now - 2 * DAY,            // in 7d,30d
    now - 45 * DAY,           // in none
  ];
  const out = windowCountsFromTimestamps(signIns, signups, now);
  assert.equal(out.active_1d, 1);
  assert.equal(out.active_7d, 2);
  assert.equal(out.active_30d, 3);
  assert.equal(out.new_1d, 0);
  assert.equal(out.new_7d, 1);
  assert.equal(out.new_30d, 1);
});

test("windowCountsFromTimestamps builds sorted daily timelines within 30d", () => {
  const now = Date.parse("2024-06-30T00:00:00Z");
  const signups = [
    Date.parse("2024-06-28T10:00:00Z"),
    Date.parse("2024-06-28T22:00:00Z"), // same day -> counts 2
    Date.parse("2024-06-25T05:00:00Z"),
    Date.parse("2024-01-01T00:00:00Z"), // >30d out -> excluded
  ];
  const out = windowCountsFromTimestamps([], signups, now);
  const keys = Object.keys(out.signup_timeline_30d);
  assert.deepEqual(keys, ["2024-06-25", "2024-06-28"]); // sorted, old day dropped
  assert.equal(out.signup_timeline_30d["2024-06-28"], 2);
  assert.equal(out.signup_timeline_30d["2024-06-25"], 1);
  assert.equal(out.active_timeline_30d && Object.keys(out.active_timeline_30d).length, 0);
});
