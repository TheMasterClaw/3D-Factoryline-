import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Backlog, BacklogJob, Gap, GearAsset } from "./types";

export const GREENWOOD_UNIVERSE = "0xe9195753dbf2933d6fd2f71227f900af914428dd";
const LOAR_ORIGIN = "https://api.loar.fun";

type RawEntity = {
  id?: string;
  name?: string;
  kind?: string;
  description?: string;
  imageUrl?: string | null;
  metadata?: {
    bodyType?: string;
    role?: string;
    equipment?: unknown;
    modelUrl?: string;
    model3d?: { glbUrl?: string };
    puppet?: { riggedModelUrl?: string; webRiggedModelUrl?: string };
  };
};

function gapsOf(entity: RawEntity): Gap[] {
  const meta = entity.metadata ?? {};
  const model = meta.modelUrl || meta.model3d?.glbUrl;
  const rig = meta.puppet?.riggedModelUrl || meta.puppet?.webRiggedModelUrl;
  const gear = Array.isArray(meta.equipment) ? meta.equipment.length : 0;
  const gaps: Gap[] = [];
  if (!model) gaps.push("model", "texture");
  if (!rig) gaps.push("rig");
  if (!gear) gaps.push("gear");
  return gaps;
}

function toJob(entity: RawEntity): BacklogJob | null {
  if (!entity.id || !entity.name || entity.kind !== "person") return null;
  const gaps = gapsOf(entity);
  if (!gaps.length) return null;
  return {
    id: entity.id,
    name: entity.name,
    kind: entity.kind,
    imageUrl: entity.imageUrl ?? null,
    bodyType: entity.metadata?.bodyType ?? null,
    role: entity.metadata?.role ?? null,
    gaps,
    wiki: `https://loar.fun/wiki/entity/${entity.id}`,
    description: (entity.description ?? "").slice(0, 280),
    modelUrl: entity.metadata?.modelUrl || entity.metadata?.model3d?.glbUrl || entity.metadata?.puppet?.riggedModelUrl || null,
  };
}

async function readSnapshot(): Promise<Backlog> {
  const file = path.join(process.cwd(), "data", "loar-snapshot.json");
  const parsed = JSON.parse(await readFile(file, "utf8")) as Backlog;
  return {
    ...parsed,
    source: "snapshot",
    jobs: parsed.jobs.map((job) => ({ ...job, modelUrl: job.modelUrl ?? null })),
    gearAssets: (parsed.gearAssets ?? []).map((gear) => ({ ...gear, imageUrl: gear.imageUrl ?? null, description: gear.description ?? "" })),
  };
}

async function fetchLive(): Promise<Backlog> {
  const base = (process.env.LOAR_API_BASE_URL || LOAR_ORIGIN).replace(/\/$/, "");
  const entities: RawEntity[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 8; page += 1) {
    const input = {
      "0": {
        universeAddress: GREENWOOD_UNIVERSE,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
    };
    const url = `${base}/trpc/entities.list?batch=1&input=${encodeURIComponent(JSON.stringify(input))}`;
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`entities.list ${response.status}`);
    const body = (await response.json()) as Array<{ result?: { data?: { entities?: RawEntity[]; nextCursor?: string | null } } }>;
    const data = body[0]?.result?.data;
    if (!data?.entities) throw new Error("entities.list returned no entities");
    entities.push(...data.entities);
    cursor = data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  const jobs = entities
    .map(toJob)
    .filter((job): job is BacklogJob => !!job)
    .sort((a, b) => Number(!a.gaps.includes("model")) - Number(!b.gaps.includes("model")) || a.name.localeCompare(b.name));
  const gearAssets: GearAsset[] = entities
    .filter((entity) => entity.kind === "thing" && entity.id && entity.name)
    .map((entity) => ({
      id: entity.id as string,
      name: entity.name as string,
      imageUrl: entity.imageUrl ?? null,
      description: (entity.description ?? "").slice(0, 280),
      hasModel: Boolean(entity.metadata?.modelUrl || entity.metadata?.model3d?.glbUrl),
      wiki: `https://loar.fun/wiki/entity/${entity.id}`,
    }));
  if (!jobs.length) throw new Error("Greenwood returned no character backlog");
  return {
    source: "live",
    universeAddress: GREENWOOD_UNIVERSE,
    universeName: "Greenwood Outlaws",
    jobs,
    gearAssets,
    warning: null,
  };
}

export async function getBacklog(): Promise<Backlog> {
  try {
    return await fetchLive();
  } catch (error) {
    const snapshot = await readSnapshot();
    const reason = error instanceof Error ? error.message : "live read failed";
    return {
      ...snapshot,
      warning: `Live entities.list did not answer (${reason}). Showing the saved public snapshot from ${snapshot.source === "snapshot" ? "data/loar-snapshot.json" : "disk"}.`,
    };
  }
}
