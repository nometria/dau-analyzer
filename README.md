# dau-analyzer

Compute **real DAU / WAU / MAU** and a **signup timeline** from your own
Supabase/Postgres project — no tracking SDK, no third-party analytics service,
no pixel. You point it at your project and it reads the numbers straight from
your users table.

- **You bring your own DB credentials.** The project URL and a service-role (or
  anon) key are supplied by you.
- **Nothing leaves your machine** except the requests to *your own* project.
  There is no telemetry, no phone-home, no external service in the loop.
- **Zero dependencies.** Pure Node ESM using the built-in global `fetch`
  (Node 18+).

## How it works

1. **Auth admin path (best):** with a service-role key it pages through the
   GoTrue admin API (`/auth/v1/admin/users`) and computes activity from each
   user's real `last_sign_in_at` — plus 30-day daily signup and activity
   timelines.
2. **PostgREST fallback:** if the admin path is unavailable, it probes your
   `users` / `profiles` / `accounts` table via PostgREST (`/rest/v1`), using
   `count=exact` on common activity and signup columns.

## Install

```bash
npm install dau-analyzer
# or run without installing:
npx dau-analyzer --url https://xxxx.supabase.co --key <service-role-key>
```

## CLI usage

```bash
# with flags
dau-analyzer --url https://xxxx.supabase.co --key <service-role-key>

# with env vars
export SUPABASE_URL=https://xxxx.supabase.co
export SUPABASE_SERVICE_KEY=<service-role-key>
dau-analyzer

# force a specific users table, or emit JSON
dau-analyzer --url ... --key ... --table profiles --json
```

Flags: `--url`, `--key`, `--anon`, `--table`, `--json`, `--help`.
Env vars: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `SUPABASE_ANON_KEY`.

## Programmatic usage

```js
import { analyzeDau } from "dau-analyzer";

const result = await analyzeDau({
  projectUrl: "https://xxxx.supabase.co",
  serviceKey: process.env.SUPABASE_SERVICE_KEY, // anon key also works (REST only)
  // activityTable: "profiles",                 // optional override
});

console.log(result.dau, result.wau, result.mau);
console.log(result.signupTimeline30d);
```

### Sample output

```json
{
  "ok": true,
  "projectUrl": "https://xxxx.supabase.co",
  "durationMs": 412,
  "method": "auth_admin",
  "sourceTable": "auth.users (admin API)",
  "activityColumn": "last_sign_in_at",
  "totalUsers": 1843,
  "partial": false,
  "dau": 74,
  "wau": 233,
  "mau": 611,
  "newSignups1d": 12,
  "newSignups7d": 58,
  "newSignups30d": 191,
  "signupTimeline30d": { "2024-06-25": 7, "2024-06-26": 9, "2024-06-27": 11 },
  "activityTimeline30d": { "2024-06-27": 41, "2024-06-28": 55, "2024-06-29": 63 }
}
```

## Exports (toolkit)

The core helpers are exported alongside `analyzeDau` so you can build your own
tooling without re-deriving the window math:

- `analyzeDau(opts)` — the main entry point (default export too).
- `windowCountsFromTimestamps(signIns, signups, now?)` — active/new counts + timelines from raw ms timestamps.
- `isoWindows(now?)` — the 1d/7d/30d ISO cutoff strings.
- `buildRestCountUrl(base, table, { select?, where? })` — build a PostgREST count URL.
- `normalizeProjectUrl`, `restBase`, `adminBase`, `parseTs` — small inline helpers.
- `USER_TABLE_CANDIDATES`, `ACTIVITY_COLUMNS`, `SIGNUP_COLUMNS` — the probe lists.

## Test

```bash
npm test   # node --test — offline, no network
```

## License

MIT
