#!/usr/bin/env node
// dau-analyzer CLI — compute DAU/WAU/MAU + a signup timeline from your own
// Supabase/Postgres project. Reads flags or SUPABASE_URL / SUPABASE_SERVICE_KEY.
//
//   dau-analyzer --url https://xxxx.supabase.co --key <service-role-key>
//   SUPABASE_URL=... SUPABASE_SERVICE_KEY=... dau-analyzer
//   dau-analyzer --url ... --key ... --table profiles --json

import { analyzeDau } from "./index.js";

function parseArgs(argv) {
  const out = { flags: {}, bools: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { out.bools.json = true; continue; }
    if (a === "-h" || a === "--help") { out.bools.help = true; continue; }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) { out.flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next != null && !next.startsWith("--")) { out.flags[key] = next; i++; }
      else out.flags[key] = "";
    }
  }
  return out;
}

const HELP = `dau-analyzer — real DAU/WAU/MAU from your own Supabase/Postgres project

Usage:
  dau-analyzer --url <project-url> --key <service-role-key> [--table <name>] [--json]

Flags:
  --url <url>     Project URL (or set SUPABASE_URL)
  --key <key>     Service-role key (or set SUPABASE_SERVICE_KEY). An anon key
                  also works but only via the PostgREST fallback.
  --anon <key>    Anon key (optional, PostgREST fallback only)
  --table <name>  Force a specific users/activity table for the REST path
  --json          Print raw JSON instead of the pretty summary
  -h, --help      Show this help

Nothing leaves your machine except requests to your own project.`;

function fmt(n) {
  return n == null ? "—" : String(n);
}

function renderTimeline(label, tl) {
  const entries = Object.entries(tl || {});
  if (!entries.length) return `  ${label}: (none in last 30d)`;
  const max = Math.max(...entries.map(([, v]) => v), 1);
  const width = 32;
  const lines = entries.map(([day, v]) => {
    const bar = "█".repeat(Math.max(1, Math.round((v / max) * width)));
    return `    ${day}  ${String(v).padStart(4)}  ${bar}`;
  });
  return `  ${label} (last 30d):\n${lines.join("\n")}`;
}

function renderPretty(r) {
  if (!r.ok) return `✗ ${r.error}`;
  const L = [];
  L.push("dau-analyzer — engagement");
  L.push("─".repeat(40));
  L.push(`  Project:       ${r.projectUrl}`);
  L.push(`  Method:        ${r.method}`);
  L.push(`  Source table:  ${r.sourceTable}`);
  L.push(`  Activity col:  ${r.activityColumn ?? "—"}`);
  L.push(`  Total users:   ${fmt(r.totalUsers)}${r.partial ? " (partial scan)" : ""}`);
  L.push("");
  L.push(`  DAU (24h):     ${fmt(r.dau)}`);
  L.push(`  WAU (7d):      ${fmt(r.wau)}`);
  L.push(`  MAU (30d):     ${fmt(r.mau)}`);
  L.push("");
  L.push(`  New signups 1d/7d/30d: ${fmt(r.newSignups1d)} / ${fmt(r.newSignups7d)} / ${fmt(r.newSignups30d)}`);
  L.push("");
  L.push(renderTimeline("Signup timeline", r.signupTimeline30d));
  if (r.activityTimeline30d && Object.keys(r.activityTimeline30d).length) {
    L.push("");
    L.push(renderTimeline("Activity timeline", r.activityTimeline30d));
  }
  L.push("");
  L.push(`  Done in ${r.durationMs}ms`);
  return L.join("\n");
}

async function main() {
  const { flags, bools } = parseArgs(process.argv.slice(2));
  if (bools.help) { console.log(HELP); return 0; }

  const projectUrl = flags.url || process.env.SUPABASE_URL || "";
  const serviceKey = flags.key || process.env.SUPABASE_SERVICE_KEY || "";
  const anonKey = flags.anon || process.env.SUPABASE_ANON_KEY || "";
  const activityTable = flags.table || "";

  if (!projectUrl || (!serviceKey && !anonKey)) {
    console.error("Missing credentials. Provide --url and --key (or SUPABASE_URL / SUPABASE_SERVICE_KEY).\n");
    console.error(HELP);
    return 2;
  }

  let result;
  try {
    result = await analyzeDau({ projectUrl, serviceKey, anonKey, activityTable });
  } catch (err) {
    if (bools.json) console.log(JSON.stringify({ ok: false, error: String(err.message || err) }, null, 2));
    else console.error(`✗ ${err.message || err}`);
    return 1;
  }

  if (bools.json) console.log(JSON.stringify(result, null, 2));
  else console.log(renderPretty(result));
  return result.ok ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error(err);
  process.exit(1);
});
