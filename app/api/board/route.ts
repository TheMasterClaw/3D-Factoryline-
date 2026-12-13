import { createHash } from "node:crypto";
import { requireOwner } from "@/lib/owner";
import { readLimits } from "@/lib/limits";
import { boardAvailable } from "@/lib/board";

type TaskIn = { id?: string; name?: string };

/**
 * POST { tasks: [{ id, name }] } (or the older { names: [] }) creates one fit-check task per job
 * on Vercel Board channel `greenwood`, up to MAX_CONCURRENCY. The same set of jobs twice is one write.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  if (!boardAvailable()) {
    return Response.json({
      created: false,
      reason: "Vercel Board uses the deployment OIDC token, or BOARD_TOKEN. The on-page queue is the demo board.",
    });
  }
  const body = (await request.json().catch(() => null)) as { tasks?: TaskIn[]; names?: string[] } | null;
  const input: TaskIn[] = body?.tasks ?? (body?.names ?? []).map((name) => ({ name }));
  const tasks = input
    .map((task, index) => ({
      key: (task.id ?? `job${index}`).replace(/[^\w-]/g, "").slice(0, 64) || `job${index}`,
      text: String(task.name ?? "").slice(0, 180).trim(),
    }))
    .filter((task) => task.text)
    .slice(0, readLimits().maxConcurrency);
  if (!tasks.length) return Response.json({ error: "No task names." }, { status: 400 });
  const keys = new Set(tasks.map((task) => task.key));
  if (keys.size !== tasks.length) return Response.json({ error: "Duplicate job ids." }, { status: 400 });
  const id = "greenwood-" + createHash("sha256").update(tasks.map((task) => `${task.key}:${task.text}`).join("\n")).digest("hex").slice(0, 24);
  try {
    const { board } = await import("@vercel/board");
    const made = await board().as("greenwood").tasks.createMany(
      "greenwood",
      tasks.map((task) => ({
        key: task.key,
        text: `Fit check: ${task.text}`,
        labels: { factory: "greenwood", step: "fit" },
      })),
      { id },
    );
    return Response.json({ created: true, count: made.length, ids: made.map((task) => task.id) });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Vercel Board call failed.";
    return Response.json({ created: false, reason }, { status: 502 });
  }
}
