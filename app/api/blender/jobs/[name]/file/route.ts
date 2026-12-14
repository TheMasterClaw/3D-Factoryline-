import { requireOwner } from "@/lib/owner";
import { JobError, readOutput } from "@/lib/blender-jobs";

export const runtime = "nodejs";
export const maxDuration = 120;

/** GET ?path=out/... streams one output file from the job's sandbox. */
export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const file = new URL(request.url).searchParams.get("path") ?? "";
  try {
    const { body, type } = await readOutput((await params).name, file);
    const download = new URL(request.url).searchParams.get("download") === "1";
    const filename = file.split("/").pop() ?? "output";
    return new Response(body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": "private, max-age=60",
        ...(download ? { "Content-Disposition": `attachment; filename="${filename.replace(/"/g, "")}"` } : {}),
      },
    });
  } catch (error) {
    const status = error instanceof JobError ? error.status : 502;
    return Response.json({ error: error instanceof Error ? error.message : "Read failed." }, { status });
  }
}
