// Runs one Blender job from the terminal, the same code path as POST /api/blender/jobs:
// boots a Vercel Sandbox, runs a Factory Droid in it, prints its progress, and downloads out/.
//   greenwood [wren|<LOAR entity id>] [bow|sword]
//   task "<title>" "<brief>" [input files...]
// Usage: node --env-file=.env.local --experimental-strip-types scripts/run-blender-job.ts greenwood wren bow
// Spends Sandbox time and Factory credits.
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
const { readLimits } = await import("../lib/limits.ts");

const [kind, ...rest] = process.argv.slice(2);
let spec;
if (kind === "greenwood") {
  spec = await jobs.greenwoodSpec({ character: rest[0] ?? "wren", gear: rest[1] === "sword" ? "sword" : "bow", notes: "" });
} else if (kind === "task" && rest[0] && rest[1]) {
  const inputs = await Promise.all(rest.slice(2).map(async (file) => ({ name: jobs.safeFileName(file), content: new Uint8Array(await readFile(file)) })));
  spec = { kind: "task" as const, title: rest[0], brief: rest[1], inputs };
} else {
  console.error('Usage: run-blender-job.ts greenwood [wren|<entityId>] [bow|sword]  |  task "<title>" "<brief>" [files...]');
  process.exit(2);
}

const limits = readLimits();
const started = Date.now();
const job = await jobs.startJob(spec, Math.min(limits.maxConcurrency, limits.sandboxHobbyCap));
console.log(`Started ${job.name}: ${spec.title}`);

let seen = 0;
let progressSeen = 0;
let detail = await jobs.getJob(job.name);
for (;;) {
  for (const line of detail.progress.slice(progressSeen)) console.log(`· ${line}`);
  progressSeen = detail.progress.length;
  for (const event of detail.events.slice(seen)) console.log(event.kind === "say" ? `Droid: ${event.text}` : event.kind === "tool" ? `→ ${event.text}` : `${event.kind}: ${event.text}`);
  seen = detail.events.length;
  if (detail.state !== "running" && detail.state !== "starting") break;
  await new Promise((resolve) => setTimeout(resolve, 15_000));
  detail = await jobs.getJob(job.name);
}

const dir = path.join("fit-runs", "blender-jobs", job.name);
await mkdir(dir, { recursive: true });
await writeFile(path.join(dir, "detail.json"), JSON.stringify(detail, null, 2));
for (const file of detail.files) {
  const { body } = await jobs.readOutput(job.name, file.path);
  const target = path.join(dir, file.path);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, Buffer.from(await new Response(body).arrayBuffer()));
}
await jobs.stopJob(job.name).catch(() => undefined);
console.log(`\nRESULT state=${detail.state} exit=${detail.exitCode} session=${detail.sessionId} model=${detail.model} minutes=${((Date.now() - started) / 60000).toFixed(1)}`);
if (detail.errors.length) console.log(`stderr:\n${detail.errors.join("\n")}`);
if (detail.finalText) console.log(`\n${detail.finalText}`);
console.log(`Saved ${detail.files.length} output(s) and detail.json to ${dir}. The sandbox ${job.name} stays until you delete it.`);
