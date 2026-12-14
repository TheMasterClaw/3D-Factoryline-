import { requireOwner } from "@/lib/owner";
import { startBacklogWorkstream } from "@/lib/factory";

const MAX_BRIEF = 12_000;

/**
 * Starts a Factory workstream on the owner's environment or computer with the owner's own brief.
 * Only the app owner gets past requireOwner, so the brief is their words, sent as written.
 * POST { title?, brief }.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { title?: unknown; brief?: unknown } | null;
  const brief = typeof body?.brief === "string" ? body.brief.replace(/\u0000/g, "").trim() : "";
  const title = (typeof body?.title === "string" ? body.title : "").replace(/\u0000/g, "").trim() || "Greenwood backlog";
  if (!brief) return Response.json({ started: false, reason: "Write a brief first." }, { status: 400 });
  if (brief.length > MAX_BRIEF) return Response.json({ started: false, reason: `Brief is over ${MAX_BRIEF} characters.` }, { status: 400 });
  const result = await startBacklogWorkstream(title, brief);
  return Response.json(result, { status: result.started ? 200 : 502 });
}
