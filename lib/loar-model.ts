import { GREENWOOD_UNIVERSE } from "./backlog";

export const ENTITY_ID = /^[0-9a-f-]{36}$/i;
export const MAX_GLB_BYTES = 20_000_000;

/** Write-back is on whenever LOAR_API_KEY is set. LOAR_WRITEBACK=false is the explicit opt-out. */
export function writebackEnabled(): boolean {
  return Boolean(process.env.LOAR_API_KEY) && process.env.LOAR_WRITEBACK !== "false";
}

type EntityMeta = {
  modelUrl?: string;
  model3d?: { glbUrl?: string };
  puppet?: { riggedModelUrl?: string; webRiggedModelUrl?: string };
};

export class LoarModelError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Looks up a Greenwood character on LOAR and returns its GLB URL, preferring the rigged one.
 * Only https URLs on the LOAR file store (firebasestorage.googleapis.com) are returned.
 */
export async function loarModel(entityId: string): Promise<{ name: string; url: URL; rigged: boolean }> {
  if (!ENTITY_ID.test(entityId)) throw new LoarModelError("Unknown character.", 400);
  const base = (process.env.LOAR_API_BASE_URL || "https://api.loar.fun").replace(/\/$/, "");
  const input = encodeURIComponent(JSON.stringify({ "0": { entityId, universeAddress: GREENWOOD_UNIVERSE } }));
  const listed = await fetch(`${base}/trpc/entities.get?batch=1&input=${input}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!listed.ok) throw new LoarModelError("LOAR did not return this character.", 502);
  const body = (await listed.json()) as Array<{ result?: { data?: { name?: string; metadata?: EntityMeta } } }>;
  const data = body[0]?.result?.data;
  const meta = data?.metadata;
  const rigUrl = meta?.puppet?.riggedModelUrl || meta?.puppet?.webRiggedModelUrl;
  const modelUrl = rigUrl || meta?.modelUrl || meta?.model3d?.glbUrl;
  if (!modelUrl) throw new LoarModelError("This character has no GLB on LOAR.", 404);
  let url: URL;
  try {
    url = new URL(modelUrl);
  } catch {
    throw new LoarModelError("Model URL was not usable.", 502);
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith("firebasestorage.googleapis.com")) {
    throw new LoarModelError("Model host is not the LOAR file store.", 502);
  }
  return { name: data?.name ?? entityId, url, rigged: Boolean(rigUrl) };
}

/**
 * Retries network failures and 5xx/429 answers with backoff. LoarModelError answers that are the
 * character's fault (400, 404, 413) are not retried.
 */
export async function withRetry<T>(label: string, run: () => Promise<T>, onRetry?: (line: string) => void, tries = 3): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      const permanent = error instanceof LoarModelError && error.status < 500 && error.status !== 429;
      if (permanent || attempt >= tries) throw error;
      const waitMs = 1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500);
      const reason = error instanceof Error ? error.message : String(error);
      onRetry?.(`${label} failed (${reason}). Retry ${attempt}/${tries - 1} in ${(waitMs / 1000).toFixed(1)}s.`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/** Downloads a character's GLB into memory, refusing anything over MAX_GLB_BYTES. Retries transient failures. */
export async function downloadLoarGlb(
  entityId: string,
  onRetry?: (line: string) => void,
): Promise<{ name: string; glb: Uint8Array; rigged: boolean }> {
  return withRetry("LOAR model download", () => downloadOnce(entityId), onRetry);
}

async function downloadOnce(entityId: string): Promise<{ name: string; glb: Uint8Array; rigged: boolean }> {
  const { name, url, rigged } = await loarModel(entityId);
  const file = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
  if (!file.ok || !file.body) throw new LoarModelError(`Model download failed (${file.status}).`, file.status >= 400 && file.status < 500 && file.status !== 429 ? file.status : 502);
  if (Number(file.headers.get("content-length") ?? 0) > MAX_GLB_BYTES) throw new LoarModelError("Model is over 20MB.", 413);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = file.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_GLB_BYTES) {
      await reader.cancel();
      throw new LoarModelError("Model is over 20MB.", 413);
    }
    chunks.push(value);
  }
  const glb = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    glb.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { name, glb, rigged };
}
