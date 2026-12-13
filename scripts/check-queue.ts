import { counts, isDrained, pickSample, resetJobs, tickQueue, type QueueJob } from "../lib/scheduler.ts";

const jobs: QueueJob[] = [
  ...Array.from({ length: 6 }, (_, index) => ({
    id: `cast-${index}`,
    name: index === 0 ? "Wren Ashby" : `Cast ${index}`,
    gaps: ["model", "texture", "rig", "gear"] as QueueJob["gaps"],
    imageUrl: null,
    wiki: null,
    description: "",
    bodyType: null,
    status: "queued" as const,
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  })),
  ...Array.from({ length: 20 }, (_, index) => ({
    id: `gear-${index}`,
    name: `Outlaw ${index}`,
    gaps: ["gear"] as QueueJob["gaps"],
    imageUrl: null,
    wiki: null,
    description: "",
    bodyType: null,
    status: "queued" as const,
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  })),
];

let state = resetJobs(jobs);
const opts = { concurrency: 10, tripoMax: 2, featuredId: "cast-0", featuredPass: false };
state = tickQueue(state, opts);
const first = counts(state);
if (first.running !== 10) throw new Error(`expected 10 running, got ${first.running}`);
if (first.queued !== 16) throw new Error(`expected 16 queued, got ${first.queued}`);
if (first.tripo !== 2) throw new Error(`expected 2 tripo, got ${first.tripo}`);
for (let step = 0; step < 40; step += 1) state = tickQueue(state, opts);
const end = counts(state);
if (end.running !== 0 || end.queued !== 0) throw new Error(`queue did not drain ${JSON.stringify(end)}`);
if (end.needsHuman !== 1) throw new Error(`featured should need a human, got ${end.needsHuman}`);
if (end.passed !== 0) throw new Error("failed fit check must not ship");

const sample = new Set(pickSample(resetJobs(jobs), 5, "cast-0"));
if (sample.size !== 5 || !sample.has("cast-0")) throw new Error(`sample should be 5 incl. featured, got ${[...sample]}`);
const sampleBodies = [...sample].filter((id) => id.startsWith("cast-")).length;
if (sampleBodies < 2 || sampleBodies === 5) throw new Error(`sample should mix body and gear jobs, got ${[...sample]}`);
let sampled = resetJobs(jobs);
for (let step = 0; step < 40 && !isDrained(sampled, sample); step += 1) sampled = tickQueue(sampled, { ...opts, only: sample });
if (!isDrained(sampled, sample)) throw new Error("sample did not drain");
const untouched = sampled.filter((job) => !sample.has(job.id));
if (untouched.some((job) => job.status !== "queued")) throw new Error("jobs outside the sample must stay queued");
if (counts(sampled).needsHuman !== 1) throw new Error("featured job in sample should need a human");

// Real sandbox results: a running fit check holds the card at Fit; pass ships, fail needs a human.
const [g0, g1] = [...sample].filter((id) => id.startsWith("gear-"));
const realOpts = (fit: NonNullable<Parameters<typeof tickQueue>[1]["fit"]>) => ({ ...opts, only: sample, fit });
let real = resetJobs(jobs);
for (let step = 0; step < 40; step += 1) real = tickQueue(real, realOpts({ [g0]: { state: "running" }, [g1]: { state: "running" } }));
const waiting = real.filter((job) => job.id === g0 || job.id === g1);
if (waiting.some((job) => job.status !== "running")) throw new Error("a running sandbox fit must hold the job at Fit");
if (isDrained(real, sample)) throw new Error("sample must not drain while a sandbox is running");
for (let step = 0; step < 5; step += 1) real = tickQueue(real, realOpts({ [g0]: { state: "pass" }, [g1]: { state: "fail", detail: "Bow clips." } }));
const byId = Object.fromEntries(real.map((job) => [job.id, job]));
if (byId[g0].status !== "passed") throw new Error(`sandbox pass should ship, got ${byId[g0].status}`);
if (byId[g1].status !== "needs-human") throw new Error(`sandbox fail should need a human, got ${byId[g1].status}`);
if (!isDrained(real, sample)) throw new Error("sample should drain once sandbox results are in");
console.log("queue ok", first, end, "sample", [...sample], "real fit ok");

// Real runs: a body job never passes a Tripo stage before Tripo finishes it, a Tripo error
// goes to Needs human, and a real job at Fit waits for its sandbox instead of replaying.
{
  const ids = ["cast-1", "cast-2", "gear-3"];
  const only = new Set(ids);
  const realOpts = (real: NonNullable<Parameters<typeof tickQueue>[1]["real"]>, fit = {}) => ({ ...opts, only, real, fit });
  let run = resetJobs(jobs);
  const pending = { "cast-1": { done: [] }, "cast-2": { done: [], error: "Tripo generate failed: test." }, "gear-3": { done: [] } };
  for (let step = 0; step < 30; step += 1) run = tickQueue(run, realOpts(pending));
  const byId = (id: string) => run.find((job) => job.id === id)!;
  if (byId("cast-1").stageIndex !== 0 || byId("cast-1").status !== "running") throw new Error("body job must wait at Generate until Tripo finishes");
  if (byId("cast-2").status !== "needs-human") throw new Error("Tripo error must need a human");
  if (byId("gear-3").status !== "running" || byId("gear-3").hold !== "Waiting for a Vercel Sandbox slot.") throw new Error(`real job must wait at Fit, got ${byId("gear-3").hold}`);
  const done = { ...pending, "cast-1": { done: ["generate", "texture", "rig"] as const } } as Parameters<typeof realOpts>[0];
  for (let step = 0; step < 30; step += 1) run = tickQueue(run, realOpts(done, { "cast-1": { state: "pass" }, "gear-3": { state: "fail", detail: "x" } }));
  if (byId("cast-1").status !== "passed") throw new Error("body job with a finished rig and a passing fit must ship");
  if (byId("gear-3").status !== "needs-human") throw new Error("failed real fit must need a human");
  console.log("real-run gating ok");
}
