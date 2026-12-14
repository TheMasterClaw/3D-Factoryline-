# 3D Factoryline

Next.js 15 (App Router) app that takes LOAR's Greenwood characters through Tripo (generate, texture, rig), equips a bow, and runs a headless Blender fit check in Vercel Sandbox. Only a passing fit check ships. `README.md` explains the product; `HANDOFF.md` maps every file, route, and environment variable.

## Commands

- `npm install`, then `npm run dev` for the board at http://localhost:3000.
- `npm run check`: TypeScript (`tsc --noEmit`) plus the queue scheduler checks in `scripts/check-queue.ts`. Run it before every commit.
- `npm run build`: production build. Run it when you change routes, server code, or dependencies.
- `npm run bench`: the fit-check test set (`bench/corpus.json`) on local Blender. No credits. Results show at `/bench`. `BLENDER_OPS.md` explains how Droids use it.
- `node --experimental-strip-types scripts/run-fit-sandbox.ts`: one live fit check in Vercel Sandbox. Needs Sandbox credentials and spends Sandbox time.
- `node --env-file=.env.local --experimental-strip-types scripts/run-blender-job.ts greenwood wren bow` (or `task "<title>" "<brief>" [files]`): one live Blender job, a Droid driving Blender in its own sandbox. Spends Sandbox time and Factory credits.
- `node --env-file=.env.local --experimental-strip-types scripts/run-blender-pipeline.ts "Greenwood ranger"`: the character pipeline (model → texture → rig → animate → outfit → gear + fit check), one sandbox and Droid per stage, each stage passing its GLB on. `--watch <pipeline id>` follows one that is already running. Spends Sandbox time and Factory credits per stage.

## Layout

- `app/api/*`: server routes. Every route that spends credits (Sandbox, Tripo, Factory, Board, LOAR write-back) must call `requireOwner` from `lib/owner.ts` first.
- `components/FactoryBoard.tsx`: queue UI and dispatcher. `components/DroidBriefing.tsx`: Factory workstream panel.
- `lib/factory.ts`: Factory Droid SDK calls (start a workstream, read it, send follow-ups).
- `lib/scheduler.ts`, `lib/limits.ts`, `lib/shared-limits.ts`: concurrency caps and Tripo throttling.
- `scripts/blender/equip.py`, `scripts/blender/fit_check.py`: Blender scripts that run inside the sandbox.
- `lib/blender-jobs.ts`, `app/api/blender/jobs/*`, `components/BlenderJobs.tsx`: Blender jobs. Each job is one persistent Vercel Sandbox (tagged `app=factoryline-blender`) running `droid exec` detached. `scripts/blender-job/run.sh` and `status.py` run inside it; the prompt contract (`out/`, `out/renders/`, `out/result.json`) is in `buildPrompt`.
- `lib/blender-pipeline.ts`, `app/api/blender/pipelines/*`, `components/ModelViewer.tsx`: the character pipeline. Stage definitions and briefs live in `blender-pipeline.ts`; a stage job (kind `stage`, named `<pipeline-id>-s<stage>[r<attempt>]`) starts the next stage when it passes (`result.ok` plus the stage GLB), or retries with the failure as feedback. The panel groups stages into pipelines and shows every stage's renders, result, and GLBs in an orbitable three.js viewer.
- `public/fitcheck/`: recorded fit-check reports and contact sheets.
- `bench/corpus.json`, `bench/blender/`, `scripts/bench-fit.ts`, `public/bench/`: fit-check test set, its Blender helpers, runner, and recorded runs (`baseline.json`, `history.json`).

## Rules

- Do not spend Tripo, Sandbox, or Factory credits unless the task asks for it. Prefer the recorded report in `public/fitcheck/wren/` to check fit-check changes.
- Never commit secrets. Keys go in the host's environment; `.env.example` lists names only.
- Factory Droids own `scripts/blender/`. Follow `BLENDER_OPS.md`. Any change to `equip.py` or `fit_check.py` needs a passing `npm run bench` and a before/after table from it in the pull request.
- Open pull requests against `main` on https://github.com/TheMasterClaw/3D-Factoryline-. Never force-push `main`.
- If a local `.gitnexus/` index exists, `node .gitnexus/run.cjs impact "<symbol>" --direction upstream --repo .` shows callers. It is not committed, so do not depend on it.
