import type { Gap } from "./types";

export type Stage = "generate" | "texture" | "rig" | "equip" | "fit" | "ship";
export type JobStatus = "queued" | "running" | "holding" | "passed" | "needs-human" | "replayed";

export type QueueJob = {
  id: string;
  name: string;
  gaps: Gap[];
  imageUrl: string | null;
  wiki: string | null;
  description: string;
  bodyType: string | null;
  status: JobStatus;
  stageIndex: number;
  fitSeen: boolean;
  hold: string | null;
};

/** Outcome of a real sandbox fit check for one job. Jobs without an entry replay demo timing. */
export type FitOutcome =
  | { state: "running" }
  | { state: "pass" }
  | { state: "fail"; detail: string }
  | { state: "error"; detail: string };

/**
 * Progress of real work for one job: which Tripo stages have finished, or why the job stopped.
 * A job with an entry here is a real run: it never advances past a Tripo stage before that
 * stage finishes, and it never replays demo timing at Fit check.
 */
export type RealProgress = { done: Stage[]; error?: string };

export type TickOptions = {
  concurrency: number;
  tripoMax: number;
  featuredId: string;
  featuredPass: boolean;
  only?: ReadonlySet<string>;
  fit?: Readonly<Record<string, FitOutcome>>;
  real?: Readonly<Record<string, RealProgress>>;
};

export const TRIPO_STAGES: ReadonlySet<Stage> = new Set(["generate", "texture", "rig"]);

export function stagesFor(gaps: Gap[]): Stage[] {
  if (gaps.includes("model")) return ["generate", "texture", "rig", "equip", "fit", "ship"];
  return ["equip", "fit", "ship"];
}

export function stageOf(job: QueueJob): Stage | null {
  if (job.stageIndex < 0) return null;
  return stagesFor(job.gaps)[job.stageIndex] ?? null;
}

export function isActive(job: QueueJob): boolean {
  return job.status === "running" || job.status === "holding";
}

export function counts(jobs: QueueJob[]) {
  return {
    running: jobs.filter(isActive).length,
    queued: jobs.filter((job) => job.status === "queued").length,
    tripo: jobs.filter((job) => {
      const stage = stageOf(job);
      return job.status === "running" && !!stage && TRIPO_STAGES.has(stage);
    }).length,
    holding: jobs.filter((job) => job.status === "holding").length,
    passed: jobs.filter((job) => job.status === "passed").length,
    needsHuman: jobs.filter((job) => job.status === "needs-human").length,
    replayed: jobs.filter((job) => job.status === "replayed").length,
  };
}

function onTripo(job: QueueJob): boolean {
  const stage = stageOf(job);
  return job.status === "running" && !!stage && TRIPO_STAGES.has(stage);
}

export function tickQueue(
  jobs: QueueJob[],
  opts: TickOptions,
): QueueJob[] {
  const next = jobs.map((job) => ({ ...job }));
  const tripoUsed = (except?: QueueJob) => next.filter((job) => job !== except && onTripo(job)).length;
  const activeCount = () => next.filter(isActive).length;

  for (const job of next) {
    if (job.status !== "holding") continue;
    if (tripoUsed() < opts.tripoMax) {
      job.status = "running";
      job.hold = null;
    }
  }

  for (const job of next) {
    if (job.status !== "running") continue;
    const stages = stagesFor(job.gaps);
    const stage = stages[job.stageIndex];
    if (!stage) {
      job.status = "replayed";
      job.hold = "No remaining stage.";
      continue;
    }
    const real = opts.real?.[job.id];
    if (real?.error) {
      job.status = "needs-human";
      job.hold = `${real.error} Not shipped.`;
      continue;
    }
    if (real && TRIPO_STAGES.has(stage) && !real.done.includes(stage)) {
      job.hold = `Tripo ${stage} is running.`;
      continue;
    }
    if (stage === "fit") {
      if (!job.fitSeen) {
        job.fitSeen = true;
        continue;
      }
      const outcome = opts.fit?.[job.id];
      if (outcome) {
        if (outcome.state === "running") {
          job.hold = "Blender is running in a Vercel Sandbox.";
        } else if (outcome.state === "pass") {
          job.stageIndex += 1;
          job.hold = null;
        } else if (outcome.state === "fail") {
          job.status = "needs-human";
          job.hold = `Sandbox fit check failed after 2 auto-fix tries. ${outcome.detail} Not shipped.`;
        } else {
          job.status = "needs-human";
          job.hold = `Sandbox run did not finish: ${outcome.detail} Not shipped.`;
        }
        continue;
      }
      if (real) {
        job.hold = "Waiting for a Vercel Sandbox slot.";
        continue;
      }
      if (job.id === opts.featuredId) {
        if (opts.featuredPass) {
          job.stageIndex += 1;
          job.hold = null;
        } else {
          job.status = "needs-human";
          job.hold = "Fit check failed after 2 auto-fix tries. Not shipped.";
        }
      } else {
        job.status = "replayed";
        job.hold = "Demo timing only. Not fit-checked, not shipped.";
      }
      continue;
    }
    if (stage === "ship") {
      job.status = "passed";
      job.hold = null;
      continue;
    }
    const upcoming = stages[job.stageIndex + 1];
    const leavingTripo = TRIPO_STAGES.has(stage);
    if (upcoming && TRIPO_STAGES.has(upcoming)) {
      const used = leavingTripo ? tripoUsed(job) : tripoUsed();
      if (used >= opts.tripoMax) {
        job.status = "holding";
        job.hold = "Waiting on the Tripo throttle";
        continue;
      }
    }
    job.stageIndex += 1;
    job.hold = null;
  }

  for (const job of next) {
    if (activeCount() >= opts.concurrency) break;
    if (job.status !== "queued") continue;
    if (opts.only && !opts.only.has(job.id)) continue;
    const first = stagesFor(job.gaps)[0];
    if (first && TRIPO_STAGES.has(first) && tripoUsed() >= opts.tripoMax) continue;
    job.status = "running";
    job.stageIndex = 0;
    job.fitSeen = false;
    job.hold = null;
  }

  return next;
}

export function resetJobs(jobs: QueueJob[]): QueueJob[] {
  return jobs.map((job) => ({
    ...job,
    status: "queued",
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  }));
}

/**
 * Picks a small sample to run before the whole backlog: the featured job first, then the rest
 * split in proportion to the backlog (jobs that need a body vs jobs that only need gear),
 * with at least one of each kind when the backlog has both.
 */
export function pickSample(jobs: QueueJob[], size: number, featuredId: string): string[] {
  const want = Math.max(1, Math.min(jobs.length, Math.floor(size)));
  const picked: string[] = [];
  const featured = jobs.find((job) => job.id === featuredId);
  if (featured) picked.push(featured.id);
  const rest = jobs.filter((job) => job.id !== featuredId);
  const body = rest.filter((job) => job.gaps.includes("model"));
  const gear = rest.filter((job) => !job.gaps.includes("model"));
  const slots = want - picked.length;
  if (slots <= 0 || !rest.length) return picked;
  let bodySlots = Math.round((slots * body.length) / rest.length);
  if (body.length && gear.length && slots >= 2) bodySlots = Math.min(slots - 1, Math.max(1, bodySlots));
  bodySlots = Math.min(bodySlots, body.length);
  const gearSlots = Math.min(slots - bodySlots, gear.length);
  picked.push(...spread(body, bodySlots + Math.max(0, slots - bodySlots - gearSlots)).map((job) => job.id));
  picked.push(...spread(gear, gearSlots).map((job) => job.id));
  return picked;
}

/**
 * Takes `count` jobs spread through the list, so a sample spans the whole backlog. Each pick is
 * nudged one further than the last, so a backlog whose roles repeat on a fixed cycle (Greenwood's
 * Outlaws go Archer, Brawler, Rogue, Friar, Ranger) still yields a mix instead of one role.
 */
function spread<T>(list: T[], count: number): T[] {
  if (count <= 0) return [];
  if (count >= list.length) return list.slice();
  const step = list.length / count;
  return Array.from({ length: count }, (_, index) => list[Math.min(list.length - 1, Math.floor(index * step) + (index % Math.max(1, Math.floor(step))))]);
}

/** True when no job in the run (all jobs, or only those in `only`) is queued or active. */
export function isDrained(jobs: QueueJob[], only?: ReadonlySet<string>): boolean {
  return jobs.every((job) => (only && !only.has(job.id)) || (job.status !== "queued" && !isActive(job)));
}
