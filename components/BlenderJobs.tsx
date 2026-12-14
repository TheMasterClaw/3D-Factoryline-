"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { JobDetail, JobSummary } from "@/lib/blender-jobs";
import { DEFAULT_CHARACTER, groupPipelines, STAGES, type PipelineView } from "@/lib/blender-pipeline";

const ModelViewer = dynamic(() => import("./ModelViewer").then((module) => module.ModelViewer), {
  ssr: false,
  loading: () => <p className="mono">Loading the 3D viewer…</p>,
});

type Character = { id: string; name: string };
type Kind = "pipeline" | "greenwood" | "task";

type JobResult = {
  ok?: boolean;
  summary?: string;
  needsHuman?: boolean;
  outputs?: Array<{ path?: string; note?: string }>;
  checks?: Array<{ name?: string; pass?: boolean; detail?: unknown }>;
  notes?: unknown[];
  error?: string;
};

const LIVE = new Set(["starting", "running"]);
const IMAGE = /\.(png|jpe?g)$/i;
const MODEL = /\.glb$/i;
const PIPELINE_LABEL: Record<PipelineView<JobSummary>["state"], string> = {
  running: "running",
  complete: "complete",
  handoff: "starting next stage",
  blocked: "blocked",
  stopped: "stopped",
};

function fileUrl(name: string, file: string, download = false): string {
  return `/api/blender/jobs/${encodeURIComponent(name)}/file?path=${encodeURIComponent(file)}${download ? "&download=1" : ""}`;
}

function size(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function show(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

async function readJson<T>(response: Response): Promise<T & { error?: string }> {
  return (await response.json().catch(() => ({}))) as T & { error?: string };
}

export function BlenderJobs({ characters }: { characters: Character[] }) {
  const [kind, setKind] = useState<Kind>("pipeline");
  const [character, setCharacter] = useState("wren");
  const [gear, setGear] = useState<"bow" | "sword">("bow");
  const [notes, setNotes] = useState("");
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [pipelineTitle, setPipelineTitle] = useState("Greenwood ranger");
  const [description, setDescription] = useState(DEFAULT_CHARACTER);
  const [from, setFrom] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ready, setReady] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [openName, setOpenName] = useState<string | null>(null);
  const [openPipeline, setOpenPipeline] = useState<string | null>(null);
  const jobsRef = useRef(jobs);
  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  const loadJobs = useCallback(async () => {
    const response = await fetch("/api/blender/jobs", { cache: "no-store" }).catch(() => null);
    if (!response) return;
    const body = await readJson<{ ready?: boolean; reason?: string | null; jobs?: JobSummary[] }>(response);
    if (!response.ok) {
      setReady({ ok: false, reason: body.error ?? `HTTP ${response.status}` });
      return;
    }
    setReady({ ok: Boolean(body.ready), reason: body.reason ?? null });
    setJobs(body.jobs ?? []);
  }, []);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const pipelines = groupPipelines(jobs);
  const single = jobs.filter((job) => !job.pipeline);
  // A pipeline waiting on its handoff has no live job, but the next list poll starts the next stage.
  const anyLive = jobs.some((job) => LIVE.has(job.state)) || pipelines.some((item) => item.state === "handoff");
  useEffect(() => {
    if (!anyLive) return;
    const id = window.setInterval(() => void loadJobs(), 20_000);
    return () => window.clearInterval(id);
  }, [anyLive, loadJobs]);

  const onDetail = useCallback(
    (job: JobDetail) => {
      const before = jobsRef.current.find((item) => item.name === job.name);
      const settled = Boolean(before && LIVE.has(before.state) && !LIVE.has(job.state));
      setJobs((list) => list.map((item) => (item.name === job.name ? { ...item, state: job.state, vm: job.vm } : item)));
      // Settling a stage may have started the next one.
      if (settled || job.handoff?.next) void loadJobs();
    },
    [loadJobs],
  );

  async function start() {
    if (kind === "task" && (!title.trim() || !brief.trim())) {
      setNotice("A task needs a title and a brief.");
      return;
    }
    const file = fileRef.current?.files?.[0];
    if (kind === "pipeline" && from > 0 && !file) {
      setNotice(`Starting at ${STAGES[from].label} needs the ${STAGES[from - 1].output} from the stage before.`);
      return;
    }
    const cost =
      kind === "pipeline"
        ? `Start the character pipeline at ${STAGES[from].label}? Each of the ${STAGES.length - from} stages boots its own Vercel Sandbox and runs a Factory Droid (Sandbox time and Factory credits per stage).`
        : "Boot a Vercel Sandbox and run a Factory Droid on this job? It uses Sandbox time and Factory credits.";
    if (!window.confirm(cost)) return;
    const form = new FormData();
    let url = "/api/blender/jobs";
    if (kind === "pipeline") {
      url = "/api/blender/pipelines";
      form.set("title", pipelineTitle);
      form.set("character", description);
      form.set("from", String(from));
      if (from > 0 && file) form.set("file", file);
    } else {
      form.set("kind", kind);
      if (kind === "greenwood") {
        form.set("character", character);
        form.set("gear", gear);
        form.set("notes", notes);
      } else {
        form.set("title", title);
        form.set("brief", brief);
      }
      for (const item of Array.from(fileRef.current?.files ?? [])) form.append("files", item);
    }
    setBusy(true);
    setNotice("Booting the sandbox and starting the Droid…");
    try {
      const response = await fetch(url, { method: "POST", body: form });
      const body = await readJson<{ job?: JobSummary }>(response);
      if (!response.ok || !body.job) {
        setNotice(`Did not start: ${body.error ?? `HTTP ${response.status}`}`);
        return;
      }
      const job = body.job;
      setJobs((list) => [job, ...list.filter((item) => item.name !== job.name)]);
      if (job.pipeline) {
        setNotice(`Started pipeline ${job.pipeline.id} at ${STAGES[job.pipeline.stage].label}. Each stage starts the next one when it passes.`);
        setOpenPipeline(job.pipeline.id);
      } else {
        setNotice(`Started ${job.name}. The Droid is working in its sandbox.`);
        setOpenName(job.name);
      }
      if (kind === "task") {
        setTitle("");
        setBrief("");
      } else if (kind === "greenwood") {
        setNotes("");
      }
      if (fileRef.current) fileRef.current.value = "";
    } catch (error) {
      setNotice(`Did not start: ${error instanceof Error ? error.message : "request failed"}`);
    } finally {
      setBusy(false);
    }
  }

  async function stop(name: string) {
    if (!window.confirm("Stop this job's sandbox? The Droid stops; outputs so far stay readable.")) return;
    const response = await fetch(`/api/blender/jobs/${encodeURIComponent(name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "stop" }),
    });
    const body = await readJson<object>(response);
    setNotice(response.ok ? `Stopped ${name}.` : `Stop failed: ${body.error ?? response.status}`);
    await loadJobs();
  }

  async function remove(name: string) {
    if (!window.confirm("Delete this job's sandbox and all its outputs?")) return;
    const response = await fetch(`/api/blender/jobs/${encodeURIComponent(name)}`, { method: "DELETE" });
    const body = await readJson<object>(response);
    setNotice(response.ok ? `Deleted ${name}.` : `Delete failed: ${body.error ?? response.status}`);
    if (response.ok) {
      setJobs((list) => list.filter((item) => item.name !== name));
      if (openName === name) setOpenName(null);
    }
  }

  async function pipelineAction(id: string, action: "continue" | "stop" | "delete") {
    const ask = {
      continue: "Continue this pipeline? It starts the next stage, or runs the stuck stage again, in a new sandbox (Sandbox time and Factory credits).",
      stop: "Stop the running stage? Its outputs so far stay readable, and Continue runs it again.",
      delete: "Delete every stage's sandbox and all their outputs?",
    }[action];
    if (!window.confirm(ask)) return;
    const response = await fetch(`/api/blender/pipelines/${encodeURIComponent(id)}`, {
      method: action === "delete" ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: action === "delete" ? undefined : JSON.stringify({ action }),
    });
    const body = await readJson<{ handoff?: { note?: string } }>(response);
    if (!response.ok) setNotice(`${action} failed: ${body.error ?? response.status}`);
    else setNotice(action === "continue" ? (body.handoff?.note ?? "Continued.") : action === "stop" ? `Stopped ${id}.` : `Deleted ${id}.`);
    if (response.ok && action === "delete") {
      setJobs((list) => list.filter((item) => item.pipeline?.id !== id));
      if (openPipeline === id) setOpenPipeline(null);
    }
    await loadJobs();
  }

  const disabled = busy || (ready !== null && !ready.ok);

  return (
    <section className="sample" id="blender-jobs">
      <div className="sample-h">
        <h2>Blender jobs</h2>
        <span className="mono">One Vercel Sandbox per job · a Factory Droid drives Blender inside it</span>
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        {ready && !ready.ok ? <p className="mono" style={{ margin: 0 }}>Not ready: {ready.reason}</p> : null}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <label className="mono">
            Job{" "}
            <select className="field" value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
              <option value="pipeline">Character pipeline: model → texture → rig → animate → outfit → gear</option>
              <option value="greenwood">Greenwood: equip + fit check</option>
              <option value="task">Blender task (free text)</option>
            </select>
          </label>
          {kind === "pipeline" ? (
            <>
              <label className="mono">
                Name{" "}
                <input className="field" value={pipelineTitle} maxLength={80} onChange={(event) => setPipelineTitle(event.target.value)} style={{ width: 200 }} />
              </label>
              <label className="mono">
                Start at{" "}
                <select className="field" value={from} onChange={(event) => setFrom(Number(event.target.value))}>
                  {STAGES.map((stage, index) => (
                    <option key={stage.id} value={index}>
                      {index + 1}. {stage.label}
                      {index ? ` (upload ${STAGES[index - 1].output})` : ""}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : kind === "greenwood" ? (
            <>
              <label className="mono">
                Character{" "}
                <select className="field" value={character} onChange={(event) => setCharacter(event.target.value)}>
                  <option value="wren">Wren Ashby (recorded stand-in)</option>
                  {characters.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="mono">
                Gear{" "}
                <select className="field" value={gear} onChange={(event) => setGear(event.target.value as "bow" | "sword")}>
                  <option value="bow">Bow</option>
                  <option value="sword">Sword</option>
                </select>
              </label>
            </>
          ) : (
            <label className="mono">
              Title{" "}
              <input className="field" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} placeholder="Retopo the knight helmet" style={{ width: 260 }} />
            </label>
          )}
        </div>
        <textarea
          className="field"
          rows={kind === "greenwood" ? 2 : kind === "pipeline" ? 3 : 5}
          value={kind === "task" ? brief : kind === "pipeline" ? description : notes}
          maxLength={kind === "task" ? 8000 : kind === "pipeline" ? 2000 : 4000}
          onChange={(event) => (kind === "task" ? setBrief(event.target.value) : kind === "pipeline" ? setDescription(event.target.value) : setNotes(event.target.value))}
          placeholder={
            kind === "task"
              ? "What should the Droid do in Blender? Inputs, what to deliver, and how you will judge it. e.g. Decimate inputs/helmet.glb to under 5k triangles, keep the silhouette, export out/helmet-lod1.glb."
              : kind === "pipeline"
                ? "Describe the character: build, height, proportions, hair, face."
                : "Optional notes for the Droid, e.g. carry the bow on the back, not in the hand."
          }
          aria-label={kind === "task" ? "Blender task brief" : kind === "pipeline" ? "Character description" : "Notes for the Droid"}
          style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
          {kind === "pipeline" ? (
            <label className="mono" style={{ visibility: from > 0 ? "visible" : "hidden" }}>
              {from > 0 ? STAGES[from - 1].output : "GLB"} <input ref={fileRef} type="file" accept=".glb" />
            </label>
          ) : (
            <label className="mono">
              Input files <input ref={fileRef} type="file" multiple accept=".glb,.gltf,.fbx,.obj,.blend,.png,.jpg,.jpeg,.json,.txt" />
            </label>
          )}
          <span className="mono">
            {kind === "pipeline" ? "Each stage passes its GLB to the next. A stage that fails is retried once with the failure as feedback." : "Up to 8 files. A Vercel deploy accepts about 4 MB per request."}
          </span>
          <button className="gold" type="button" onClick={() => void start()} disabled={disabled}>
            {busy ? "Starting…" : kind === "pipeline" ? "Start pipeline" : "Start Blender job"}
          </button>
        </div>
        {notice ? <p className="mono" style={{ margin: 0 }}>{notice}</p> : null}
        {pipelines.length ? (
          <div style={{ display: "grid", gap: 8 }}>
            <h3 className="mono" style={{ margin: "6px 0 0" }}>Character pipelines</h3>
            {pipelines.map((pipeline) => (
              <PipelineCard
                key={pipeline.id}
                pipeline={pipeline}
                open={openPipeline === pipeline.id}
                onToggle={() => setOpenPipeline(openPipeline === pipeline.id ? null : pipeline.id)}
                onAction={(action) => void pipelineAction(pipeline.id, action)}
                onDetail={onDetail}
              />
            ))}
          </div>
        ) : null}
        {single.length ? (
          <div style={{ display: "grid", gap: 8 }}>
            <h3 className="mono" style={{ margin: "6px 0 0" }}>Jobs</h3>
            {single.map((job) => {
              const open = openName === job.name;
              return (
                <div key={job.name} className="sample-tile" style={{ cursor: "default" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                    <span>
                      <b style={{ textTransform: "capitalize" }}>{job.title}</b>{" "}
                      <span className="mono">
                        · {job.kind === "greenwood" ? "Greenwood" : "Task"} · {new Date(job.createdAt).toLocaleString()} · {job.name}
                      </span>
                    </span>
                    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <span className={`pill ${LIVE.has(job.state) ? "run" : ""}`}>{job.state}</span>
                      <button className="ghost" type="button" onClick={() => setOpenName(open ? null : job.name)}>
                        {open ? "Hide" : "Open"}
                      </button>
                      {LIVE.has(job.state) ? (
                        <button className="ghost" type="button" onClick={() => void stop(job.name)}>
                          Stop
                        </button>
                      ) : null}
                      <button className="ghost" type="button" onClick={() => void remove(job.name)} title="Delete the sandbox and its outputs.">
                        Delete
                      </button>
                    </span>
                  </div>
                  {open ? <JobPanel name={job.name} live={LIVE.has(job.state)} onDetail={onDetail} /> : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function PipelineCard({
  pipeline,
  open,
  onToggle,
  onAction,
  onDetail,
}: {
  pipeline: PipelineView<JobSummary>;
  open: boolean;
  onToggle: () => void;
  onAction: (action: "continue" | "stop" | "delete") => void;
  onDetail: (job: JobDetail) => void;
}) {
  const live = pipeline.state === "running";
  // The newest stage that passed is the model worth opening in 3D first.
  const best = [...pipeline.stages].reverse().find((stage) => stage.attempts.some((job) => job.state === "done"));
  return (
    <div className="sample-tile" style={{ cursor: "default" }} id={`pipeline-${pipeline.id}`}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
        <span>
          <b style={{ textTransform: "capitalize" }}>{pipeline.title}</b>{" "}
          <span className="mono">
            · Character pipeline · {new Date(pipeline.createdAt).toLocaleString()} · {pipeline.id}
          </span>
        </span>
        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span className={`pill ${pipeline.state === "complete" ? "" : "run"}`}>{PIPELINE_LABEL[pipeline.state]}</span>
          <button className="ghost" type="button" onClick={onToggle}>
            {open ? "Hide results" : "Open results"}
          </button>
          {live ? (
            <button className="ghost" type="button" onClick={() => onAction("stop")}>
              Stop
            </button>
          ) : null}
          {pipeline.state === "blocked" || pipeline.state === "stopped" || pipeline.state === "handoff" ? (
            <button className="ghost" type="button" onClick={() => onAction("continue")} title="Start the next stage, or run the stuck stage again.">
              Continue
            </button>
          ) : null}
          <button className="ghost" type="button" onClick={() => onAction("delete")} title="Delete every stage's sandbox and outputs.">
            Delete
          </button>
        </span>
      </div>
      <ol style={{ display: "grid", gridTemplateColumns: `repeat(${STAGES.length}, minmax(0, 1fr))`, gap: 6, listStyle: "none", padding: 0, margin: "8px 0 0" }}>
        {pipeline.stages.map((stage) => {
          const latest = stage.attempts[stage.attempts.length - 1];
          const state = latest?.state ?? "not run";
          return (
            <li key={stage.index} className="mono" style={{ border: "1px solid var(--line, #2a3b31)", borderRadius: 8, padding: "6px 8px", opacity: latest ? 1 : 0.5 }}>
              <div>
                {stage.index + 1}. {stage.label}
              </div>
              <div>
                <span className={`pill ${state === "done" ? "" : "run"}`}>{state === "done" ? "passed" : state}</span>
                {stage.attempts.length > 1 ? ` ×${stage.attempts.length}` : ""}
              </div>
            </li>
          );
        })}
      </ol>
      {open ? (
        <div style={{ display: "grid", gap: 14, marginTop: 10 }}>
          {pipeline.stages
            .filter((stage) => stage.attempts.length)
            .map((stage) => {
              const attempts = [...stage.attempts].reverse();
              const [latest, ...older] = attempts;
              return (
                <section key={stage.index} style={{ borderTop: "1px solid var(--line, #2a3b31)", paddingTop: 8 }}>
                  <h4 style={{ margin: "0 0 4px" }}>
                    {stage.index + 1}. {stage.label}{" "}
                    <span className="mono">
                      · {latest.state === "done" ? "passed" : latest.state}
                      {older.length ? ` on attempt ${attempts.length}` : ""} · {latest.name}
                    </span>
                  </h4>
                  <JobPanel name={latest.name} live={LIVE.has(latest.state)} onDetail={onDetail} model={stage.output} autoModel={stage.index === best?.index} />
                  {older.map((job) => (
                    <EarlierAttempt key={job.name} job={job} model={stage.output} onDetail={onDetail} />
                  ))}
                </section>
              );
            })}
        </div>
      ) : null}
    </div>
  );
}

/** Loads only when opened, so older attempts do not wake their sandboxes. */
function EarlierAttempt({ job, model, onDetail }: { job: JobSummary; model: string; onDetail: (job: JobDetail) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <details style={{ marginTop: 6 }} onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary className="mono">
        Earlier attempt {(job.pipeline?.attempt ?? 0) + 1}: {job.state} · {job.name}
      </summary>
      {open ? <JobPanel name={job.name} live={LIVE.has(job.state)} onDetail={onDetail} model={model} /> : null}
    </details>
  );
}

/** Loads one job's detail, and keeps polling while it runs. */
function JobPanel({ name, live, onDetail, model, autoModel = false }: { name: string; live: boolean; onDetail: (job: JobDetail) => void; model?: string; autoModel?: boolean }) {
  const [detail, setDetail] = useState<JobDetail | { error: string } | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const response = await fetch(`/api/blender/jobs/${encodeURIComponent(name)}`, { cache: "no-store" }).catch(() => null);
      if (!response || cancelled) return;
      const body = await readJson<{ job?: JobDetail }>(response);
      if (cancelled) return;
      setDetail(body.job ?? { error: body.error ?? `HTTP ${response.status}` });
      if (body.job) onDetail(body.job);
    };
    void load();
    if (!live) return () => void (cancelled = true);
    const id = window.setInterval(() => void load(), 8000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [name, live, onDetail]);
  return <JobView name={name} detail={detail} model={model} autoModel={autoModel} />;
}

function JobView({ name, detail, model, autoModel }: { name: string; detail: JobDetail | { error: string } | undefined; model?: string; autoModel?: boolean }) {
  const [viewing, setViewing] = useState<string | null>(null);
  const job = detail && "state" in detail ? detail : null;
  const main = job && model ? job.files.find((file) => file.path === `out/${model}`)?.path : undefined;
  useEffect(() => {
    if (autoModel && main) setViewing((current) => current ?? main);
  }, [autoModel, main]);

  if (!detail) return <p className="mono">Loading… (a finished job&apos;s sandbox takes a few seconds to wake)</p>;
  if (!job) return <p className="mono">{"error" in detail ? detail.error : "Unknown job."}</p>;
  const result = (job.result ?? null) as JobResult | null;
  const images = job.files.filter((file) => IMAGE.test(file.path)).slice(0, 36);
  const models = job.files.filter((file) => MODEL.test(file.path));
  const log = [
    ...job.progress.map((line) => `· ${line}`),
    ...job.events.map((event) => (event.kind === "say" ? `Droid: ${event.text}` : event.kind === "tool" ? `→ ${event.text}` : event.kind === "error" ? `✗ ${event.text}` : `  ${event.text}`)),
  ];
  return (
    <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
      <span className="mono">
        VM {job.vm}
        {job.model ? ` · ${job.model}` : ""}
        {job.sessionId ? ` · Droid session ${job.sessionId}` : ""}
        {job.exitCode !== null ? ` · exit ${job.exitCode}` : ""}
      </span>
      {job.reason ? <p className="mono" style={{ margin: 0 }}>{job.reason}</p> : null}
      {job.handoff ? (
        <p className="mono" style={{ margin: 0 }}>
          Next: {job.handoff.note}
          {job.handoff.error ? ` (${job.handoff.error})` : ""}
        </p>
      ) : null}
      {result ? (
        <div>
          <p style={{ margin: "0 0 6px" }}>
            <span className={`pill ${result.ok ? "" : "run"}`}>{result.ok ? "ok" : "not ok"}</span>
            {result.needsHuman ? <span className="pill run" style={{ marginLeft: 6 }}>needs human</span> : null} {result.summary ?? result.error ?? ""}
          </p>
          {result.checks?.length ? (
            <ul className="mono" style={{ margin: 0 }}>
              {result.checks.map((check, index) => (
                <li key={index}>
                  {check.pass ? "pass" : "FAIL"} · {check.name}: {show(check.detail)}
                </li>
              ))}
            </ul>
          ) : null}
          {result.notes?.length ? (
            <ul className="mono" style={{ margin: "6px 0 0" }}>
              {result.notes.map((note, index) => (
                <li key={index}>{show(note)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {models.length ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <span className="mono">3D:</span>
          {models.map((file) => (
            <button key={file.path} className="ghost" type="button" onClick={() => setViewing(viewing === file.path ? null : file.path)}>
              {viewing === file.path ? `Hide ${file.path.replace(/^out\//, "")}` : `View ${file.path.replace(/^out\//, "")} (${size(file.size)})`}
            </button>
          ))}
        </div>
      ) : null}
      {viewing ? <ModelViewer key={viewing} src={fileUrl(name, viewing)} label={viewing.replace(/^out\//, "")} /> : null}
      {images.length ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 8 }}>
          {images.map((file) => (
            <a key={file.path} href={fileUrl(name, file.path)} target="_blank" rel="noreferrer" title={file.path}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={fileUrl(name, file.path)} alt={file.path} loading="lazy" style={{ width: "100%", borderRadius: 8, background: "#000" }} />
              <span className="mono">{file.path.replace(/^out\//, "")}</span>
            </a>
          ))}
        </div>
      ) : null}
      {job.files.length ? (
        <details>
          <summary className="mono">Files ({job.files.length})</summary>
          <ul className="mono" style={{ margin: 0 }}>
            {job.files.map((file) => (
              <li key={file.path}>
                <a href={fileUrl(name, file.path, true)} style={{ textDecoration: "underline" }}>
                  {file.path}
                </a>{" "}
                ({size(file.size)})
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {job.finalText ? <pre className="logline" style={{ whiteSpace: "pre-wrap" }}>{job.finalText}</pre> : null}
      <details open={LIVE.has(job.state)}>
        <summary className="mono">Droid log ({log.length} lines)</summary>
        <pre className="logline" style={{ whiteSpace: "pre-wrap", maxHeight: 360, overflow: "auto" }}>{log.join("\n") || "Nothing yet."}</pre>
      </details>
      {job.errors.length ? (
        <details>
          <summary className="mono">stderr ({job.errors.length} lines)</summary>
          <pre className="logline" style={{ whiteSpace: "pre-wrap", maxHeight: 200, overflow: "auto" }}>{job.errors.join("\n")}</pre>
        </details>
      ) : null}
    </div>
  );
}
