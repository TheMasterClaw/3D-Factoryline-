import { readLimits } from "./limits";
import { acquireShared, releaseShared, spaceShared } from "./shared-limits";

type Waiter = () => void;

let inFlight = 0;
let nextStart = 0;
const waiters: Waiter[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquire(): Promise<void> {
  const { tripoMaxConcurrent } = readLimits();
  if (inFlight < tripoMaxConcurrent) {
    inFlight += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  inFlight += 1;
}

function release(): void {
  inFlight = Math.max(0, inFlight - 1);
  const next = waiters.shift();
  if (next) next();
}

/** Longest a Tripo call can hold a shared slot: five tries of 30s plus backoff. */
const SHARED_LEASE_MS = 240_000;
/** Longest a call waits for a shared slot before giving up. */
const SHARED_WAIT_MS = 60_000;

/** One of TRIPO_MAX_CONCURRENT slots across every instance. Null when there is no shared store. */
async function acquireSharedSlot(cap: number): Promise<string | null> {
  const deadline = Date.now() + SHARED_WAIT_MS;
  for (;;) {
    const lease = await acquireShared("tripo:slots", cap, SHARED_LEASE_MS);
    if (lease !== false) return lease;
    if (Date.now() > deadline) throw new Error("Tripo is busy on other server instances. Try again shortly.");
    await sleep(500 + Math.random() * 500);
  }
}

/**
 * At most TRIPO_MAX_CONCURRENT calls, and starts at least TRIPO_MIN_INTERVAL_MS apart.
 * With a shared store (lib/shared-limits.ts) both limits hold across all server instances;
 * without one they hold per instance.
 */
export async function withTripoThrottle<T>(run: () => Promise<T>): Promise<T> {
  const { tripoMaxConcurrent, tripoMinIntervalMs: gap } = readLimits();
  await acquire();
  let lease: string | null = null;
  try {
    lease = await acquireSharedSlot(tripoMaxConcurrent);
    const shared = await spaceShared("tripo:next-start", gap);
    let hold: number;
    if (shared === null) {
      const now = Date.now();
      hold = Math.max(0, nextStart - now);
      nextStart = Math.max(nextStart, now) + gap;
    } else {
      hold = shared;
    }
    if (hold) await sleep(hold);
    return await run();
  } finally {
    await releaseShared("tripo:slots", lease);
    release();
  }
}

export async function tripoRequest(path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const key = process.env.TRIPO_API_KEY;
  if (!key) throw new Error("TRIPO_API_KEY is not set");
  return withTripoThrottle(async () => {
    let backoff = 2000;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await fetch(`https://openapi.tripo3d.ai/v3${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff;
        await sleep(Math.min(wait, 30_000));
        backoff = Math.min(backoff * 2, 30_000);
        continue;
      }
      const json = (await response.json()) as { code?: number; data?: Record<string, unknown>; message?: string };
      if (!response.ok || (typeof json.code === "number" && json.code !== 0)) {
        throw new Error(`Tripo ${response.status}${json.message ? `: ${json.message}` : ""}`);
      }
      return json.data ?? (json as Record<string, unknown>);
    }
    throw new Error("Tripo kept returning 429");
  });
}

const MAX_MODEL_BYTES = 40_000_000;

/** A Tripo task id (UUID). Checked before any task id goes into a Tripo URL path. */
export const TRIPO_TASK_ID = /^[0-9a-f-]{36}$/i;

/**
 * Hosts a Tripo model file may be downloaded from: Tripo's own domains (files are served from
 * openapi.cdn.tripo3d.com), plus any extra hosts in TRIPO_MODEL_HOSTS (comma-separated).
 */
export function isTripoModelHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  const extra = (process.env.TRIPO_MODEL_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (extra.includes(host)) return true;
  return ["tripo3d.com", "tripo3d.ai"].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Downloads the GLB a finished Tripo task produced. The URL comes from Tripo's own task
 * response on the server, never from the browser. Only finished animate_rig tasks are accepted,
 * so the fit check always gets a rigged body.
 */
export async function downloadTripoRig(taskId: string): Promise<Uint8Array> {
  if (!TRIPO_TASK_ID.test(taskId)) throw new Error("Bad Tripo task id.");
  const data = await tripoRequest(`/tasks/${taskId}`);
  if (data.type !== "animate_rig") throw new Error("That Tripo task is not a rig.");
  if (data.status !== "success") throw new Error(`Tripo rig task is ${String(data.status)}.`);
  const raw = (data.output as { model_url?: string } | undefined)?.model_url;
  if (!raw) throw new Error("Tripo returned no model URL (files expire after 7 days).");
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("Tripo model URL is not https.");
  if (!isTripoModelHost(url.hostname)) {
    throw new Error(`Tripo model host ${url.hostname} is not allowed. Add it to TRIPO_MODEL_HOSTS if it is Tripo's.`);
  }
  // No redirects: a redirect could leave the allowed hosts.
  const file = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(90_000) });
  const length = Number(file.headers.get("content-length"));
  if (length > MAX_MODEL_BYTES) throw new Error("Tripo model is over 40MB.");
  if (!file.ok) throw new Error(`Tripo model download failed (${file.status}).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > MAX_MODEL_BYTES) throw new Error("Tripo model is over 40MB.");
  return bytes;
}
