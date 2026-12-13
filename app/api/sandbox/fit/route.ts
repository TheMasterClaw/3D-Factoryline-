import { requireOwner } from "@/lib/owner";
import { readLimits } from "@/lib/limits";
import { downloadLoarGlb, ENTITY_ID } from "@/lib/loar-model";
import { downloadTripoRig, TRIPO_TASK_ID } from "@/lib/tripo";
import { acquireShared, releaseShared } from "@/lib/shared-limits";
import { runFitInSandbox, runWrenFitInSandbox, type FitRunResult } from "@/lib/sandbox-fit";

export const runtime = "nodejs";
export const maxDuration = 300; // Vercel Hobby cap; Pro allows up to 800

/** Sandboxes this server instance is running. Hobby allows 10 concurrent sandboxes per account. */
let running = 0;

/**
 * POST {} runs Wren's stand-in GLB.
 * POST { jobId } downloads that Greenwood character's rigged GLB from LOAR, equips a bow, and fit-checks it.
 * POST { tripoTaskId, name } downloads a finished Tripo rig (a body Tripo built), equips a bow, and fit-checks it.
 * Streams log lines and a final result as server-sent events.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const body = (await request.json().catch(() => null)) as { jobId?: string; tripoTaskId?: string; name?: string } | null;
  const jobId = body?.jobId?.trim() || null;
  const tripoTaskId = body?.tripoTaskId?.trim() || null;
  const tripoName = (body?.name ?? "").replace(/[^\w .'#()-]/g, "").trim().slice(0, 80) || "Tripo body";
  if (tripoTaskId && !TRIPO_TASK_ID.test(tripoTaskId)) return Response.json({ error: "Bad Tripo task id." }, { status: 400 });
  if (!tripoTaskId && jobId && !ENTITY_ID.test(jobId)) return Response.json({ error: "Unknown character." }, { status: 400 });
  const cap = Math.min(readLimits().maxConcurrency, readLimits().sandboxHobbyCap);
  if (running >= cap) {
    return Response.json({ error: `${running} sandbox fit checks are already running (cap ${cap}).`, retryAfterMs: 5000 }, { status: 429 });
  }
  // With a shared store the cap holds across every instance; the lease outlives maxDuration so a killed run frees its slot.
  const lease = await acquireShared("sandbox:slots", cap, (maxDuration + 30) * 1000);
  if (lease === false) {
    return Response.json({ error: `${cap} sandbox fit checks are already running across all instances (cap ${cap}).`, retryAfterMs: 5000 }, { status: 429 });
  }
  running += 1;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      // The browser may disconnect (Stop, reload). The sandbox run still finishes and cleans up.
      let open = true;
      const send = (event: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          open = false;
        }
      };
      const log = (line: string) => send({ type: "log", line });
      try {
        let result: FitRunResult;
        if (tripoTaskId) {
          log(`Downloading the rigged GLB from Tripo task ${tripoTaskId}.`);
          const glb = await downloadTripoRig(tripoTaskId);
          result = await runFitInSandbox({ name: tripoName, glb, equip: true }, log);
        } else if (jobId) {
          log("Downloading the rigged GLB from LOAR.");
          const model = await downloadLoarGlb(jobId, log);
          result = await runFitInSandbox({ name: model.name, glb: model.glb, equip: true }, log);
        } else {
          result = await runWrenFitInSandbox(log);
        }
        send({ type: "done", result });
      } catch (error) {
        const line = error instanceof Error ? error.message : "Sandbox stream failed";
        log(line);
        send({
          type: "done",
          result: { ok: false, backend: "local", sandboxId: null, reason: line, durationMs: 0, report: null, renders: null },
        });
      } finally {
        running -= 1;
        await releaseShared("sandbox:slots", lease);
        if (open) controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
