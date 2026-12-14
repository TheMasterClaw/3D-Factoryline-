import { requireOwner } from "@/lib/owner";
import { readLimits } from "@/lib/limits";
import {
  blenderJobsReady,
  greenwoodSpec,
  JobError,
  listJobs,
  MAX_INPUT_BYTES,
  MAX_INPUT_FILES,
  safeFileName,
  startJob,
  type JobInput,
  type JobSpec,
} from "@/lib/blender-jobs";

export const runtime = "nodejs";
export const maxDuration = 300;

function fail(error: unknown): Response {
  const status = error instanceof JobError ? error.status : 502;
  return Response.json({ error: error instanceof Error ? error.message : "Request failed." }, { status });
}

/** GET lists every Blender job sandbox, newest first. */
export async function GET(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  const ready = blenderJobsReady();
  if (!ready.ok) return Response.json({ ready: false, reason: ready.reason, jobs: [] });
  try {
    return Response.json({ ready: true, reason: null, jobs: await listJobs({ settle: true }) });
  } catch (error) {
    return fail(error);
  }
}

async function readUploads(form: FormData): Promise<JobInput[]> {
  const files = form.getAll("files").filter((value): value is File => typeof value === "object" && value !== null && "arrayBuffer" in value);
  if (files.length > MAX_INPUT_FILES) throw new JobError(`At most ${MAX_INPUT_FILES} files per job.`, 400);
  const used = new Set<string>();
  const inputs: JobInput[] = [];
  let total = 0;
  for (const file of files) {
    if (!file.size) continue;
    total += file.size;
    if (total > MAX_INPUT_BYTES) throw new JobError(`Inputs are over ${MAX_INPUT_BYTES / 1_000_000} MB.`, 413);
    let name = safeFileName(file.name);
    while (used.has(name)) name = `1-${name}`;
    used.add(name);
    inputs.push({ name, content: new Uint8Array(await file.arrayBuffer()) });
  }
  return inputs;
}

function field(form: FormData, key: string, max: number): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/**
 * POST multipart form:
 * - kind=task: title, brief, files[] (optional inputs).
 * - kind=greenwood: character ("wren" or a LOAR entity id), gear (bow|sword), notes, files[].
 * Boots a sandbox, starts the Droid, and answers with the job summary.
 */
export async function POST(request: Request) {
  const owner = await requireOwner(request);
  if (!owner.ok) return owner.response;
  try {
    const form = await request.formData().catch(() => {
      throw new JobError("Send the job as a multipart form.", 400);
    });
    const kind = field(form, "kind", 20);
    const uploads = await readUploads(form);
    let spec: JobSpec;
    if (kind === "greenwood") {
      const character = field(form, "character", 64) || "wren";
      const gear = field(form, "gear", 10) === "sword" ? "sword" : "bow";
      spec = await greenwoodSpec({ character, gear, notes: field(form, "notes", 4000), uploads });
    } else if (kind === "task") {
      const title = field(form, "title", 120);
      const brief = field(form, "brief", 8000);
      if (!title || !brief) throw new JobError("A task needs a title and a brief.", 400);
      spec = { kind: "task", title, brief, inputs: uploads };
    } else {
      throw new JobError("kind must be greenwood or task.", 400);
    }
    const cap = Math.min(readLimits().maxConcurrency, readLimits().sandboxHobbyCap);
    const job = await startJob(spec, cap);
    return Response.json({ job }, { status: 201 });
  } catch (error) {
    return fail(error);
  }
}
