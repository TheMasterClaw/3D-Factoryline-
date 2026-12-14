# 3D Factoryline handoff

Read this before changing the app. It matches the code on `main` as of this commit. It does not describe work that is only planned.

LOAR API gaps for their developers: [docs/LOAR_HANDOFF.md](docs/LOAR_HANDOFF.md).

## 1. What this is

3D Factoryline was built for the **Sleigh the Backlog** hackathon (Vercel × Factory × Orion) on **13 Dec 2026**. The product takes the **LOAR Greenwood** universe backlog and walks each character through:

1. **Generate / Texture / Rig** via the Tripo3D HTTP API (`https://openapi.tripo3d.ai/v3`)
2. **Equip** with headless Blender (`blender --background --python`)
3. **Fit Check** (BVH overlap, bone, scale, posed overlap, contact-sheet renders, up to two auto-fixes)
4. **Ship** only when that fit check passes

Sponsor pieces in the repo:

- **Vercel**: Next.js app, `vercel.json` cron, `@vercel/board` task create route, `@vercel/sandbox` fit-check route.
- **Factory**: `@factory/droid-sdk` `createWorkstream` (`POST /api/v0/sessions/workstreams`). The API takes no model; workstreams use the key owner's Workstream Defaults, and the panel shows the model each one reports. The returned `computerId` is saved with each Droid and passed on reads and follow-ups, because only a read from the computer reports `running` live. The board’s **Droid** panel (`components/DroidBriefing.tsx`) starts a workstream with the owner’s own brief, optionally followed by context on the picked jobs (Needs human, the selected job, all, or none). It lists started Droids, shows each one’s latest messages, and sends follow-ups. Run all does not call Factory.
- **Tripo3D**: `lib/tripo.ts` and `POST /api/live/step`.

The on-screen queue is **real**. The browser holds the queue and enforces `MAX_CONCURRENCY` and the Tripo lane. A dispatcher starts the real work when the queue moves a job onto a stage: the Tripo chain (`/api/live/step`) when a body job reaches Generate, and a Vercel Sandbox equip + fit check (`/api/sandbox/fit`) when any job reaches Equip.

## 2. Architecture

Next.js 15 App Router. UI state for the queue lives in the browser. LOAR reads and paid calls are server routes.

### Folder map

| Path | Role |
| --- | --- |
| `app/page.tsx` | Board. Loads the backlog and renders `FactoryBoard`. |
| `components/FactoryBoard.tsx` | Queue UI, Sample preview panel, stage columns, “Run sample” and “Run all” (both real), Tripo + sandbox dispatcher, log stream. Mounts the Droid panel. |
| `components/DroidBriefing.tsx` | Droid panel: brief presets, job context, started-Droid list (`localStorage` `factoryline.droids.v1`), message view, follow-ups. |
| `components/SiteHeader.tsx` | Board / Gallery / Setup nav. |
| `components/GalleryBoard.tsx` | Gallery filters and cards. |
| `components/CharacterStage.tsx` | three.js turntable. |
| `app/characters/[slug]/page.tsx` | Wren fit-check page, or a LOAR body page for any other entity id. |
| `app/gallery/page.tsx` | Shipped count plus LOAR bodies. |
| `app/setup/page.tsx` | Secret **names** and whether each is set. No values. |
| `lib/backlog.ts` | `entities.list` for universe `0xe9195753dbf2933d6fd2f71227f900af914428dd`. Falls back to `data/loar-snapshot.json`. |
| `lib/scheduler.ts` | Client queue rules. `scripts/check-queue.ts` asserts the first tick, the drain, and a sample run that leaves other jobs queued. |
| `lib/limits.ts` | Concurrency clamps. |
| `lib/tripo.ts` | Tripo throttle and 429 backoff. |
| `lib/shared-limits.ts` | Redis-backed limits shared by all instances (Upstash REST, no SDK). Returns null without a store so callers fall back to memory. |
| `lib/factory.ts` | Workstream start (`startBacklogWorkstream`), session read (`readDroidSession`), follow-up (`messageDroid`). |
| `lib/sandbox-fit.ts` | `runFitInSandbox`: sandbox create (from `GREENWOOD_SANDBOX_SNAPSHOT` when set, else apt-installs Blender), optional `equip.py`, `fit_check.py`, snapshot. `runWrenFitInSandbox` wraps it for Wren’s stand-in GLB. |
| `lib/loar-model.ts` | Looks up a character’s GLB on LOAR (rigged first) and downloads it, max 20MB, LOAR file store only. |
| `app/api/sandbox/fit/route.ts` | SSE log stream. `{}` runs Wren; `{ jobId }` downloads that LOAR character, equips a bow, and fit-checks it. Requires a Sign in with Vercel session (`requireOwner`). Up to `min(MAX_CONCURRENCY, 10)` runs per server instance. |
| `scripts/run-fit-sandbox.ts` | Same path from the terminal: `node --env-file=.env.local --experimental-strip-types scripts/run-fit-sandbox.ts [entityId]`. Writes `fit-runs/*.json` (gitignored). |
| `lib/blender-jobs.ts` | Blender jobs. `startJob` boots one persistent sandbox per job from the Blender snapshot (network: `factory.ai` only), uploads `inputs/`, `scripts/blender/`, `BLENDER_OPS.md`, and `job/prompt.md`, and starts `scripts/blender-job/run.sh` detached; it installs the Droid CLI and runs `droid exec --auto high -o stream-json`. The sandbox tags are the job record (`app`, `kind`, `title`, `state`, `cmd`). `getJob` runs `job/status.py` for progress and outputs; the first read after the Droid exits records `done`/`failed` and stops the VM. Outputs stay readable because the sandbox is persistent. A pipeline stage job (kind `stage`) that passes (`exit 0`, `out/result.json` `ok: true`, stage GLB present) hands off: `handOff` starts the next stage with the previous GLB as its input and writes `job/handoff.json`. A stage that fails is retried with the failure summary in its prompt (`BLENDER_PIPELINE_RETRIES`, default 1), then the pipeline blocks until Continue. |
| `app/api/blender/jobs/route.ts` | `GET` lists jobs (and settles finished ones). `POST` multipart: `kind=task` with `title`, `brief`, `files[]`; or `kind=greenwood` with `character` (`wren` or a LOAR id), `gear`, `notes`. Owner only. Cap `min(MAX_CONCURRENCY, 10)` live jobs. |
| `app/api/blender/jobs/[name]/route.ts`, `.../file/route.ts` | `GET` one job's progress, Droid log, outputs, and `out/result.json`; `POST { action: "stop" }`; `DELETE` removes the sandbox. `file?path=out/...` streams one output. Owner only. |
| `lib/blender-pipeline.ts` | Character pipeline: the six stage definitions and briefs (model → texture → rig → animate → outfit → gear + fit check), stage naming (`<id>-s<stage>[r<attempt>]`), and `groupPipelines`, which folds stage jobs into one pipeline view (running / complete / handoff / blocked / stopped). |
| `app/api/blender/pipelines/route.ts`, `.../[id]/route.ts` | `GET` describes the stages. `POST` multipart (`title`, `character`, optional `from` + `file`) starts a pipeline at a stage. `[id]` `POST { action: "continue" \| "stop" }` reruns the stuck stage / starts the next one, or stops the live stage; `DELETE` removes every stage's sandbox. Owner only. |
| `components/BlenderJobs.tsx` | Board panel: start a character pipeline, a Greenwood job, or a free-text task; watch each Droid; per stage see the result, checks, renders, files, and Droid log; open any GLB in the 3D viewer. Pipelines get one card with a strip showing each stage's state, a Continue button when blocked, and earlier attempts collapsed. |
| `components/ModelViewer.tsx` | Orbitable three.js GLB preview (dynamic import, client only) with mesh, triangle, bone, and height stats plus an animation clip picker. Loads GLBs through the job file route. |
| `scripts/run-blender-pipeline.ts` | The character pipeline from the terminal. Prints each stage's progress and downloads every stage's `out/` to `fit-runs/blender-pipelines/<id>/`. `--watch <id>` follows a running pipeline. |
| `scripts/run-blender-job.ts` | One Blender job from the terminal. Saves outputs to `fit-runs/blender-jobs/<name>/`. |
| `app/api/live/step/route.ts` | One Tripo phase: `generate`, `texture`, `rig`, or `poll`. Identity required. 24 calls/minute cap. |
| `app/api/live/workstream/route.ts` | `POST { title?, brief }` starts one Factory workstream with that brief (max 12,000 characters; empty brief answers 400). Owner only. |
| `app/api/live/droid/[sessionId]/route.ts` | `GET ?computerId=` a workstream’s status, model, and latest text messages; `POST { text, computerId? }` sends it a follow-up. Without `computerId` it reads the stored session, which may not show `running`. Owner only. |
| `app/api/board/route.ts` | Creates up to `MAX_CONCURRENCY` Vercel Board tasks on channel `greenwood`. Identity required. Called by **Send to Vercel Board** in the toolbar. |
| `app/api/loar/writeback/route.ts` | `POST /v1/universes/:id/submissions` whenever `LOAR_API_KEY` is set. `LOAR_WRITEBACK=false` opts out. |
| `app/api/loar/model/route.ts` | Proxies a LOAR GLB from `firebasestorage.googleapis.com` (max 20MB). |
| `app/api/cron/tick/route.ts` | Daily cron. Returns limits. Does not start jobs. |
| `app/api/capabilities/route.ts` | Booleans for which integrations have credentials. |
| `scripts/blender/equip.py` | Parents a bow or sword onto a rigged GLB. Finds the right hand under UE, Rigify, Mixamo, and LOAR (`R_Hand`) names. |
| `scripts/blender/fit_check.py` | Fit check, two auto-fixes, `report.json`, contact sheets. |
| `scripts/blender/audit_rig.py` | Headless per-rig audit: import, armature, skinning, weights, rest pose, scale, three deform poses, a 4-panel contact sheet. Ran over all 101 LOAR rigs on 2026-12-14; see `docs/rig-audit/report.md`. |
| `scripts/blender/rename_bones.py` | Audit diagnostic: renames Tripo bones (`R_Hand` → `hand_r`, …) to the names the scripts expected before the `008a1f6` fixes. Kept for other naming schemes. |
| `docs/rig-audit/` | The Greenwood rig audit: `report.md`, `results.csv` (one row per character), representative `sheets/`. |
| `public/fitcheck/wren/` | Recorded Wren report and renders. |
| `public/models/wren-under-test.glb` | CC0 Quaternius ranger with a bow. Not a Tripo mesh. See `CREDITS.md`. |
| `lib/auth.ts`, `lib/owner.ts`, `app/api/auth/*` | Sign in with Vercel (OAuth + PKCE) and the owner gate for paid routes. `cursor/identity.js` is no longer used. |

### Data flow

1. `getBacklog()` calls `GET https://api.loar.fun/trpc/entities.list` (public). A person is a job if they lack a model, a rig, or equipment. Missing model also counts as missing texture.
2. Jobs that include `model` use stages `generate → texture → rig → equip → fit → ship`. Jobs that already have a model start at `equip`.
3. The **Sample preview** panel shows which characters `pickSample` will take before anything runs: Wren first, then the rest in proportion to the backlog (need a body vs gear only, at least one of each), spread across the list so roles vary. `SAMPLE` is capped at 10 (the Hobby sandbox cap).
   **Run sample** and **Run all N** are both real runs; Run all asks for confirmation first. Each job's body comes from one of three places (`bodySource`):
   - `loar`: the character already has a rigged LOAR model (101 of 107). The sandbox downloads it, equips a bow, and fit-checks it.
   - `standin`: Wren Ashby uses the CC0 stand-in GLB. Her Tripo stages are marked done at the start; the sandbox fit-checks the stand-in.
   - `tripo`: the other 5 lore leads and typed prompts. Tripo runs generate → texture → rig (prompt built from the LOAR name, body type, and description), polling every 5s. Each stage is marked done only when Tripo reports `success`. The finished `animate_rig` task id goes to `/api/sandbox/fit` as `{ tripoTaskId, name }`; the server re-reads that task from Tripo and downloads `output.model_url`. Without `TRIPO_API_KEY` these jobs go straight to **Needs human**.
4. `tickQueue` takes `real` progress per job: a real job never passes a Tripo stage before Tripo finishes it, a Tripo error sends it to Needs human, and at Fit check it waits for its sandbox result instead of replaying. Without `real`, `tickQueue` behaves as before (the queue check relies on that).
5. Sandbox fit checks run at most `min(MAX_CONCURRENCY, 10)` at once. When the server's slots are full it answers 429 and the browser waits and retries. The LOAR download and sandbox creation retry transient failures; creation uses `Sandbox.getOrCreate` by name. Pass ships, fail or error goes to **Needs human**, and the card shows the sandbox id. Stop aborts work that has not started; sandboxes already running finish on the server.
   The board is saved in `localStorage` (`factoryline.board.v2`) and resumes after a refresh. A sandbox or Tripo chain that was in flight during the refresh is marked Needs human rather than re-run, so credits are not spent twice.
6. A separate button, **Run fit check in Vercel Sandbox**, `POST`s `/api/sandbox/fit` and appends SSE log lines. Only a returned sandbox session id changes that card’s backend label.

### Queue numbers

From `lib/limits.ts` and `lib/tripo.ts`:

- `MAX_CONCURRENCY` default **10**, clamped 1–10000. The UI copy treats 10 as the Hobby sandbox cap and 10000 as Pro.
- `TRIPO_MAX_CONCURRENT` default **2**, clamped 1–8. Generate, texture, and rig count as Tripo stages. Equip does not, so gear-only jobs can fill the other slots.
- `TRIPO_MIN_INTERVAL_MS` default **1100**. Starts are spaced at least that far apart.
- **Shared across instances when Redis is set.** With `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_REST_API_URL` + `KV_REST_API_TOKEN`), `lib/shared-limits.ts` keeps the sandbox cap, the Tripo slots and start spacing, and the 24/minute Tripo budget in Redis (atomic Lua scripts; slots are leases that expire, so a killed function frees its slot). Without them, or if Redis cannot be reached, each limit falls back to per-instance memory as before.
- Tripo HTTP 429 waits on `Retry-After` or doubles from 2s up to 30s, for at most 5 attempts.
- The browser scheduler copies those caps, so at most `TRIPO_MAX_CONCURRENT` jobs run a Tripo chain at once. Only task creation counts against `/api/live/step`'s 24-a-minute budget; polls do not. Holding for a Tripo slot is a status (`holding` / “Tripo wait”) inside `tickQueue`.

`scripts/check-queue.ts` checks a 6-cast + 20-gear fixture: first tick is 10 running, 2 of them on a Tripo stage, and a failed featured fit check does not ship.

### Fit Check

`scripts/blender/fit_check.py`:

- BVH triangle overlap between the gear mesh and the body. Importer helpers are not body: Blender's glTF importer adds a 2m `Icosphere` bone shape (and parks helpers in `glTF_not_exported`). Both scripts drop these before export, and the check ignores them. Before this, that sphere caused a constant 14-pair "overlap" on every character.
- Bone must be a hand or back bone. Gear length must be 0.35x to 0.8x the body height (Equip sizes the bow to 0.62x; LOAR bodies are about 1m tall). A back-mounted bow must be upright, and must sit behind the body.
- The gear must rest against the body: a gap over `max(5cm, 3.5% of height)` fails as floating. Without this, the search "passed" by moving the bow away from the character.
- Same overlap after an arms-up pose and a walk frame. Poses are applied in world space (a bone's local Y is its length axis, so the old local-Y "arms up" only twisted the arm). Rigs with no walk or jog clip, such as LOAR rigs, get a synthetic mid-stride pose.
- Facing comes from the rig's left/right bones, so front/side/back renders are right whichever axis the model faces (LOAR models face +X).
- Front, side, and back workbench renders.

Auto-fix, at most two tries: (1) move the bow to a back carry on `spine_03` / `Spine02` (sized to the body, flat against the back, tilted across it), scoring each candidate attached to the bone in all three poses; (2) nudge it 3% of body height along the nearest body normal. A third failure sets `needsHuman` and does not write `equipped-pass.glb`.

Local results (Blender 5.2): Wren and LOAR Outlaws #100, #026, #079 all fail in the hand on try 1 and pass on try 2 with zero overlap in every pose and a 0.3–2cm gap to the back. The character page shows six checks (now including "Rests against the body").

### Typed prompts

“+ New Character” inserts a queued card with all four gaps. In a real run Tripo builds its body from the typed text.

## 3. Setup

```bash
npm install
npm run dev
```

`npm run build` and `npm run start` are the production path. Node 22 was used here. `node --experimental-strip-types scripts/check-queue.ts` runs the queue check.

Copy `.env.example` to `.env.local` for local secrets. Never commit values.

| Name | For | Where to get it |
| --- | --- | --- |
| `SANDBOX_ACCESS_TOKEN` | Vercel access token passed to `Sandbox.create` as `token`. | vercel.com/account/tokens |
| `SANDBOX_TEAM_ID` | Passed as `teamId`. | Team id in the Vercel team settings URL. |
| `SANDBOX_PROJECT_ID` | Passed as `projectId`. | Project id in that project’s settings. |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID` or `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Same trio if you set them on a Vercel project. This preview host refuses to store names that start with `VERCEL_`. | Vercel project / token settings. |
| `VERCEL_OIDC_TOKEN` | Used when the token trio is absent. Vercel sets this on deployments. | Automatic on Vercel. Do not paste it into the repo. |
| `GREENWOOD_SANDBOX_SNAPSHOT` | Optional snapshot id. When set, the fit route boots from it and skips `apt-get`. Blender jobs need it (or `BLENDER_JOB_SNAPSHOT`). | Printed by the first successful sandbox run. |
| `BLENDER_JOB_SNAPSHOT` | Optional snapshot for Blender jobs; unset uses `GREENWOOD_SANDBOX_SNAPSHOT`. | A snapshot with Blender (and optionally the Droid CLI) installed. |
| `BLENDER_DROID_MODEL` | Optional model id passed to `droid exec -m` in each Blender job. | Factory model ids. |
| `BLENDER_JOB_TIMEOUT_MIN` | Minutes a Blender job's sandbox may run, 10 to 300. Default 40 (Hobby stops sandboxes at 45). | This repo. |
| `BLENDER_JOB_VCPUS` | Optional vCPUs per Blender job sandbox, 1 to 8 (2 GB memory each). Unset uses the plan default. | This repo. |
| `BLENDER_PIPELINE_RETRIES` | Automatic retries for a pipeline stage that fails its own checks, 0 to 3. Default 1; after that the pipeline blocks until Continue. | This repo. |
| `TRIPO_API_KEY` | Bearer token for `https://openapi.tripo3d.ai/v3`. | Tripo API keys. |
| `TRIPO_MAX_CONCURRENT` | Parallel Tripo calls. Default 2. | This repo. |
| `TRIPO_MIN_INTERVAL_MS` | Minimum gap between Tripo starts. Default 1100. | This repo. |
| `TRIPO_MODEL_HOSTS` | Optional comma-separated extra hosts a Tripo model file may be downloaded from. `*.tripo3d.com` and `*.tripo3d.ai` are always allowed. Redirects are refused. | Only if a fit run fails with "Tripo model host … is not allowed". |
| `FACTORY_API_KEY` | Bearer key for `createWorkstream`. | Factory account settings. |
| `FACTORY_ENVIRONMENT_ID` | Workstream target `kind: "environment"`. | Factory environments list. |
| `FACTORY_COMPUTER_ID` | Workstream target `kind: "computer"` if you do not set an environment. | Factory computers list. |
| `BOARD_TOKEN` | `@vercel/board` when OIDC is absent. | Vercel Board token. |
| `LOAR_API_KEY` | Bearer key for write-back. The backlog read is public. Setting it turns write-back on. | LOAR API key with `universes.submit`. |
| `LOAR_API_BASE_URL` | API origin. Unset code uses `https://api.loar.fun`. | Your LOAR server, if it is not the public one. |
| `LOAR_WRITEBACK` | Opt-out: the word `false` turns write-back off when `LOAR_API_KEY` is set. Any other value, or unset, leaves it on. | You set this. |
| `MAX_CONCURRENCY` | Job slots. Default 10. | This repo. |
| `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID`, `VERCEL_APP_CLIENT_SECRET` | Sign in with Vercel OAuth app that gates paid routes. | Team Settings → Apps; callback `https://<host>/api/auth/callback`, scopes `openid email profile`. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL`, `KV_REST_API_TOKEN`) | Optional. Makes the sandbox cap and Tripo limits hold across all function instances. | Upstash console, or Vercel Marketplace → Upstash (sets the `KV_` names). |
| `CRON_SECRET` | If set, `GET /api/cron/tick` requires `Authorization: Bearer` that value. | You generate it. Vercel Cron can send it. |

`/setup` reads these names and shows Set or Not set. It never renders the values.

## Database

The board snapshot (jobs, stages, statuses, fit outcomes, sandbox ids, and the last 40 log lines) is stored in Neon when `DATABASE_URL` or `POSTGRES_URL` is set. `lib/board-store.ts` reads `DATABASE_URL` first. `GET` and `PUT /api/board/state` create `factory_board` on first use. `npm run db:migrate` runs that same statement. Render images are not written to the database. With neither URL set, or if the database is unreachable, the board stays in `localStorage` (`factoryline.board.v1`). Vercel’s Neon integration should already inject one of those URLs; do not commit it. `DATABASE_URL` cannot be stored as a Grok Build app secret (the name is reserved), so this expects the Vercel project env.

Paid routes call `requireOwner` (`lib/owner.ts`), which reads the Sign in with Vercel session from `lib/auth.ts`. Locally, on `next dev` with no OAuth app configured, a simulated viewer makes the routes reachable. A deploy (or `next start`) requires a real Vercel sign-in.

## 4. Current status

Verified:

- `npm run build` succeeds.
- `scripts/check-queue.ts` passes.
- Board loads the live LOAR list (107 people: 6 need a body, 101 need gear) and “Run all backlog” shows **Running 10 / queued …** with Tripo at 2/2.
- Wren’s fit-check page matches `public/fitcheck/wren/report.json`. That Blender run was on the **build host**, not in Vercel Sandbox.
- Gallery and setup render.
- Real Vercel Sandbox runs from the board (13 Dec 2026, snapshot `snap_ygjUIL6PCKvRn8fIO3LHFSOBFAok`): Wren's stand-in passes on try 2 (bow moved to a back carry on `spine_03`) and ships; Outlaws #001 and #052 pass on try 2. Each run takes 20–35s.
- A Factory workstream started with the configured key and environment.
- Screenshots in `docs/screenshots/` are from that local production server.

Not done:

- **Tripo is untested against a live key.** `TRIPO_API_KEY` is empty in `.env.local`. The calls follow the v3 docs (`/generation/text-to-model`, `/models/texture`, `/animations/rig`, `/tasks/{id}` with `output.model_url`).
- Board task create is untested (`BOARD_TOKEN` empty). `LOAR_API_KEY` is set locally, so write-back is on by default there; set `LOAR_WRITEBACK=false` to keep it off.
- LOAR write-back has not been called. It is on whenever `LOAR_API_KEY` is set; `LOAR_WRITEBACK=false` opts out.
- The app has **not been published**. There is no live URL.
- `cursor[bot]` could push `EcosystemNetwork/3D-Factoryline-` and got **403** on `TheMasterClaw/3D-Factoryline-`.

## 5. Known issues and next steps

- **Sandbox.** Put the three `SANDBOX_*` values in the host secrets, open Wren’s page or the board button, and confirm the SSE log names a real session id. Then set `GREENWOOD_SANDBOX_SNAPSHOT` from the log so the next boot skips apt (snapshot boots take about 15–18s against about 55s with apt). The snapshot only holds Blender; the scripts upload on every run. Until the variable is set, a server instance reuses the first snapshot it makes for its later runs. First boot installs `blender` plus `libxi6 libxxf86vm1 libxrender1 libgl1 libsm6 libxext6 libxfixes3` and can exceed a short serverless limit (`maxDuration` on the route is 800).
- **Scaling.** The UI can queue all 107 jobs. Sampled characters with a rigged LOAR model get a real sandbox fit check; the other cards are timing. A real 100-model run needs Pro concurrency, the Tripo cap raised on purpose, and server-side job state.
- **Queue state** is saved in the browser (`localStorage` key `factoryline.board.v1`) and resumes after a refresh. A sandbox still running at reload cannot report back to the new tab, so that card becomes **Needs human** with a note to run it again. **Reset board** clears it. It is per browser, not shared, and cron does not resume it.
- **Auth.** Paid routes go through `requireOwner` (`lib/owner.ts`), which reads a Sign in with Vercel session (`lib/auth.ts`: OAuth + PKCE, HMAC-signed `gf_session` cookie, 12h). Without `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID` + `SESSION_SECRET` a deploy refuses every paid route; local `next dev` without them uses a simulated viewer. On a deploy, `OWNER_VERCEL_SUBS` or `OWNER_EMAILS` must also be set, or every paid route answers 403; only local `next dev` admits any signed-in viewer without them. Do not add a password gate.
- **Write-back** posts a public https GLB URL to LOAR’s review queue. It does not write canon by itself. It is on whenever `LOAR_API_KEY` is set; set `LOAR_WRITEBACK` to the word `false` to keep it off.
- **Gallery “Download GLB”** only appears when LOAR returned a Firebase Storage model URL. The six lore leads have none.
- **Contact sheets** are small in frame. They are the real renders.

## 6. Design

Stitch project id **1837195119427540096**.

Tokens used in `app/globals.css`:

- Gold `#D4AF37`
- Page `#0B1410`
- Cards `#12201A`
- Warm accent `#201C12`
- Pass `#22C55E`
- Fail `#EF4444`
- Needs human amber `#F5B942`

Fonts: **Cinzel** for headings and the wordmark, **Public Sans** for body and the board headline, **JetBrains Mono** for labels, logs, and key names. Loaded from Google Fonts in `app/layout.tsx`. One gold primary button per screen (`Run all backlog`, `Open 3D page`).

Screenshots:

- `docs/screenshots/01-board.png`
- `docs/screenshots/02-fit-check.png`
- `docs/screenshots/03-gallery.png`
- `docs/screenshots/04-setup.png`

## 7. Repos

- Canonical GitHub: https://github.com/TheMasterClaw/3D-Factoryline-
- Mirror this agent can push: https://github.com/EcosystemNetwork/3D-Factoryline- (`main`)
- Origin remote for this workspace: the private Origin draft `eericnans/tmp-d904edd8dad89102`, branch `cursor/greenwood-factory-67c5`

Push new commits to `EcosystemNetwork/3D-Factoryline-` `main`. The owner mirrors that to TheMasterClaw. Do not force-push either `main`.

Droid briefs (the board's Droid panel and `/bench`) point at `lib/repo.ts`: `NEXT_PUBLIC_DROID_REPO_URL`, else TheMasterClaw. The two `main` branches have diverged, so set it to the mirror only if Droids cannot push to TheMasterClaw.
