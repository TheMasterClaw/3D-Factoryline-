import { readFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { withRetry } from "./loar-model";

export type SandboxAuth = "token" | "oidc" | "missing";

export type FitRunResult = {
  ok: boolean;
  backend: "sandbox" | "local";
  sandboxId: string | null;
  sandboxName: string | null;
  snapshotId: string | null;
  durationMs: number;
  report: unknown;
  /** Final attempt's front / side / back renders as PNG data URLs, for previews. */
  renders: Record<string, string> | null;
  reason: string;
};

const MAX_RENDER_BYTES = 1_500_000;
const SNAPSHOT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type Creds = { token: string; teamId: string; projectId: string };

export function sandboxCredentials(): Creds | undefined {
  const token = process.env.SANDBOX_ACCESS_TOKEN || process.env.VERCEL_TOKEN;
  const teamId = process.env.SANDBOX_TEAM_ID || process.env.VERCEL_TEAM_ID || process.env.VERCEL_ORG_ID;
  const projectId = process.env.SANDBOX_PROJECT_ID || process.env.VERCEL_PROJECT_ID;
  if (token && teamId && projectId) return { token, teamId, projectId };
  return undefined;
}

export function sandboxAuth(): SandboxAuth {
  if (sandboxCredentials()) return "token";
  // On a Vercel deploy the OIDC token arrives per request (x-vercel-oidc-token), not as an env var.
  if (process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL) return "oidc";
  return "missing";
}

export async function sandboxAvailable(): Promise<boolean> {
  return sandboxAuth() !== "missing";
}

function scrub(text: string, secret?: string): string {
  if (!secret) return text;
  return text.split(secret).join("[redacted]");
}

function lineSink(onLine: (line: string) => void): Writable {
  let pending = "";
  return new Writable({
    write(chunk, _encoding, callback) {
      pending += chunk.toString();
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? "";
      for (const line of parts) {
        if (line.trim()) onLine(line);
      }
      callback();
    },
    final(callback) {
      if (pending.trim()) onLine(pending);
      callback();
    },
  });
}

const BLENDER_PACKAGES =
  "blender python3-numpy libegl1 libegl-mesa0 libgl1-mesa-dri libxi6 libxxf86vm1 libxrender1 libgl1 libsm6 libxext6 libxfixes3";

export type FitJob = {
  /** Shown in logs and used in the sandbox name. */
  name: string;
  /** Rigged character GLB. */
  glb: Uint8Array;
  /** Run equip.py first to add a bow. Wren's stand-in GLB already holds one. */
  equip: boolean;
};

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "job";
}

/**
 * A snapshot this server instance made with Blender installed. Later runs in the same
 * instance boot from it when GREENWOOD_SANDBOX_SNAPSHOT is not set.
 */
let learnedSnapshot: string | null = null;

/** Runs Wren's recorded stand-in GLB, which already holds a bow. */
export async function runWrenFitInSandbox(onLine: (line: string) => void): Promise<FitRunResult> {
  const glb = await readFile(path.join(process.cwd(), "public", "models", "wren-under-test.glb"));
  return runFitInSandbox({ name: "Wren Ashby", glb, equip: false }, onLine);
}

/**
 * Runs Equip (optional) and Fit check for one character inside a Vercel Sandbox.
 * Access-token auth is token + teamId + projectId passed to Sandbox.create,
 * which the SDK prefers over OIDC. A saved snapshot id skips apt-get.
 * snapshot() stops the VM, so the report is read first.
 */
export async function runFitInSandbox(job: FitJob, onLine: (line: string) => void): Promise<FitRunResult> {
  const started = Date.now();
  const creds = sandboxCredentials();
  const auth = sandboxAuth();
  const fail = (reason: string, extra: Partial<FitRunResult> = {}): FitRunResult => ({
    ok: false,
    backend: "local",
    sandboxId: null,
    sandboxName: null,
    snapshotId: null,
    durationMs: Date.now() - started,
    report: null,
    renders: null,
    reason,
    ...extra,
  });
  if (auth === "missing") {
    onLine("Vercel Sandbox did not start. No access token or OIDC token on this host.");
    return fail("Sandbox credentials are not set. Nothing ran in a sandbox.");
  }

  const { Sandbox } = await import("@vercel/sandbox");
  const snapshotId = process.env.GREENWOOD_SANDBOX_SNAPSHOT?.trim() || learnedSnapshot || undefined;
  if (!snapshotId && process.env.VERCEL) {
    // apt-get blender plus the fit check runs past the function's maxDuration (300s on Hobby).
    const line =
      "GREENWOOD_SANDBOX_SNAPSHOT is not set on this deploy, and installing Blender here would outrun the function time limit. " +
      "Run `node --env-file=.env.local --experimental-strip-types scripts/run-fit-sandbox.ts` once, then set the snapshot id it prints.";
    onLine(line);
    return fail(line);
  }
  const name = `gf-${slug(job.name)}-${Date.now().toString(36)}`;
  const sink = lineSink((line) => onLine(scrub(line, creds?.token)));
  let sandbox: InstanceType<typeof Sandbox> | undefined;

  try {
    onLine(snapshotId ? `Creating sandbox ${name} from snapshot ${snapshotId}.` : `Creating sandbox ${name}. Blender is not in the base image, so this boot installs it.`);
    const common = {
      name,
      persistent: false as const,
      timeout: 15 * 60 * 1000,
      ...(creds ?? {}),
    };
    // getOrCreate by name, so a retry after a lost response picks up the sandbox the first
    // attempt already made instead of failing with "name already exists".
    sandbox = await withRetry(
      "Sandbox create",
      () =>
        snapshotId
          ? Sandbox.getOrCreate({
              resume: true,
              ...common,
              networkPolicy: "deny-all",
              source: { type: "snapshot", snapshotId },
            })
          : Sandbox.getOrCreate({
              resume: true,
              ...common,
              networkPolicy: "allow-all",
            }),
      onLine,
    );
    const sessionId = sandbox.currentSession().sessionId;
    const onSandbox = { backend: "sandbox" as const, sandboxId: sessionId, sandboxName: name };
    onLine(`Vercel Sandbox ${sessionId} is up (name ${sandbox.name}).`);

    if (!snapshotId) {
      onLine(`Installing ${BLENDER_PACKAGES}.`);
      const install = await sandbox.runCommand({
        cmd: "bash",
        args: ["-lc", `export DEBIAN_FRONTEND=noninteractive; apt-get update && apt-get install -y ${BLENDER_PACKAGES}`],
        sudo: true,
        timeoutMs: 4 * 60 * 1000,
        stdout: sink,
        stderr: sink,
      });
      if (install.exitCode !== 0) {
        return fail(`Vercel Sandbox ${sessionId} started, but apt-get blender exited ${install.exitCode}. Fit check did not run.`, onSandbox);
      }
    }

    const scripts = path.join(process.cwd(), "scripts", "blender");
    await sandbox.writeFiles([
      { path: "fit_check.py", content: await readFile(path.join(scripts, "fit_check.py")) },
      { path: "equip.py", content: await readFile(path.join(scripts, "equip.py")) },
      { path: "character.glb", content: Buffer.from(job.glb) },
    ]);
    onLine(`Uploaded ${job.name} (${Math.round(job.glb.byteLength / 1024)} KB) and the Blender scripts.`);

    let checked = "character.glb";
    if (job.equip) {
      onLine("Equip: blender --background equip.py --gear bow");
      const equip = await sandbox.runCommand({
        cmd: "blender",
        args: ["--background", "--python-exit-code", "1", "--python", "equip.py", "--", "--character", "character.glb", "--out", "equipped.glb", "--gear", "bow"],
        timeoutMs: 3 * 60 * 1000,
        stdout: sink,
        stderr: sink,
      });
      if (equip.exitCode !== 0) {
        return fail(`Vercel Sandbox ${sessionId}: Equip exited ${equip.exitCode}. Fit check did not run.`, onSandbox);
      }
      checked = "equipped.glb";
    }

    onLine("Fit check: blender --background fit_check.py");
    const fit = await sandbox.runCommand({
      cmd: "blender",
      args: [
        "--background", "--python-exit-code", "1", "--python", "fit_check.py", "--",
        "--character", checked, "--out-dir", "fit-out", "--name", job.name, "--gear", "bow",
        "--note", `Live Vercel Sandbox run ${sessionId}.`,
      ],
      timeoutMs: 8 * 60 * 1000,
      stdout: sink,
      stderr: sink,
    });
    let report: unknown = null;
    let renders: Record<string, string> | null = null;
    if (fit.exitCode === 0) {
      try {
        const raw = await sandbox.fs.readFile("fit-out/report.json", "utf8");
        report = JSON.parse(String(raw));
        onLine("Read fit-out/report.json from the sandbox.");
        renders = await readRenders(sandbox, report);
      } catch (error) {
        onLine(`Blender exited 0 but fit-out/report.json could not be read: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else {
      onLine(`blender exited ${fit.exitCode}.`);
    }

    let madeSnapshot: string | null = snapshotId || null;
    if (!snapshotId && fit.exitCode === 0 && report) {
      onLine("Saving a snapshot with Blender installed so the next job can skip apt-get. This stops the VM.");
      // Finite expiry: until GREENWOOD_SANDBOX_SNAPSHOT is set, every passing run makes a new one.
      const snap = await sandbox.snapshot({ expiration: SNAPSHOT_TTL_MS });
      madeSnapshot = snap.snapshotId;
      learnedSnapshot = madeSnapshot;
      onLine(`Snapshot ${madeSnapshot}. Set GREENWOOD_SANDBOX_SNAPSHOT to that id.`);
      sandbox = undefined;
    }

    const durationMs = Date.now() - started;
    const seconds = Math.round(durationMs / 1000);
    onLine(`Finished in ${seconds}s.`);
    const ok = fit.exitCode === 0 && report !== null;
    return {
      ok,
      ...onSandbox,
      snapshotId: madeSnapshot,
      durationMs,
      report,
      renders,
      reason: ok
        ? `Vercel Sandbox ${sessionId} ran Blender in ${seconds}s.`
        : `Vercel Sandbox ${sessionId} ran, and the fit check did not produce a report (Blender exited ${fit.exitCode}).`,
    };
  } catch (error) {
    const message = scrub(error instanceof Error ? error.message : "Sandbox call failed", creds?.token);
    onLine(message);
    return fail(message);
  } finally {
    await sandbox?.stop().catch(() => undefined);
  }
}

/** Reads the last attempt's renders out of the sandbox. Missing or oversized files are skipped. */
async function readRenders(
  sandbox: { fs: { readFile(path: string): Promise<Buffer> } },
  report: unknown,
): Promise<Record<string, string> | null> {
  const attempts = (report as { attempts?: Array<{ renders?: Record<string, string> }> } | null)?.attempts;
  const files = attempts?.[attempts.length - 1]?.renders;
  if (!files) return null;
  const out: Record<string, string> = {};
  for (const [view, file] of Object.entries(files)) {
    if (!/^[\w.-]+\.png$/.test(file)) continue;
    try {
      const png = await sandbox.fs.readFile(`fit-out/${file}`);
      if (png.byteLength <= MAX_RENDER_BYTES) out[view] = `data:image/png;base64,${png.toString("base64")}`;
    } catch {
      // A missing render does not fail the run.
    }
  }
  return Object.keys(out).length ? out : null;
}
