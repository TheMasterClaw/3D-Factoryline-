# 3D Factoryline

Next.js 15 (App Router) app that takes LOAR's Greenwood characters through Tripo (generate, texture, rig), equips a bow, and runs a headless Blender fit check in Vercel Sandbox. Only a passing fit check ships. `README.md` explains the product; `HANDOFF.md` maps every file, route, and environment variable.

## Commands

- `npm install`, then `npm run dev` for the board at http://localhost:3000.
- `npm run check`: TypeScript (`tsc --noEmit`) plus the queue scheduler checks in `scripts/check-queue.ts`. Run it before every commit.
- `npm run build`: production build. Run it when you change routes, server code, or dependencies.
- `npm run bench`: the fit-check test set (`bench/corpus.json`) on local Blender. No credits. Results show at `/bench`. `BLENDER_OPS.md` explains how Droids use it.
- `node --experimental-strip-types scripts/run-fit-sandbox.ts`: one live fit check in Vercel Sandbox. Needs Sandbox credentials and spends Sandbox time.

## Layout

- `app/api/*`: server routes. Every route that spends credits (Sandbox, Tripo, Factory, Board, LOAR write-back) must call `requireOwner` from `lib/owner.ts` first.
- `components/FactoryBoard.tsx`: queue UI and dispatcher. `components/DroidBriefing.tsx`: Factory workstream panel.
- `lib/factory.ts`: Factory Droid SDK calls (start a workstream, read it, send follow-ups).
- `lib/scheduler.ts`, `lib/limits.ts`, `lib/shared-limits.ts`: concurrency caps and Tripo throttling.
- `scripts/blender/equip.py`, `scripts/blender/fit_check.py`: Blender scripts that run inside the sandbox.
- `public/fitcheck/`: recorded fit-check reports and contact sheets.
- `bench/corpus.json`, `bench/blender/`, `scripts/bench-fit.ts`, `public/bench/`: fit-check test set, its Blender helpers, runner, and recorded runs (`baseline.json`, `history.json`).

## Rules

- Do not spend Tripo, Sandbox, or Factory credits unless the task asks for it. Prefer the recorded report in `public/fitcheck/wren/` to check fit-check changes.
- Never commit secrets. Keys go in the host's environment; `.env.example` lists names only.
- Factory Droids own `scripts/blender/`. Follow `BLENDER_OPS.md`. Any change to `equip.py` or `fit_check.py` needs a passing `npm run bench` and a before/after table from it in the pull request.
- Open pull requests against `main` on https://github.com/TheMasterClaw/3D-Factoryline-. Never force-push `main`.
- If a local `.gitnexus/` index exists, `node .gitnexus/run.cjs impact "<symbol>" --direction upstream --repo .` shows callers. It is not committed, so do not depend on it.
