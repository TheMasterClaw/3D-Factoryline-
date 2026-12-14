import { requireOwner } from "@/lib/owner";
import { deleteJob, getJob, JobError, stopJob } from "@/lib/blender-jobs";

export const runtime = "nodejs";
// A read that settles a pipeline stage also boots the next stage's sandbox.
export const maxDuration = 300;

type Params = { params: Promise<{ name: string }> };

function fail(error: unknown): Response {
  const status = error instanceof JobError ? error.status : 502;
  return Response.json({ error: error instanceof Error ? error.message : "Request failed." }, { status });
}

/** GET a job's progress, Droid events, outputs, and out/result.json. */
export async function GET(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  try {
    return Response.json({ job: await getJob((await params).name) });
  } catch (error) {
    return fail(error);
  }
}

/** POST { action: "stop" } stops the VM. Outputs stay readable. */
export async function POST(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { action?: string } | null;
  if (body?.action !== "stop") return Response.json({ error: "Unknown action." }, { status: 400 });
  try {
    await stopJob((await params).name);
    return Response.json({ stopped: true });
  } catch (error) {
    return fail(error);
  }
}

/** DELETE removes the sandbox and its outputs. */
export async function DELETE(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  try {
    await deleteJob((await params).name);
    return Response.json({ deleted: true });
  } catch (error) {
    return fail(error);
  }
}
