import { requireOwner } from "@/lib/owner";
import { readLimits } from "@/lib/limits";
import { JobError, MAX_INPUT_BYTES, startPipeline } from "@/lib/blender-jobs";
import { DEFAULT_CHARACTER, STAGES } from "@/lib/blender-pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

function fail(error: unknown): Response {
  const status = error instanceof JobError ? error.status : 502;
  return Response.json({ error: error instanceof Error ? error.message : "Request failed." }, { status });
}

/** GET describes the stages, so a client can show what a pipeline will do before it starts one. */
export async function GET(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  return Response.json({ character: DEFAULT_CHARACTER, stages: STAGES.map((stage) => ({ id: stage.id, label: stage.label, output: stage.output })) });
}

/**
 * POST multipart form: title, character (description), from (stage index, default 0), and, when
 * from > 0, file (the previous stage's GLB). Starts the first stage; each stage starts the next one
 * when it passes.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  try {
    const form = await request.formData().catch(() => {
      throw new JobError("Send the pipeline as a multipart form.", 400);
    });
    const text = (key: string, max: number) => {
      const value = form.get(key);
      return typeof value === "string" ? value.trim().slice(0, max) : "";
    };
    const from = Number(text("from", 2) || 0);
    const file = form.get("file");
    let input: Uint8Array | null = null;
    if (file && typeof file === "object" && "arrayBuffer" in file && file.size) {
      if (file.size > MAX_INPUT_BYTES) throw new JobError(`The GLB is over ${MAX_INPUT_BYTES / 1_000_000} MB.`, 413);
      input = new Uint8Array(await file.arrayBuffer());
    }
    const limits = readLimits();
    const job = await startPipeline(
      { title: text("title", 80) || "Character", character: text("character", 2000) || DEFAULT_CHARACTER, from, input },
      Math.min(limits.maxConcurrency, limits.sandboxHobbyCap),
    );
    return Response.json({ job }, { status: 201 });
  } catch (error) {
    return fail(error);
  }
}
