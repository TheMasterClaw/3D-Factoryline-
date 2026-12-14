import { requireOwner } from "@/lib/owner";
import { continuePipeline, deletePipeline, JobError, stopPipeline } from "@/lib/blender-jobs";

export const runtime = "nodejs";
export const maxDuration = 300;

type Params = { params: Promise<{ id: string }> };

function fail(error: unknown): Response {
  const status = error instanceof JobError ? error.status : 502;
  return Response.json({ error: error instanceof Error ? error.message : "Request failed." }, { status });
}

/** POST { action: "continue" | "stop" }. Continue starts the next stage, or reruns a stage that did not pass. */
export async function POST(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { action?: string } | null;
  const { id } = await params;
  try {
    if (body?.action === "continue") return Response.json({ handoff: await continuePipeline(id) });
    if (body?.action === "stop") return Response.json({ stopped: await stopPipeline(id) });
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return fail(error);
  }
}

/** DELETE removes every stage's sandbox and outputs. */
export async function DELETE(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  try {
    return Response.json({ deleted: await deletePipeline((await params).id) });
  } catch (error) {
    return fail(error);
  }
}
