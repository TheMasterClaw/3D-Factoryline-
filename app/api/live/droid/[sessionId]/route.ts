import { requireOwner } from "@/lib/owner";
import { messageDroid, readDroidSession } from "@/lib/factory";

const ID = /^[\w-]{8,80}$/;

type Params = { params: Promise<{ sessionId: string }> };

/** GET: a Droid workstream's status and its latest text messages. */
export async function GET(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const { sessionId } = await params;
  if (!ID.test(sessionId)) return Response.json({ error: "Bad session id." }, { status: 400 });
  const computerId = new URL(request.url).searchParams.get("computerId") || undefined;
  if (computerId && !ID.test(computerId)) return Response.json({ error: "Bad computer id." }, { status: 400 });
  try {
    return Response.json(await readDroidSession(sessionId, computerId));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Factory call failed." }, { status: 502 });
  }
}

/** POST { text, computerId? }: a follow-up instruction to that Droid. */
export async function POST(request: Request, { params }: Params) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const { sessionId } = await params;
  if (!ID.test(sessionId)) return Response.json({ error: "Bad session id." }, { status: 400 });
  const body = (await request.json().catch(() => null)) as { text?: unknown; computerId?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.replace(/\u0000/g, "").trim().slice(0, 12_000) : "";
  if (!text) return Response.json({ error: "Message is empty." }, { status: 400 });
  const computerId = typeof body?.computerId === "string" && body.computerId ? body.computerId : undefined;
  if (computerId && !ID.test(computerId)) return Response.json({ error: "Bad computer id." }, { status: 400 });
  try {
    await messageDroid(sessionId, text, computerId);
    return Response.json({ sent: true });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Factory call failed." }, { status: 502 });
  }
}
