import { readBoardState, writeBoardState } from "@/lib/board-store";

export const runtime = "nodejs";

export async function GET() {
  try {
    const found = await readBoardState();
    return Response.json(found);
  } catch {
    return Response.json({ storage: "none", state: null, error: "database unreachable" }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Board state must be JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !Array.isArray((body as { jobs?: unknown }).jobs)) {
    return Response.json({ error: "Board state needs a jobs array." }, { status: 400 });
  }
  const raw = JSON.stringify(body);
  if (raw.length > 1_500_000) {
    return Response.json({ error: "Board state is too large." }, { status: 413 });
  }
  try {
    const storage = await writeBoardState(body);
    return Response.json({ storage });
  } catch {
    return Response.json({ storage: "none", error: "database unreachable" }, { status: 503 });
  }
}
