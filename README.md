# 3D Factoryline

Developer handoff: [HANDOFF.md](HANDOFF.md).

LOAR’s Greenwood cast lands on a factory board. Each character that still lacks a body, a rig, or gear becomes a job. The queue runs a few at a time, Tripo calls are throttled on their own, and a headless Blender fit check decides what is allowed to ship.

## Pitch

Greenwood’s outlaws already live in LOAR, and most of them still need a body or a bow that actually fits. This factory reads that backlog, runs Generate, Texture, Rig, Equip, and Fit Check under a concurrency cap, and ships only the characters whose gear survives a Blender overlap check. Judges can press Run all backlog and watch the queue fill ten slots while the rest stay queued.

## 60-second demo

1. Open the board. Say the cards came from LOAR’s public `entities.list` for Greenwood, not from a typed prompt. Point at **Running 0 / queued …**.
2. Leave MAX_CONCURRENCY at 10 (the Hobby sandbox cap) and point at the Tripo lane, which stays at 2 even when ten jobs are running.
3. Press **Run all**. Ten jobs start for real. Body jobs take the Tripo lane (2 at a time). Gear jobs run equip + fit check in Vercel Sandbox. The rest stay queued until a slot frees.
4. Select Wren Ashby. Her fit-check card shows the recorded Blender contact sheets: the bow clips through her torso in the hand, the first auto-fix moves it to a back carry, and the card ends **Passed**. Ship opens for her.
5. The typed prompt under the queue is optional. In a real run Tripo builds that body from the text.

## How it uses Vercel and Factory

- **Next.js** is the board, the gallery, and the character viewer (three.js).
- **Sign in with Vercel** gates every route that spends credits (Sandbox, Tripo, Factory, Board, LOAR write-back). OAuth + PKCE against `vercel.com/oauth/authorize`; the session is an HMAC-signed cookie. Set `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID`, `VERCEL_APP_CLIENT_SECRET`, `SESSION_SECRET`.
- **Vercel Board** (`@vercel/board`): **Send to Vercel Board** creates one fit-check task per unshipped job on channel `greenwood` (up to `MAX_CONCURRENCY`, idempotent per job set). On a Vercel deploy it uses the project's OIDC token; locally it needs `BOARD_TOKEN` or a pulled `VERCEL_OIDC_TOKEN`. The on-page queue is the board you can demo without it.
- **Vercel Sandbox** (`@vercel/sandbox`) runs `blender --background --python` for a live fit check. Auth is an access token plus team id and project id (`SANDBOX_ACCESS_TOKEN`, `SANDBOX_TEAM_ID`, `SANDBOX_PROJECT_ID`), passed into `Sandbox.create` as `token`, `teamId`, and `projectId`. On Vercel, `VERCEL_TOKEN` + `VERCEL_TEAM_ID` + `VERCEL_PROJECT_ID` or the OIDC token also work. The first boot runs `apt-get install blender` plus headless libraries, then `sandbox.snapshot()`. Set `GREENWOOD_SANDBOX_SNAPSHOT` to that id so later jobs skip apt. On a deploy that install would outrun the 300s function limit, so without a snapshot the route refuses and says to run `scripts/run-fit-sandbox.ts` locally first. Each card says `local` or `Vercel Sandbox <id>`. `MAX_CONCURRENCY` defaults to **10**.
- **Vercel Cron** hits `/api/cron/tick` daily. The tick does not spend Tripo or Sandbox credits.
- **Factory Droid SDK** (`@factory/droid-sdk/api`) starts one workstream with `POST /api/v0/sessions/workstreams` when `FACTORY_API_KEY` and either `FACTORY_ENVIRONMENT_ID` or `FACTORY_COMPUTER_ID` are set. The workstream API takes no model: the orchestrator and its agents use the API key owner's **Workstream Defaults** (Factory Settings), and the Droid panel shows the model each workstream reports. The board keeps the `computerId` each workstream returns so status reads come from the orchestrator's computer.
- **Tripo3D** live calls go through a separate throttle: `TRIPO_MAX_CONCURRENT` (default 2) and `TRIPO_MIN_INTERVAL_MS` (default 1100). HTTP 429 uses `Retry-After` or exponential backoff. Model files download only from `*.tripo3d.com` / `*.tripo3d.ai` (add others with `TRIPO_MODEL_HOSTS`). These throttles and the sandbox cap hold across all of Vercel when Upstash Redis is configured (`UPSTASH_REDIS_REST_*` or `KV_REST_API_*`); otherwise they count per server instance. Docs: `https://openapi.tripo3d.ai/v3`.
- **LOAR** backlog is `GET https://api.loar.fun/trpc/entities.list` for universe `0xe9195753dbf2933d6fd2f71227f900af914428dd`. That read is public. Write-back is **on by default**: whenever `LOAR_API_KEY` is set, a passing model is posted to `POST /v1/universes/:id/submissions`, which waits for the owner to review it. `LOAR_WRITEBACK=false` turns it off.

## Fit check

`scripts/blender/fit_check.py` loads the equipped GLB and checks:

1. BVH triangle overlap between the bow and the body.
2. The bow’s bone, length, and upright alignment.
3. The same overlap in an arms-up pose and a walk frame.
4. Front, side, and back renders.

On failure it auto-fixes at most twice (move the bow to a back carry on `spine_03`, then nudge it along the body normal) and re-checks. Wren fails in the hand on try 1 and passes on try 2 with zero overlap in every pose, so `ship` is true. The recorded report is `public/fitcheck/wren/report.json`.

Live check, 2026-12-13: the same script ran in Vercel Sandbox `sbx_WSN1RtOctJKpwYwbvoOFgXjzUHDF`, booted from the Blender snapshot. Try 1 failed, try 2 passed, `ship: true`, 27 seconds end to end.

The mesh is a CC0 Quaternius ranger used because Wren has no LOAR model yet. See CREDITS.md.

## Rig audit

All 101 rigged Greenwood characters were audited headlessly on 2026-12-14: [docs/rig-audit/report.md](docs/rig-audit/report.md). The rigs are healthy — one identical 41-bone Tripo skeleton each, complete weights, upright rest poses — but at audit time none could pass Equip or Fit Check: Tripo bone names, the importer's helper Icosphere, a local-Y arms-up that only twisted, missing walk clips, and 1 m bodies against an absolute bow band. Those five were fixed in `008a1f6`, and re-running today's scripts over all 101 cached rigs passes every one (fail in the hand on try 1, pass on the back carry on try 2). Six rigs — four Friars, two Brawlers — carry shoulder/armpit skinning tears a gear overlap check cannot see; they are the only ones worth re-rigging. Per-character data: [docs/rig-audit/results.csv](docs/rig-audit/results.csv). Rerun with `scripts/blender/audit_rig.py`.

## Deploy on Vercel

1. Import this repo. Framework preset: Next.js.
2. Create a Vercel App (Team Settings → Apps), add `https://<host>/api/auth/callback`, enable `openid email profile`, and set `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID`, `VERCEL_APP_CLIENT_SECRET`, `SESSION_SECRET`. Set `MAX_CONCURRENCY` (10 on Hobby, up to 10000 on Pro). Sandbox auth is the project’s OIDC token. Do not put `VERCEL_TOKEN` in the browser.
3. Optional: `TRIPO_API_KEY`, `FACTORY_API_KEY`, `FACTORY_ENVIRONMENT_ID` or `FACTORY_COMPUTER_ID`, `BOARD_TOKEN`, `LOAR_API_KEY`, `LOAR_API_BASE_URL`, `CRON_SECRET`.
4. `LOAR_API_KEY` turns write-back on: passing GLBs are submitted to LOAR's review queue. Set `LOAR_WRITEBACK` to the word `false` to keep write-back off.
5. `npx vercel deploy`.

```bash
npm install
npm run dev
npm run build
```

## What works without keys

The queue, the LOAR backlog, the recorded fit-check report, and the spinning test mesh. Live Tripo, Factory workstreams, Vercel Sandbox, Board task creation, and LOAR write-back stay idle until their keys exist, and the UI says so.
