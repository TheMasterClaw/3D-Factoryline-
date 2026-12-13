import { requireOwner } from "@/lib/owner";
import { tripoRequest, TRIPO_TASK_ID as TASK_ID } from "@/lib/tripo";
import { takeShared } from "@/lib/shared-limits";

export const runtime = "nodejs";
const BUDGET_PER_MINUTE = 24;
let stamps: number[] = [];

/** 24 Tripo task creations a minute: across all instances with a shared store, else per instance. */
async function withinBudget(): Promise<boolean> {
  const shared = await takeShared("tripo:budget", BUDGET_PER_MINUTE, 60_000);
  if (shared !== null) return shared;
  const now = Date.now();
  stamps = stamps.filter((stamp) => now - stamp < 60_000);
  if (stamps.length >= BUDGET_PER_MINUTE) return false;
  stamps.push(now);
  return true;
}

export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { phase?: string; prompt?: string; taskId?: string } | null;
  const phase = body?.phase;
  const prompt = (body?.prompt ?? "").trim().slice(0, 500);
  const taskId = body?.taskId ?? "";
  if (taskId && !TASK_ID.test(taskId)) return Response.json({ error: "Bad task id." }, { status: 400 });
  // Polls are free on Tripo. Only task creation, which spends credits, counts against the budget.
  if (phase !== "poll" && !(await withinBudget())) return Response.json({ error: "Tripo budget for this minute is used.", retryAfterMs: 5000 }, { status: 429 });
  try {
    if (phase === "poll") {
      if (!taskId) return Response.json({ error: "Task id required." }, { status: 400 });
      const data = await tripoRequest(`/tasks/${taskId}`);
      const output = (data.output ?? {}) as { model_url?: string };
      return Response.json({
        phase,
        status: data.status,
        progress: data.progress,
        taskId: data.task_id,
        type: data.type,
        hasModel: Boolean(output.model_url),
        error: data.error_message ?? null,
      });
    }
    if (phase === "generate") {
      if (!prompt) return Response.json({ error: "Prompt required." }, { status: 400 });
      const data = await tripoRequest("/generation/text-to-model", { prompt, model: "v3.1-20260211", texture: false, pbr: false });
      return Response.json({ phase, taskId: data.task_id });
    }
    if ((phase === "texture" || phase === "rig") && !taskId) return Response.json({ error: "Task id required." }, { status: 400 });
    if (phase === "texture") {
      const data = await tripoRequest("/models/texture", { input: taskId, model: "v3.5-20260815", texture_prompt: { text: prompt || "worn leather" } });
      return Response.json({ phase, taskId: data.task_id });
    }
    if (phase === "rig") {
      const data = await tripoRequest("/animations/rig", { input: taskId, model: "v3.0-20260909", rig_type: "biped", spec: "mixamo", out_format: "glb" });
      return Response.json({ phase, taskId: data.task_id });
    }
    return Response.json({ error: "Unknown phase." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tripo call failed";
    const status = message.includes("429") ? 429 : 502;
    return Response.json({ error: message, retryAfterMs: status === 429 ? 4000 : undefined }, { status });
  }
}
