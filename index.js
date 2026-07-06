// dau-analyzer — compute real DAU/WAU/MAU and a signup timeline from your own
// Supabase/Postgres project. No tracking SDK, no third-party service: you supply
// your project URL + a service-role (or anon) key, and the numbers are read
// directly from auth.users (GoTrue admin API) with a PostgREST users-table
// fallback. Nothing leaves your machine except the requests to your own project.
//
// Pure Node ESM, zero dependencies — uses the global fetch (Node 18+).

export const ADMIN_TIMEOUT_MS = 12000;
export const REST_TIMEOUT_MS = 12000;

// Tables/columns we probe on the PostgREST fallback path, in priority order.
export const USER_TABLE_CANDIDATES = ["users", "user", "profiles", "accounts"];
export const ACTIVITY_COLUMNS = [
  "last_sign_in_at", "last_sign_in", "last_login_at", "last_login",
  "last_active_at", "last_active", "last_seen_at", "last_seen", "updated_at",
];
export const SIGNUP_COLUMNS = ["created_at", "created_date", "inserted_at"];

const DAY_MS = 86400000;

// --- small inline helpers ---------------------------------------------------

export function normalizeProjectUrl(raw) {
  let u = (raw || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  return u.replace(/\/+$/, "");
}

export function restBase(projectUrl) {
  return projectUrl.replace(/\/+$/, "") + "/rest/v1";
}

export function adminBase(projectUrl) {
  return projectUrl.replace(/\/+$/, "") + "/auth/v1/admin/users";
}

// Robust ISO timestamp parse -> ms epoch, or null.
export function parseTs(value) {
  if (!value || typeof value !== "string") return null;
  const s = value.trim().replace("Z", "+00:00");
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

// ISO cutoff strings for the 1d/7d/30d windows (used by PostgREST filters).
export function isoWindows(now = Date.now()) {
  return {
    "1d": new Date(now - DAY_MS).toISOString(),
    "7d": new Date(now - 7 * DAY_MS).toISOString(),
    "30d": new Date(now - 30 * DAY_MS).toISOString(),
  };
}

// Build the exact PostgREST count URL for a table + filters. Exposed so tests
// (and curious users) can assert the query without hitting the network.
export function buildRestCountUrl(base, table, { select = "id", where } = {}) {
  const u = new URL(`${base}/${table}`);
  u.searchParams.set("select", select);
  if (where) for (const [k, v] of Object.entries(where)) u.searchParams.set(k, v);
  return u.toString();
}

// Build active_*/new_* counts + 30-day daily timelines from raw ms timestamps.
export function windowCountsFromTimestamps(signIns, signups, now = Date.now()) {
  const cut = { "1d": now - DAY_MS, "7d": now - 7 * DAY_MS, "30d": now - 30 * DAY_MS };
  const out = {};
  for (const [label, src] of [["active", signIns], ["new", signups]]) {
    for (const [wk, c] of Object.entries(cut)) {
      out[`${label}_${wk}`] = src.reduce((n, t) => n + (t != null && t >= c ? 1 : 0), 0);
    }
  }
  const timeline = (src) => {
    const floor = now - 30 * DAY_MS;
    const tl = {};
    for (const t of src) {
      if (t != null && t >= floor) {
        const key = new Date(t).toISOString().slice(0, 10);
        tl[key] = (tl[key] || 0) + 1;
      }
    }
    return Object.fromEntries(Object.entries(tl).sort(([a], [b]) => a.localeCompare(b)));
  };
  out.active_timeline_30d = timeline(signIns);
  out.signup_timeline_30d = timeline(signups);
  return out;
}

async function timedFetch(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// --- Path 1: GoTrue admin API (REST, true last_sign_in_at) ------------------

async function engagementAuthAdmin(projectUrl, serviceKey, { maxPages = 50, perPage = 1000 } = {}) {
  if (!serviceKey) return null; // admin endpoint requires the service-role key
  const base = adminBase(projectUrl);
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Accept: "application/json" };
  const signIns = [];
  const signups = [];
  let n = 0;
  for (let page = 1; page <= maxPages; page++) {
    let res;
    try {
      const u = new URL(base);
      u.searchParams.set("page", String(page));
      u.searchParams.set("per_page", String(perPage));
      res = await timedFetch(u.toString(), { headers }, ADMIN_TIMEOUT_MS);
    } catch {
      return page === 1 ? null : finishAdmin(signIns, signups, n, true);
    }
    if (res.status === 401 || res.status === 403) return null; // stale/insufficient key -> fall through
    if (res.status !== 200 && res.status !== 206) return page === 1 ? null : finishAdmin(signIns, signups, n);
    let body;
    try { body = await res.json(); } catch { return page === 1 ? null : finishAdmin(signIns, signups, n); }
    const users = body && typeof body === "object" && !Array.isArray(body) ? (body.users ?? body) : body;
    if (!Array.isArray(users) || users.length === 0) break;
    for (const u of users) {
      signIns.push(parseTs(u.last_sign_in_at));
      signups.push(parseTs(u.created_at));
    }
    n += users.length;
    if (users.length < perPage) break;
  }
  return finishAdmin(signIns, signups, n);
}

function finishAdmin(signIns, signups, n, partial = false) {
  return {
    engagement_status: "ok_auth_admin",
    method: "auth_admin",
    source_table: "auth.users (admin API)",
    activity_column: "last_sign_in_at",
    total_users: n,
    partial,
    ...windowCountsFromTimestamps(signIns, signups),
  };
}

// --- Path 2: PostgREST users table ------------------------------------------

async function restCount(base, table, key, { where, timeoutMs } = {}) {
  const url = buildRestCountUrl(base, table, { where });
  const headers = {
    apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json",
    Prefer: "count=exact", Range: "0-0",
  };
  let res;
  try { res = await timedFetch(url, { headers }, timeoutMs); } catch { return null; }
  if (res.status !== 200 && res.status !== 206) return null;
  const cr = res.headers.get("content-range") || "";
  if (!cr.includes("/")) return null;
  const tail = cr.split("/", 2)[1].trim();
  return /^\d+$/.test(tail) ? Number(tail) : null;
}

async function engagementRest(projectUrl, serviceKey, anonKey, activityTable) {
  const keys = [serviceKey, anonKey].filter(Boolean);
  if (!keys.length) {
    return { engagement_status: "no_creds", method: "rest", error: "No service-role or anon key provided" };
  }
  const base = restBase(projectUrl);
  const candidates = activityTable ? [activityTable] : USER_TABLE_CANDIDATES;

  let table = null, total = null, keyUsed = null;
  for (const key of keys) {
    for (const cand of candidates) {
      const c = await restCount(base, cand, key, { timeoutMs: REST_TIMEOUT_MS });
      if (c != null) { table = cand; total = c; keyUsed = key; break; }
    }
    if (table != null) break;
  }
  if (table == null) {
    return {
      engagement_status: "unreachable", method: "rest",
      error: "No reachable users table (gateway down, auth rejected, or no users table)",
    };
  }

  const out = {
    engagement_status: "ok_rest", method: "rest",
    source_table: `public.${table}`, total_users: total,
    activity_column: null,
    active_1d: null, active_7d: null, active_30d: null,
    new_1d: null, new_7d: null, new_30d: null,
    auth_key: keyUsed === anonKey ? "anon" : "service",
  };
  const win = isoWindows();
  const count = (flt) => restCount(base, table, keyUsed, { where: flt, timeoutMs: REST_TIMEOUT_MS });

  for (const col of ACTIVITY_COLUMNS) {
    const probe = await count({ [col]: `gte.${win["30d"]}` });
    if (probe == null) continue;
    out.activity_column = col;
    out.active_30d = probe;
    out.active_7d = await count({ [col]: `gte.${win["7d"]}` });
    out.active_1d = await count({ [col]: `gte.${win["1d"]}` });
    break;
  }
  for (const col of SIGNUP_COLUMNS) {
    const probe = await count({ [col]: `gte.${win["30d"]}` });
    if (probe == null) continue;
    out.new_30d = probe;
    out.new_7d = await count({ [col]: `gte.${win["7d"]}` });
    out.new_1d = await count({ [col]: `gte.${win["1d"]}` });
    if (out.activity_column == null) {
      out.activity_column = `${col} (signup-proxy)`;
      out.active_30d = out.new_30d; out.active_7d = out.new_7d; out.active_1d = out.new_1d;
    }
    break;
  }
  return out;
}

// --- Public API -------------------------------------------------------------

/**
 * Analyze real DAU/WAU/MAU + a signup timeline for a Supabase/Postgres project.
 *
 * @param {object} opts
 * @param {string} opts.projectUrl   Your project URL (e.g. https://xxxx.supabase.co)
 * @param {string} [opts.serviceKey] Service-role key (unlocks the auth.users admin path + timelines)
 * @param {string} [opts.anonKey]    Anon key (PostgREST fallback only)
 * @param {string} [opts.activityTable] Force a specific users/activity table for the REST path
 * @returns {Promise<object>} Full result including dau/wau/mau and both 30-day timelines.
 */
export async function analyzeDau(opts = {}) {
  const projectUrl = normalizeProjectUrl(opts.projectUrl || opts.url);
  const serviceKey = (opts.serviceKey || "").trim();
  const anonKey = (opts.anonKey || "").trim();
  const activityTable = (opts.activityTable || "").trim() || null;

  if (!projectUrl) throw new Error("Provide your Supabase/Postgres project URL");
  if (!/^https?:\/\/[^\s]+\.[a-z]{2,}/i.test(projectUrl)) {
    throw new Error("That doesn't look like a valid project URL");
  }
  if (!serviceKey && !anonKey) {
    throw new Error("Provide a service-role key (or at least an anon key) to read active users");
  }

  const t0 = Date.now();
  let result = null;

  // Path 1: admin API (truest — real last_sign_in_at per user + timelines).
  const admin = await engagementAuthAdmin(projectUrl, serviceKey);
  if (admin && String(admin.engagement_status || "").startsWith("ok")) result = admin;

  // Path 2: PostgREST fallback.
  if (result == null) result = await engagementRest(projectUrl, serviceKey, anonKey, activityTable);

  const durationMs = Date.now() - t0;

  if (!result || (result.engagement_status !== "ok_auth_admin" && result.engagement_status !== "ok_rest")) {
    return {
      ok: false,
      projectUrl,
      durationMs,
      error: (result && result.error) || "Could not read active users from that project. Check the URL and key.",
    };
  }

  // No plan gating: every metric is returned.
  return {
    ok: true,
    projectUrl,
    durationMs,
    method: result.method,
    sourceTable: result.source_table,
    activityColumn: result.activity_column,
    totalUsers: result.total_users ?? null,
    partial: Boolean(result.partial),
    dau: result.active_1d ?? null,   // 24h active users
    wau: result.active_7d ?? null,   // 7-day active users
    mau: result.active_30d ?? result.new_30d ?? null, // 30-day active users
    newSignups1d: result.new_1d ?? null,
    newSignups7d: result.new_7d ?? null,
    newSignups30d: result.new_30d ?? null,
    signupTimeline30d: result.signup_timeline_30d ?? null,
    activityTimeline30d: result.active_timeline_30d ?? null,
  };
}

export default analyzeDau;
