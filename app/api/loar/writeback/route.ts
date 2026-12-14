import { requireOwner } from "@/lib/owner";
import { GREENWOOD_UNIVERSE } from "@/lib/backlog";
import { ENTITY_ID, writebackEnabled } from "@/lib/loar-model";

export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  if (!writebackEnabled()) {
    return Response.json({
      submitted: false,
      reason: "Write-back is off. It posts to LOAR POST /v1/universes/:id/submissions whenever LOAR_API_KEY is set. Set LOAR_WRITEBACK=false to disable it.",
    });
  }
  const body = (await request.json().catch(() => null)) as { entityId?: string; title?: string; url?: string } | null;
  const entityId = body?.entityId ?? "";
  if (!ENTITY_ID.test(entityId)) return Response.json({ error: "Unknown character." }, { status: 400 });
  const title = (body?.title ?? "").slice(0, 200);
  let url: URL;
  try {
    url = new URL(body?.url ?? "");
  } catch {
    return Response.json({ error: "A public https model URL is required." }, { status: 400 });
  }
  if (url.protocol !== "https:" || url.hostname === "localhost" || url.hostname.endsWith(".local")) {
    return Response.json({ error: "Model URL must be public https." }, { status: 400 });
  }
  const base = (process.env.LOAR_API_BASE_URL || "https://api.loar.fun").replace(/\/$/, "");
  const response = await fetch(`${base}/v1/universes/${GREENWOOD_UNIVERSE}/submissions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.LOAR_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      kind: "model",
      entityId,
      url: url.toString(),
      title: title || "Greenwood fit-check GLB",
      rights: "original",
      notes: "Submitted by 3D Factoryline after a passing fit check. Lands in the owner review queue.",
    }),
  });
  if (!response.ok) return Response.json({ submitted: false, status: response.status }, { status: 502 });
  return Response.json({ submitted: true });
}
