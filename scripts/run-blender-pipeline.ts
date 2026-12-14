// Runs the character pipeline from the terminal, the same code path as POST /api/blender/pipelines:
// each stage boots its own Vercel Sandbox and runs a Factory Droid; a stage that passes starts the
// next one. Prints progress and downloads every stage's out/ when the pipeline stops moving.
//   [title] [--character "<description>"] [--from <stage 0-5> --input <previous stage GLB>]
//   --watch <pipeline id>   follow (and download) a pipeline that is already running
// Usage: node --env-file=.env.local --experimental-strip-types scripts/run-blender-pipeline.ts "Greenwood ranger"
// Spends Sandbox time and Factory credits for every stage.
import { register } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// lib/ uses extensionless relative imports (Next resolves them); teach Node to try ".ts".
register(
  "data:text/javascript," +
    encodeURIComponent(`
      export async function resolve(specifier, context, next) {
        try { return await next(specifier, context); }
        catch (error) {
          if (specifier.startsWith(".") && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + ".ts", context);
          throw error;
        }
      }`),
  import.meta.url,
);

const jobs = await import("../lib/blender-jobs.ts");
const pipelines = await import("../lib/blender-pipeline.ts");
const { readLimits } = await import("../lib/limits.ts");

const args = process.argv.slice(2);
const option = (flag: string) => {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  const [, value] = args.splice(index, 2);
  return value;
};
const watch = option("--watch");
const character = option("--character") ?? pipelines.DEFAULT_CHARACTER;
const from = Number(option("--from") ?? 0);
const inputPath = option("--input");
const title = args[0] ?? "Greenwood ranger";

const started = Date.now();
let id: string;
if (watch) {
  id = watch;
} else {
  const limits = readLimits();
  const input = inputPath ? new Uint8Array(await readFile(inputPath)) : null;
  const first = await jobs.startPipeline({ title, character, from, input }, Math.min(limits.maxConcurrency, limits.sandboxHobbyCap));
  id = first.pipeline?.id as string;
  console.log(`Started pipeline ${id} at ${pipelines.STAGES[from].label} (${first.name}).`);
}

const LIVE = new Set(["starting", "running"]);
const seen = new Map<string, { events: number; progress: number }>();
let idle = 0;
for (;;) {
  const list = (await jobs.listJobs()).filter((job) => job.pipeline?.id === id);
  const live = list.filter((job) => LIVE.has(job.state) || (job.state === "stopped" && job.vm !== "stopped"));
  for (const job of list.filter((item) => LIVE.has(item.state))) {
    const detail = await jobs.getJob(job.name).catch((error: Error) => {
      console.log(`${job.name}: ${error.message}`);
      return null;
    });
    if (!detail) continue;
    const mark = seen.get(job.name) ?? { events: 0, progress: 0 };
    const label = pipelines.STAGES[job.pipeline?.stage ?? 0].label;
    for (const line of detail.progress.slice(mark.progress)) console.log(`[${label}] · ${line}`);
    for (const event of detail.events.slice(mark.events)) {
      console.log(`[${label}] ${event.kind === "say" ? `Droid: ${event.text}` : event.kind === "tool" ? `→ ${event.text}` : `${event.kind}: ${event.text}`}`);
    }
    seen.set(job.name, { events: detail.events.length, progress: detail.progress.length });
    if (!LIVE.has(detail.state)) {
      console.log(`[${label}] ${job.name} ${detail.state}${detail.reason ? `: ${detail.reason}` : ""}`);
      if (detail.handoff) console.log(`[${label}] next: ${detail.handoff.note}${detail.handoff.error ? ` (${detail.handoff.error})` : ""}`);
    }
  }
  const view = pipelines.groupPipelines(list)[0];
  if (!view) throw new Error(`No pipeline ${id}.`);
  if (view.state === "running" || live.length) idle = 0;
  // "handoff" can last one list refresh while the next sandbox appears.
  else if (view.state !== "handoff" || ++idle > 4) break;
  await new Promise((resolve) => setTimeout(resolve, 15_000));
}

const final = pipelines.groupPipelines((await jobs.listJobs()).filter((job) => job.pipeline?.id === id))[0];
const dir = path.join("fit-runs", "blender-pipelines", id);
for (const stage of final.stages) {
  for (const job of stage.attempts) {
    const detail = await jobs.getJob(job.name);
    const target = path.join(dir, job.name);
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, "detail.json"), JSON.stringify(detail, null, 2));
    for (const file of detail.files) {
      const { body } = await jobs.readOutput(job.name, file.path);
      const out = path.join(target, file.path);
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, Buffer.from(await new Response(body).arrayBuffer()));
    }
    await jobs.stopJob(job.name).catch(() => undefined);
    const result = (detail.result ?? {}) as { ok?: boolean; summary?: string };
    console.log(`\n${stage.index + 1}. ${stage.label} · ${job.name} · ${detail.state} · exit ${detail.exitCode} · ok=${result.ok} · ${detail.model ?? "?"}\n   ${result.summary ?? detail.reason ?? ""}`);
  }
}
console.log(`\nPIPELINE ${id} ${final.state} after ${((Date.now() - started) / 60000).toFixed(1)} min. Saved every stage to ${dir}. The sandboxes stay until you delete them.`);
