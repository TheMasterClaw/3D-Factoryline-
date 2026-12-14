import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { downloadLoarGlb, ENTITY_ID, withRetry } from "./loar-model";
import { sandboxAuth, sandboxCredentials } from "./sandbox-fit";
import { MAX_ATTEMPT, parseStageName, PIPELINE_ID, STAGES, stageName, stageTitle } from "./blender-pipeline";

/**
 * Blender jobs: each job boots its own Vercel Sandbox from the Blender snapshot, uploads the
 * inputs and the project's Blender scripts, and runs `droid exec` there as a detached command.
 * The sandbox itself is the job record (tags hold kind, title, state, and the command id), and
 * it is persistent, so outputs stay readable after the VM stops.
 */

export const JOB_APP_TAG = "factoryline-blender";
export const JOB_NAME = /^bj-[a-z0-9-]{3,60}$/;
export const MAX_INPUT_BYTES = 25_000_000;
export const MAX_INPUT_FILES = 8;

export type JobKind = "greenwood" | "task" | "stage";
export type JobState = "starting" | "running" | "done" | "failed" | "stopped";
export type JobInput = { name: string; content: Uint8Array };
export type JobSpec = {
  kind: JobKind;
  title: string;
  brief: string;
  inputs: JobInput[];
  /** Fixed sandbox name. Starting a job whose sandbox already exists returns that job instead. */
  name?: string;
  /** Title stored in the sandbox tags, when it differs from the prompt title. */
  tagTitle?: string;
  /** Extra fields for job/job.json. */
  meta?: Record<string, unknown>;
};
/** Where a pipeline stage job sits: its pipeline id, stage index, and retry attempt (0 = first run). */
export type StageRef = { id: string; stage: number; attempt: number };
/** What a finished stage started next. Written to job/handoff.json in the stage's sandbox. */
export type Handoff = { next: string | null; note: string; error?: string; at: number };

export type JobSummary = {
  name: string;
  kind: JobKind;
  title: string;
  state: JobState;
  vm: string;
  createdAt: number;
  pipeline: StageRef | null;
};

export type JobEvent = { kind: "say" | "tool" | "error" | "other"; text: string };

export type JobDetail = JobSummary & {
  exitCode: number | null;
  sessionId: string | null;
  model: string | null;
  finalText: string | null;
  usage: unknown;
  events: JobEvent[];
  progress: string[];
  errors: string[];
  files: Array<{ path: string; size: number }>;
  result: unknown;
  reason: string | null;
  handoff: Handoff | null;
};

export class JobError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const MINUTE = 60_000;
const FACTORY_DOMAINS = ["factory.ai", "*.factory.ai"];
/** Session length after a job ends, so reading outputs later does not keep a VM up for the full job budget. */
const REVIEW_TIMEOUT_MS = 10 * MINUTE;
const LIVE_STATES = new Set(["starting", "running"]);
const ACTIVE_VM = new Set(["pending", "running", "snapshotting"]);

function jobTimeoutMs(): number {
  // Hobby sandboxes stop at 45 minutes; Pro allows more.
  const minutes = Number(process.env.BLENDER_JOB_TIMEOUT_MIN);
  return (Number.isFinite(minutes) && minutes >= 10 && minutes <= 300 ? minutes : 40) * MINUTE;
}

function vcpuResources(): { resources?: { vcpus: number } } {
  const vcpus = Number(process.env.BLENDER_JOB_VCPUS);
  return Number.isInteger(vcpus) && vcpus >= 1 && vcpus <= 8 ? { resources: { vcpus } } : {};
}

function pipelineRetries(): number {
  const retries = Number(process.env.BLENDER_PIPELINE_RETRIES ?? 1);
  return Number.isInteger(retries) && retries >= 0 && retries <= 3 ? retries : 1;
}

function snapshotId(): string | undefined {
  return process.env.BLENDER_JOB_SNAPSHOT?.trim() || process.env.GREENWOOD_SANDBOX_SNAPSHOT?.trim() || undefined;
}

export function blenderJobsReady(): { ok: true } | { ok: false; reason: string } {
  if (sandboxAuth() === "missing") return { ok: false, reason: "Sandbox credentials are not set (SANDBOX_ACCESS_TOKEN, SANDBOX_TEAM_ID, SANDBOX_PROJECT_ID)." };
  if (!process.env.FACTORY_API_KEY) return { ok: false, reason: "FACTORY_API_KEY is not set, so no Droid can run in the sandbox." };
  if (!snapshotId()) {
    return {
      ok: false,
      reason:
        "No Blender snapshot. Run `node --env-file=.env.local --experimental-strip-types scripts/run-fit-sandbox.ts` once and set GREENWOOD_SANDBOX_SNAPSHOT (or BLENDER_JOB_SNAPSHOT) to the id it prints.",
    };
  }
  return { ok: true };
}

export function slug(text: string, max = 40): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, max).replace(/-$/, "") || "job";
}

export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(-80);
  return clean || "input.bin";
}

function scrub(text: string): string {
  const key = process.env.FACTORY_API_KEY;
  const token = sandboxCredentials()?.token;
  let out = text;
  for (const secret of [key, token]) if (secret) out = out.split(secret).join("[redacted]");
  return out;
}

function scrubDeep<T>(value: T): T {
  return JSON.parse(scrub(JSON.stringify(value))) as T;
}

async function sandboxApi() {
  const { Sandbox } = await import("@vercel/sandbox");
  return { Sandbox, creds: sandboxCredentials() ?? {} };
}

function summaryOf(name: string, tags: Record<string, string> | undefined, vm: string, createdAt: number): JobSummary {
  const kind: JobKind = tags?.kind === "greenwood" || tags?.kind === "stage" ? tags.kind : "task";
  let state = (tags?.state ?? "failed") as JobState;
  if (LIVE_STATES.has(state) && !ACTIVE_VM.has(vm)) state = "stopped";
  const pipeline = kind === "stage" ? parseStageName(name) : null;
  return { name, kind, title: (tags?.title ?? name).replace(/-/g, " "), state, vm, createdAt, pipeline };
}

const OUTPUT_CONTRACT = `## Deliver

1. Put every deliverable in \`out/\`. Models are GLB unless the brief asks for something else.
2. Render preview PNGs of each delivered model into \`out/renders/\` (front, side, back at least; 1024 px on the long side or less). A human reviews these before opening any model, so frame the subject and light it so it is visible.
3. Re-import every delivered GLB in a fresh \`blender --background\` process and confirm it loads. Record object count, triangle count, and dimensions in metres.
4. Write \`out/result.json\`:
   \`\`\`json
   {
     "ok": true,
     "summary": "One paragraph: what you made and how.",
     "outputs": [{ "path": "out/....glb", "note": "what it is" }],
     "checks": [{ "name": "re-import", "pass": true, "detail": "2 objects, 14,212 triangles, 1.78 m tall" }],
     "needsHuman": false,
     "notes": ["Anything a human must look at, and every judgment call you made."]
   }
   \`\`\`
   Set \`ok\` to false when the brief was not met, and say why. An honest failure is better than a false pass.
5. End with a short final message (3 to 6 sentences): what you delivered and what a human should check.`;

function environmentSection(inputs: JobInput[], cwd: string): string {
  const listed = inputs.length
    ? inputs.map((input) => `  - \`inputs/${input.name}\` (${Math.max(1, Math.round(input.content.byteLength / 1024))} KB)`).join("\n")
    : "  - None. Build from scratch.";
  return `## Workspace

You are running headless in a disposable Vercel Sandbox (Linux). Nobody can answer questions during this run, so make reasonable choices and record them in \`out/result.json\`.

- Working directory: \`${cwd}\`. Every path below is relative to it.
- Inputs:
${listed}
- \`scripts/blender/\`: the project's Blender scripts (\`equip.py\` parents a bow or sword onto a rigged GLB; \`fit_check.py\` poses the rig and checks the gear for clipping). Read their docstrings before you use them.
- \`BLENDER_OPS.md\`: the standing rules for the Blender stage.
- Blender is on PATH. Run it headless: \`blender --background --python-exit-code 1 --python <script.py> -- <args>\`. Write your own Python scripts in \`work/\`. Use Blender's bundled Python; there is no pip.
- Network: only Factory is reachable. Nothing can be downloaded.
- Time: the sandbox stops about ${Math.round(jobTimeoutMs() / MINUTE) - 5} minutes after it started. Leave time to write \`out/result.json\`.`;
}

export function buildPrompt(spec: JobSpec, cwd: string): string {
  return `# Blender job: ${spec.title}

${spec.brief.trim()}

${environmentSection(spec.inputs, cwd)}

${OUTPUT_CONTRACT}
`;
}

export type GreenwoodBrief = { character: string; gear: "bow" | "sword"; alreadyEquipped: boolean; notes: string };

/** The standing brief for a Greenwood character: equip the gear and pass the fit check. */
export function greenwoodBrief(job: GreenwoodBrief): string {
  const equip = job.alreadyEquipped
    ? `\`inputs/character.glb\` already holds the ${job.gear}. Skip Equip unless the fit check shows the ${job.gear} itself is wrong.`
    : `Run Equip first: \`blender --background --python-exit-code 1 --python scripts/blender/equip.py -- --character inputs/character.glb --out out/equipped.glb --gear ${job.gear}\`.`;
  return `Greenwood character **${job.character}** needs a ${job.gear} that fits. \`inputs/character.glb\` is the rigged body from LOAR.

1. ${equip}
2. Run the fit check on the equipped GLB: \`blender --background --python-exit-code 1 --python scripts/blender/fit_check.py -- --character <equipped.glb> --out-dir fit-out --name "${job.character}" --gear ${job.gear}\`. It writes \`fit-out/report.json\` and front, side, and back renders for each attempt.
3. If the fit check fails, read the report, change the placement (equip.py arguments, or a fixed copy of equip.py in \`work/\`), and run it again. Up to 3 rounds.
4. Never edit \`scripts/blender/fit_check.py\` or loosen its rules to get a pass.
5. Deliver \`out/equipped.glb\` (the version that passed, or the best one), \`out/fit-report.json\` (copy of the last report), and the last attempt's renders in \`out/renders/\`. \`ok\` is true only when the fit check passed. List every change you made to the placement in \`notes\`.${
    job.notes.trim() ? `\n\nExtra notes from the owner:\n${job.notes.trim()}` : ""
  }`;
}

/**
 * A Greenwood job: "wren" uses the recorded stand-in GLB (it already holds a bow); a LOAR entity id
 * downloads that character's rigged GLB.
 */
export async function greenwoodSpec(options: { character: string; gear: "bow" | "sword"; notes: string; uploads?: JobInput[] }): Promise<JobSpec> {
  let body: { name: string; glb: Uint8Array; alreadyEquipped: boolean };
  if (options.character === "wren") {
    const glb = await readFile(path.join(process.cwd(), "public", "models", "wren-under-test.glb"));
    body = { name: "Wren Ashby", glb: new Uint8Array(glb), alreadyEquipped: options.gear === "bow" };
  } else if (ENTITY_ID.test(options.character)) {
    const model = await downloadLoarGlb(options.character);
    body = { name: model.name, glb: model.glb, alreadyEquipped: false };
  } else {
    throw new JobError("Unknown character.", 400);
  }
  return {
    kind: "greenwood",
    title: `${body.name}: ${options.gear} fit`,
    brief: greenwoodBrief({ character: body.name, gear: options.gear, alreadyEquipped: body.alreadyEquipped, notes: options.notes }),
    inputs: [{ name: "character.glb", content: body.glb }, ...(options.uploads ?? []).filter((input) => input.name !== "character.glb")],
  };
}

async function blenderScripts(): Promise<Array<{ path: string; content: Buffer }>> {
  const dir = path.join(process.cwd(), "scripts", "blender");
  const names = (await readdir(dir)).filter((name) => name.endsWith(".py"));
  return Promise.all(names.map(async (name) => ({ path: `scripts/blender/${name}`, content: await readFile(path.join(dir, name)) })));
}

async function runningJobs(): Promise<number> {
  const jobs = await listJobs();
  return jobs.filter((job) => LIVE_STATES.has(job.state)).length;
}

/**
 * Boots the sandbox, uploads everything, and starts the Droid. Returns as soon as the Droid is running.
 * A pipeline handoff skips the cap: it replaces the stage that just finished.
 */
export async function startJob(spec: JobSpec, cap: number, { handoff = false } = {}): Promise<JobSummary> {
  const ready = blenderJobsReady();
  if (!ready.ok) throw new JobError(ready.reason, 503);
  if (!handoff) {
    const live = await runningJobs();
    if (live >= cap) throw new JobError(`${live} Blender jobs are already running (cap ${cap}). Wait for one to finish.`, 429);
  }

  const { Sandbox, creds } = await sandboxApi();
  const title = spec.title.trim().slice(0, 120) || "Blender job";
  const name = spec.name ?? `bj-${slug(title, 32)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  if (!JOB_NAME.test(name)) throw new JobError("Bad job name.", 400);
  const timeout = jobTimeoutMs();
  const tags: Record<string, string> = { app: JOB_APP_TAG, kind: spec.kind, state: "starting", title: slug(spec.tagTitle ?? title, 60) };
  const existing = async () => {
    const found = spec.name ? await Sandbox.get({ name, ...creds }).catch(() => null) : null;
    return found ? summaryOf(name, found.tags, found.status, found.createdAt.getTime()) : null;
  };
  // A fixed name means another poll may already have started this job.
  const already = await existing();
  if (already) return already;

  const params = {
    name,
    persistent: true,
    timeout,
    tags,
    ...vcpuResources(),
    // The Droid only needs Factory: the CLI download and the model calls both go there.
    networkPolicy: { allow: FACTORY_DOMAINS },
    source: { type: "snapshot" as const, snapshotId: snapshotId() as string },
    ...creds,
  };
  let sandbox;
  try {
    // create (not getOrCreate) for fixed names, so two racing polls cannot both start a Droid in one sandbox.
    sandbox = await withRetry("Sandbox create", () => (spec.name ? Sandbox.create(params) : Sandbox.getOrCreate({ ...params, resume: true })));
  } catch (error) {
    const raced = await existing();
    if (raced) return raced;
    throw new JobError(scrub(error instanceof Error ? error.message : "Sandbox create failed."), 502);
  }
  try {
    const root = process.cwd();
    const jobScripts = path.join(root, "scripts", "blender-job");
    await sandbox.writeFiles([
      { path: "job/run.sh", content: await readFile(path.join(jobScripts, "run.sh")), mode: 0o755 },
      { path: "job/status.py", content: await readFile(path.join(jobScripts, "status.py")) },
      { path: "job/prompt.md", content: Buffer.from(buildPrompt({ ...spec, title }, sandbox.cwd)) },
      {
        path: "job/job.json",
        content: Buffer.from(
          JSON.stringify({ kind: spec.kind, title, brief: spec.brief, inputs: spec.inputs.map((input) => input.name), startedAt: Date.now(), ...spec.meta }, null, 2),
        ),
      },
      { path: "BLENDER_OPS.md", content: await readFile(path.join(root, "BLENDER_OPS.md")).catch(() => Buffer.from("# Blender ops\n")) },
      ...(await blenderScripts()),
      ...spec.inputs.map((input) => ({ path: `inputs/${input.name}`, content: Buffer.from(input.content) })),
    ]);
    const env: Record<string, string> = { FACTORY_API_KEY: process.env.FACTORY_API_KEY as string };
    if (process.env.BLENDER_DROID_MODEL) env.BLENDER_DROID_MODEL = process.env.BLENDER_DROID_MODEL;
    const command = await sandbox.runCommand({
      cmd: "bash",
      args: ["job/run.sh"],
      detached: true,
      env,
      // Ends the Droid a little before the VM, so status.py can still report what it made.
      timeoutMs: timeout - 3 * MINUTE,
    });
    await sandbox.update({ tags: { ...tags, state: "running", cmd: command.cmdId } });
    return summaryOf(name, { ...tags, state: "running" }, "running", Date.now());
  } catch (error) {
    await sandbox.delete().catch(() => undefined);
    throw new JobError(scrub(error instanceof Error ? error.message : "The sandbox did not start the Droid."), 502);
  }
}

/**
 * Lists every job, newest first. With \`settle\`, a live job whose Droid has exited (or whose VM
 * stopped under it) is finalized, so an idle VM does not run to its timeout and a pipeline moves
 * on to its next stage even if nobody opens the job.
 */
export async function listJobs({ settle = false } = {}): Promise<JobSummary[]> {
  const { Sandbox, creds } = await sandboxApi();
  const page = await Sandbox.list({ tags: { app: JOB_APP_TAG }, ...creds });
  const jobs = page.sandboxes
    .map((item) => summaryOf(item.name, item.tags, item.status, item.createdAt))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (!settle) return jobs;
  return Promise.all(
    jobs.map(async (job) => {
      const tags = page.sandboxes.find((item) => item.name === job.name)?.tags;
      if (!LIVE_STATES.has(tags?.state ?? "") || !tags?.cmd) return job;
      try {
        if (job.state === "running") {
          const sandbox = await Sandbox.get({ name: job.name, ...creds });
          const command = await sandbox.getCommand(tags.cmd);
          if (command.exitCode === null) return job;
        } else if (job.kind !== "stage") {
          return job;
        }
        const detail = await getJob(job.name);
        return { ...job, state: detail.state, vm: detail.vm };
      } catch {
        return job;
      }
    }),
  );
}
async function getSandbox(name: string) {
  if (!JOB_NAME.test(name)) throw new JobError("Unknown job.", 404);
  const { Sandbox, creds } = await sandboxApi();
  const sandbox = await Sandbox.get({ name, ...creds }).catch(() => null);
  if (!sandbox || sandbox.tags?.app !== JOB_APP_TAG) throw new JobError("Unknown job.", 404);
  return sandbox;
}

type Status = Omit<JobDetail, keyof JobSummary | "reason"> & { title: string | null };

async function readStatus(sandbox: Awaited<ReturnType<typeof getSandbox>>): Promise<Status> {
  const run = await sandbox.runCommand({ cmd: "python3", args: ["job/status.py"], timeoutMs: 60_000 });
  const stdout = await run.stdout();
  if (run.exitCode !== 0) throw new JobError(`job/status.py exited ${run.exitCode}: ${scrub((await run.stderr()).slice(-400))}`, 502);
  return JSON.parse(stdout) as Status;
}

/** A stage passes only when the Droid exited 0, out/result.json says ok, and the stage's GLB exists. */
function stagePassed(ref: StageRef, status: Status): boolean {
  const result = status.result as { ok?: unknown } | null;
  return result?.ok === true && status.files.some((file) => file.path === `out/${STAGES[ref.stage].output}`);
}

/**
 * Reads a job's progress. The first read after the Droid exits records the final state in the
 * sandbox tags, hands a pipeline stage on to the next stage (or a retry), and stops the VM; later
 * reads resume it briefly (the sandbox is persistent).
 */
export async function getJob(name: string): Promise<JobDetail> {
  const sandbox = await getSandbox(name);
  const tags = { ...(sandbox.tags ?? {}) };
  const summary = summaryOf(name, tags, sandbox.status, sandbox.createdAt.getTime());
  const wasLive = LIVE_STATES.has(tags.state ?? "");
  let reason: string | null = null;

  const timedOut = wasLive && summary.state === "stopped";
  if (timedOut) {
    tags.state = "stopped";
    reason = "The sandbox stopped before the Droid finished (job time limit or a manual stop). Partial output is below.";
    await sandbox.update({ tags, timeout: REVIEW_TIMEOUT_MS }).catch(() => undefined);
  }

  const status = await readStatus(sandbox);
  let exitCode = status.exitCode;
  if (wasLive && !timedOut && exitCode === null && tags.cmd) {
    // A command killed at its timeout never writes job/exit-code.
    const command = await sandbox.getCommand(tags.cmd).catch(() => null);
    if (command && command.exitCode !== null) exitCode = command.exitCode;
  }

  let state = (tags.state ?? "failed") as JobState;
  let vm: string = sandbox.status;
  let handoff = status.handoff;
  if (wasLive && !timedOut && exitCode !== null) {
    state = exitCode === 0 ? "done" : "failed";
    if (summary.pipeline && state === "done" && !stagePassed(summary.pipeline, status)) {
      state = "failed";
      reason = `The Droid finished, but out/result.json does not say ok: true, or out/${STAGES[summary.pipeline.stage].output} is missing.`;
    }
    tags.state = state;
    await sandbox.update({ tags, timeout: REVIEW_TIMEOUT_MS }).catch(() => undefined);
    if (state === "failed" && !reason) reason = `The job exited ${exitCode}.`;
    if (summary.pipeline) handoff = await handOff(sandbox, summary.pipeline, state === "done", status, reason);
    vm = await sandbox.stop().then(() => "stopped", () => vm);
  } else if (timedOut && summary.pipeline) {
    handoff = await handOff(sandbox, summary.pipeline, false, status, "The stage ran out of time before the Droid finished.");
    vm = await sandbox.stop().then(() => "stopped", () => vm);
  }
  if (state === "failed" && !reason) {
    reason =
      exitCode === null ? "The job failed." : exitCode === 0 && summary.pipeline ? "The stage did not pass its own checks (see out/result.json)." : `The job exited ${exitCode}.`;
  }
  if (state === "stopped" && !reason) reason = "Stopped before the Droid finished. Partial output is below.";

  const { title, ...rest } = status;
  return scrubDeep({ ...summary, title: title || summary.title, state, vm, ...rest, exitCode, reason, handoff: handoff ?? null });
}

async function readBuffer(sandbox: Awaited<ReturnType<typeof getSandbox>>, file: string): Promise<Buffer | null> {
  const stream = await sandbox.readFile({ path: file });
  if (!stream) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of stream as Readable) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

type PipelineMeta = { id: string; title: string; character: string; stage: number; attempt: number };

type StageStart = { id: string; title: string; character: string; stage: number; attempt: number; input: JobInput | null; feedback?: string };

function stageSpec(start: StageStart): JobSpec {
  const stage = STAGES[start.stage];
  const brief = stage.brief(start.character, start.input?.name ?? null) + (start.feedback ? `\n\n## Previous attempt\n\n${start.feedback}` : "");
  const meta: PipelineMeta = { id: start.id, title: start.title, character: start.character, stage: start.stage, attempt: start.attempt };
  return {
    kind: "stage",
    name: stageName(start.id, start.stage, start.attempt),
    title: `${stageTitle(start.title, start.stage)}${start.attempt ? ` (attempt ${start.attempt + 1})` : ""}`,
    tagTitle: start.title,
    brief,
    inputs: start.input ? [start.input] : [],
    meta: { pipeline: meta },
  };
}

/** What the next attempt is told about the one that failed. */
function feedbackOf(attempt: number, status: Status, reason: string | null): string {
  const result = (status.result ?? {}) as { summary?: unknown; checks?: unknown; notes?: unknown; error?: unknown };
  const lines = [`Attempt ${attempt + 1} of this stage did not pass. ${reason ?? ""}`.trim()];
  if (typeof result.summary === "string") lines.push(`Its summary: ${result.summary}`);
  if (typeof result.error === "string") lines.push(`Its result error: ${result.error}`);
  const failed = Array.isArray(result.checks) ? result.checks.filter((check) => check && (check as { pass?: unknown }).pass !== true) : [];
  if (failed.length) lines.push("Checks that failed:", ...failed.slice(0, 12).map((check) => `- ${JSON.stringify(check)}`));
  if (Array.isArray(result.notes) && result.notes.length) lines.push("Its notes:", ...result.notes.slice(0, 12).map((note) => `- ${String(note)}`));
  if (!status.result) lines.push("It wrote no out/result.json. Budget your time and write the result before the sandbox stops.");
  lines.push("You start from the same input with an empty out/. Fix these problems first, then deliver the full stage.");
  return lines.join("\n").slice(0, 4000);
}

async function nextStage(
  sandbox: Awaited<ReturnType<typeof getSandbox>>,
  ref: StageRef,
  passed: boolean,
  status: Status,
  reason: string | null,
  manual: boolean,
): Promise<Handoff> {
  const at = Date.now();
  const raw = await readBuffer(sandbox, "job/job.json");
  const meta = raw ? ((JSON.parse(raw.toString("utf8")) as { pipeline?: PipelineMeta }).pipeline ?? null) : null;
  if (!meta) throw new JobError("job/job.json has no pipeline record.", 500);
  const base = { id: ref.id, title: meta.title, character: meta.character };
  const label = STAGES[ref.stage].label;

  if (passed) {
    if (ref.stage === STAGES.length - 1) return { next: null, note: "Every stage passed.", at };
    const output = STAGES[ref.stage].output;
    const content = await readBuffer(sandbox, `out/${output}`);
    if (!content) throw new JobError(`out/${output} is missing.`, 500);
    const job = await startJob(stageSpec({ ...base, stage: ref.stage + 1, attempt: 0, input: { name: output, content } }), 0, { handoff: true });
    return { next: job.name, note: `${label} passed. Started ${STAGES[ref.stage + 1].label}.`, at };
  }

  const limit = manual ? MAX_ATTEMPT : Math.min(pipelineRetries(), MAX_ATTEMPT);
  if (ref.attempt >= limit) {
    return { next: null, note: `${label} did not pass after ${ref.attempt + 1} attempt(s). Review it, then press Continue to run it again.`, at };
  }
  let input: JobInput | null = null;
  if (ref.stage > 0) {
    const inputName = STAGES[ref.stage - 1].output;
    const content = await readBuffer(sandbox, `inputs/${inputName}`);
    if (!content) throw new JobError(`inputs/${inputName} is missing, so the stage cannot be retried.`, 500);
    input = { name: inputName, content };
  }
  const job = await startJob(
    stageSpec({ ...base, stage: ref.stage, attempt: ref.attempt + 1, input, feedback: feedbackOf(ref.attempt, status, reason) }),
    0,
    { handoff: true },
  );
  return { next: job.name, note: `${label} did not pass. Started attempt ${ref.attempt + 2}.`, at };
}

/** Starts the next stage (or a retry) and records the outcome in the finished stage's sandbox. */
async function handOff(
  sandbox: Awaited<ReturnType<typeof getSandbox>>,
  ref: StageRef,
  passed: boolean,
  status: Status,
  reason: string | null,
  manual = false,
): Promise<Handoff> {
  let handoff: Handoff;
  try {
    handoff = await nextStage(sandbox, ref, passed, status, reason, manual);
  } catch (error) {
    handoff = { next: null, note: "The next stage did not start. Press Continue to try again.", error: scrub(error instanceof Error ? error.message : String(error)), at: Date.now() };
  }
  await sandbox.writeFiles([{ path: "job/handoff.json", content: Buffer.from(JSON.stringify(handoff)) }]).catch(() => undefined);
  return handoff;
}

/** Starts a character pipeline at \`from\` (0 = Model). Starting later needs the previous stage's GLB. */
export async function startPipeline(
  options: { title: string; character: string; from?: number; input?: Uint8Array | null },
  cap: number,
): Promise<JobSummary> {
  const from = options.from ?? 0;
  if (!Number.isInteger(from) || from < 0 || from >= STAGES.length) throw new JobError("Unknown start stage.", 400);
  if (from > 0 && !options.input?.byteLength) throw new JobError(`Starting at ${STAGES[from].label} needs the ${STAGES[from - 1].output} from the stage before.`, 400);
  const title = options.title.trim().slice(0, 80) || "Character";
  const character = options.character.trim().slice(0, 2000);
  if (!character) throw new JobError("Describe the character.", 400);
  const id = `bj-${slug(title, 24)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
  const input = from > 0 && options.input ? { name: STAGES[from - 1].output, content: options.input } : null;
  return startJob(stageSpec({ id, title, character, stage: from, attempt: 0, input }), cap);
}

async function pipelineJobs(id: string): Promise<JobSummary[]> {
  if (!PIPELINE_ID.test(id)) throw new JobError("Unknown pipeline.", 404);
  const jobs = (await listJobs()).filter((job) => job.pipeline?.id === id);
  if (!jobs.length) throw new JobError("Unknown pipeline.", 404);
  return jobs;
}

/**
 * Moves a stuck pipeline on from its newest stage: starts the next stage if that one passed, or
 * runs it again (past the automatic retry limit) if it did not.
 */
export async function continuePipeline(id: string): Promise<Handoff> {
  const jobs = await pipelineJobs(id);
  if (jobs.some((job) => LIVE_STATES.has(job.state))) throw new JobError("A stage is still running.", 409);
  const order = (job: JobSummary) => (job.pipeline?.stage ?? 0) * 100 + (job.pipeline?.attempt ?? 0);
  const latest = jobs.reduce((a, b) => (order(b) > order(a) ? b : a));
  const ref = latest.pipeline as StageRef;
  if (latest.state === "done" && ref.stage === STAGES.length - 1) return { next: null, note: "Every stage passed.", at: Date.now() };
  const sandbox = await getSandbox(latest.name);
  const status = await readStatus(sandbox);
  const passed = latest.state === "done";
  const handoff = await handOff(sandbox, ref, passed, status, passed ? null : "It was stopped or failed; the owner asked for another attempt.", true);
  await sandbox.stop().catch(() => undefined);
  if (handoff.error) throw new JobError(handoff.error, 502);
  return handoff;
}

export async function stopPipeline(id: string): Promise<number> {
  const live = (await pipelineJobs(id)).filter((job) => LIVE_STATES.has(job.state));
  await Promise.all(live.map((job) => stopJob(job.name)));
  return live.length;
}

export async function deletePipeline(id: string): Promise<number> {
  const jobs = await pipelineJobs(id);
  await Promise.all(jobs.map((job) => deleteJob(job.name)));
  return jobs.length;
}
export async function stopJob(name: string): Promise<void> {
  const sandbox = await getSandbox(name);
  const tags = { ...(sandbox.tags ?? {}) };
  if (LIVE_STATES.has(tags.state ?? "")) {
    tags.state = "stopped";
    await sandbox.update({ tags, timeout: REVIEW_TIMEOUT_MS }).catch(() => undefined);
  }
  await sandbox.stop();
}

export async function deleteJob(name: string): Promise<void> {
  const sandbox = await getSandbox(name);
  await sandbox.delete();
}

const OUTPUT_PATH = /^out\/[\w./-]{1,200}$/;
const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

/** Streams one file from the job's out/ folder. */
export async function readOutput(name: string, file: string): Promise<{ body: ReadableStream; type: string }> {
  if (!OUTPUT_PATH.test(file) || file.split("/").some((part) => part === ".." || part === ".")) throw new JobError("Bad output path.", 400);
  const sandbox = await getSandbox(name);
  const stream = await sandbox.readFile({ path: file });
  if (!stream) throw new JobError("No such output.", 404);
  const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  return { body: Readable.toWeb(stream as Readable) as ReadableStream, type };
}
