"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { JobDetail, JobSummary } from "@/lib/blender-jobs";

type Character = { id: string; name: string };
type Kind = "greenwood" | "task";

type JobResult = {
  ok?: boolean;
  summary?: string;
  needsHuman?: boolean;
  outputs?: Array<{ path?: string; note?: string }>;
  checks?: Array<{ name?: string; pass?: boolean; detail?: string }>;
  notes?: string[];
  error?: string;
};

const LIVE = new Set(["starting", "running"]);
const IMAGE = /\.(png|jpe?g)$/i;

function fileUrl(name: string, file: string, download = false): string {
  return `/api/blender/jobs/${encodeURIComponent(name)}/file?path=${encodeURIComponent(file)}${download ? "&download=1" : ""}`;
}

function size(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function readJson<T>(response: Response): Promise<T & { error?: string }> {
  return (await response.json().catch(() => ({}))) as T & { error?: string };
}

export function BlenderJobs({ characters }: { characters: Character[] }) {
  const [kind, setKind] = useState<Kind>("greenwood");
  const [character, setCharacter] = useState("wren");
  const [gear, setGear] = useState<"bow" | "sword">("bow");
  const [notes, setNotes] = useState("");
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [ready, setReady] = useState<{ ok: boolean; reason: string | null } | null>(null);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [openName, setOpenName] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, JobDetail | { error: string }>>({});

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

  const loadDetail = useCallback(async (name: string) => {
    const response = await fetch(`/api/blender/jobs/${encodeURIComponent(name)}`, { cache: "no-store" }).catch(() => null);
    if (!response) return;
    const body = await readJson<{ job?: JobDetail }>(response);
    const job = body.job;
    setDetails((all) => ({ ...all, [name]: job ?? { error: body.error ?? `HTTP ${response.status}` } }));
    if (job) setJobs((list) => list.map((item) => (item.name === name ? { ...item, state: job.state, vm: job.vm, title: job.title } : item)));
  }, []);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const anyLive = jobs.some((job) => LIVE.has(job.state));
  useEffect(() => {
    if (!anyLive) return;
    const id = window.setInterval(() => void loadJobs(), 20_000);
    return () => window.clearInterval(id);
  }, [anyLive, loadJobs]);

  const openJob = jobs.find((job) => job.name === openName);
  const openLive = openJob ? LIVE.has(openJob.state) : false;
  useEffect(() => {
    if (!openName) return;
    void loadDetail(openName);
    if (!openLive) return;
    const id = window.setInterval(() => void loadDetail(openName), 8000);
    return () => window.clearInterval(id);
  }, [openName, openLive, loadDetail]);

  async function start() {
    if (kind === "task" && (!title.trim() || !brief.trim())) {
      setNotice("A task needs a title and a brief.");
      return;
    }
    if (!window.confirm("Boot a Vercel Sandbox and run a Factory Droid on this job? It uses Sandbox time and Factory credits.")) return;
    const form = new FormData();
    form.set("kind", kind);
    if (kind === "greenwood") {
      form.set("character", character);
      form.set("gear", gear);
      form.set("notes", notes);
    } else {
      form.set("title", title);
      form.set("brief", brief);
    }
    for (const file of Array.from(fileRef.current?.files ?? [])) form.append("files", file);
    setBusy(true);
    setNotice("Booting the sandbox and starting the Droid…");
    try {
      const response = await fetch("/api/blender/jobs", { method: "POST", body: form });
      const body = await readJson<{ job?: JobSummary }>(response);
      if (!response.ok || !body.job) {
        setNotice(`Job did not start: ${body.error ?? `HTTP ${response.status}`}`);
        return;
      }
      setNotice(`Started ${body.job.name}. The Droid is working in its sandbox.`);
      setJobs((list) => [body.job as JobSummary, ...list.filter((item) => item.name !== body.job?.name)]);
      setOpenName(body.job.name);
      if (kind === "task") {
        setTitle("");
        setBrief("");
      } else {
        setNotes("");
      }
      if (fileRef.current) fileRef.current.value = "";
    } catch (error) {
      setNotice(`Job did not start: ${error instanceof Error ? error.message : "request failed"}`);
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
    if (openName === name) await loadDetail(name);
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
              <option value="greenwood">Greenwood: equip + fit check</option>
              <option value="task">Blender task (free text)</option>
            </select>
          </label>
          {kind === "greenwood" ? (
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
          rows={kind === "task" ? 5 : 2}
          value={kind === "task" ? brief : notes}
          maxLength={kind === "task" ? 8000 : 4000}
          onChange={(event) => (kind === "task" ? setBrief(event.target.value) : setNotes(event.target.value))}
          placeholder={
            kind === "task"
              ? "What should the Droid do in Blender? Inputs, what to deliver, and how you will judge it. e.g. Decimate inputs/helmet.glb to under 5k triangles, keep the silhouette, export out/helmet-lod1.glb."
              : "Optional notes for the Droid, e.g. carry the bow on the back, not in the hand."
          }
          aria-label={kind === "task" ? "Blender task brief" : "Notes for the Droid"}
          style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
          <label className="mono">
            Input files <input ref={fileRef} type="file" multiple accept=".glb,.gltf,.fbx,.obj,.blend,.png,.jpg,.jpeg,.json,.txt" />
          </label>
          <span className="mono">Up to 8 files. A Vercel deploy accepts about 4 MB per request.</span>
          <button className="gold" type="button" onClick={() => void start()} disabled={disabled}>
            {busy ? "Starting…" : "Start Blender job"}
          </button>
        </div>
        {notice ? <p className="mono" style={{ margin: 0 }}>{notice}</p> : null}
        {jobs.length ? (
          <div style={{ display: "grid", gap: 8 }}>
            <h3 className="mono" style={{ margin: "6px 0 0" }}>Jobs</h3>
            {jobs.map((job) => {
              const open = openName === job.name;
              const detail = details[job.name];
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
                  {open ? <JobView name={job.name} detail={detail} /> : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function JobView({ name, detail }: { name: string; detail: JobDetail | { error: string } | undefined }) {
  if (!detail) return <p className="mono">Loading… (a finished job's sandbox takes a few seconds to wake)</p>;
  if ("error" in detail && !("state" in detail)) return <p className="mono">{detail.error}</p>;
  const job = detail as JobDetail;
  const result = (job.result ?? null) as JobResult | null;
  const images = job.files.filter((file) => IMAGE.test(file.path)).slice(0, 12);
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
                  {check.pass ? "pass" : "FAIL"} · {check.name}: {check.detail}
                </li>
              ))}
            </ul>
          ) : null}
          {result.notes?.length ? (
            <ul className="mono" style={{ margin: "6px 0 0" }}>
              {result.notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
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
