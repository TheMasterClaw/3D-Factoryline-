"use client";

import { useEffect, useMemo, useState } from "react";
import type { FitOutcome, QueueJob } from "@/lib/scheduler";

type Result = { sandboxId: string | null; report: unknown; reason: string };
type Attempt = { try: number; pass: boolean; issues: string[]; gear?: { bone: string | null } };
type Scope = "needs-human" | "selected" | "all" | "none";
/** computerId is missing on Droids saved before it was recorded; those read the stored session instead of the computer. */
type SavedDroid = { sessionId: string; computerId?: string; title: string; startedAt: number; jobs: number };
type DroidMessage = { id: string; role: string; text: string };
type DroidState = { status: string; model?: string | null; messages: DroidMessage[]; error?: string };

const DROIDS_KEY = "factoryline.droids.v1";
const MAX_CONTEXT_JOBS = 60;
const REPO = "https://github.com/EcosystemNetwork/3D-Factoryline-";

const PRESETS: Array<{ label: string; text: string }> = [
  {
    label: "Fix the bow fit",
    text:
      "For each character below whose fit check failed, work out why the bow still clips the body after the two auto-fix tries. " +
      "Change scripts/blender/equip.py or scripts/blender/fit_check.py so the bow sits cleanly (hand or back carry), " +
      "re-run the fit check on those characters, and open a pull request with before/after overlap numbers.",
  },
  {
    label: "Build missing bodies",
    text:
      "These characters have no body on LOAR. For each one, write a Tripo text-to-model prompt from their lore " +
      "(name, role, body type, description), and list anything in their LOAR entry that would make a rigged biped hard to generate. " +
      "Do not spend Tripo credits; report the prompts for review.",
  },
  {
    label: "Review and report",
    text:
      "Review the fit-check results below. Group the failures by cause (bone choice, scale, overlap in a pose, missing rig), " +
      "say which fix would clear the most characters, and report back. Do not change code yet.",
  },
];

function loadDroids(): SavedDroid[] {
  try {
    const raw = window.localStorage.getItem(DROIDS_KEY);
    const list = raw ? (JSON.parse(raw) as SavedDroid[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function statusLabel(job: QueueJob, outcome: FitOutcome | undefined): string {
  if (outcome?.state === "pass" || job.status === "passed") return "shipped";
  if (outcome?.state === "fail") return "fit check failed";
  if (outcome?.state === "error") return "run failed";
  if (job.status === "needs-human") return "needs human";
  if (job.status === "running" || job.status === "holding") return "running";
  return "not run yet";
}

/** One line per character: who they are, what is missing, and what the last real run found. */
function contextLine(job: QueueJob, outcome: FitOutcome | undefined, result: Result | undefined): string {
  const attempts = (result?.report as { attempts?: Attempt[] } | null | undefined)?.attempts;
  const last = attempts?.[attempts.length - 1];
  const parts = [
    `${job.name}${job.id.startsWith("prompt-") ? " (typed prompt)" : ` (LOAR ${job.id})`}`,
    `missing: ${job.gaps.join(", ")}`,
    `status: ${statusLabel(job, outcome)}`,
  ];
  if (last) parts.push(`last try ${last.try}: ${last.pass ? "no overlap" : last.issues[0] ?? "failed"}${last.gear?.bone ? `, gear on ${last.gear.bone}` : ""}`);
  else if (outcome && "detail" in outcome && outcome.detail) parts.push(outcome.detail);
  else if (job.hold && job.status === "needs-human") parts.push(job.hold);
  if (result?.sandboxId) parts.push(`sandbox ${result.sandboxId}`);
  return `- ${parts.join(" · ")}`;
}

export function DroidBriefing({
  jobs,
  fit,
  results,
  selectedId,
  enabled,
}: {
  jobs: QueueJob[];
  fit: Record<string, FitOutcome>;
  results: Record<string, Result>;
  selectedId: string | null;
  /** False when FACTORY_API_KEY or a Factory target is missing. */
  enabled: boolean;
}) {
  const [scope, setScope] = useState<Scope>("needs-human");
  const [title, setTitle] = useState("Greenwood backlog");
  const [instructions, setInstructions] = useState("");
  const [withContext, setWithContext] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [droids, setDroids] = useState<SavedDroid[]>([]);
  const [state, setState] = useState<Record<string, DroidState>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [followUp, setFollowUp] = useState("");

  useEffect(() => setDroids(loadDroids()), []);

  const picked = useMemo(() => {
    if (scope === "none") return [];
    if (scope === "selected") return jobs.filter((job) => job.id === selectedId);
    if (scope === "needs-human") return jobs.filter((job) => job.status === "needs-human");
    return jobs;
  }, [scope, jobs, selectedId]);

  const brief = useMemo(() => {
    const parts = [instructions.trim()];
    if (withContext) {
      parts.push(
        [
          "Context: 3D Factoryline takes LOAR's Greenwood characters through Tripo (generate, texture, rig), " +
            "then equips a bow and runs a headless Blender fit check in Vercel Sandbox; only a passing fit check ships.",
          `Code: ${REPO} (scripts/blender/equip.py, scripts/blender/fit_check.py, lib/sandbox-fit.ts).`,
        ].join("\n"),
      );
      if (picked.length) {
        const lines = picked.slice(0, MAX_CONTEXT_JOBS).map((job) => contextLine(job, fit[job.id], results[job.id]));
        if (picked.length > MAX_CONTEXT_JOBS) lines.push(`- …and ${picked.length - MAX_CONTEXT_JOBS} more.`);
        parts.push(`Characters (${picked.length}):\n${lines.join("\n")}`);
      }
    }
    return parts.filter(Boolean).join("\n\n");
  }, [instructions, withContext, picked, fit, results]);

  function droidUrl(droid: SavedDroid): string {
    const base = `/api/live/droid/${encodeURIComponent(droid.sessionId)}`;
    return droid.computerId ? `${base}?computerId=${encodeURIComponent(droid.computerId)}` : base;
  }

  async function refresh(droid: SavedDroid) {
    const { sessionId } = droid;
    try {
      const response = await fetch(droidUrl(droid), { cache: "no-store" });
      const body = (await response.json()) as DroidState & { error?: string };
      setState((map) => ({
        ...map,
        [sessionId]: response.ok
          ? { status: body.status, model: body.model, messages: body.messages }
          : { status: "unknown", model: map[sessionId]?.model, messages: map[sessionId]?.messages ?? [], error: body.error },
      }));
    } catch (error) {
      setState((map) => ({ ...map, [sessionId]: { status: "unknown", messages: map[sessionId]?.messages ?? [], error: error instanceof Error ? error.message : "Read failed." } }));
    }
  }

  // Keep the open Droid's conversation fresh while it works.
  const openDroid = droids.find((droid) => droid.sessionId === openId);
  useEffect(() => {
    if (!openDroid) return;
    void refresh(openDroid);
    const id = window.setInterval(() => void refresh(openDroid), 8000);
    return () => window.clearInterval(id);
    // Re-run only when a different Droid is opened, not on every list change.
  }, [openDroid?.sessionId, openDroid?.computerId]);

  async function send() {
    if (!instructions.trim()) {
      setNotice("Write what the Droid should do first.");
      return;
    }
    if (!window.confirm(`Start a Factory Droid workstream "${title}"${picked.length ? ` on ${picked.length} character(s)` : ""}? This uses Factory credits.`)) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/live/workstream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, brief }),
      });
      const body = (await response.json().catch(() => ({}))) as { started?: boolean; sessionId?: string; computerId?: string; reason?: string; error?: string };
      if (body.started && body.sessionId) {
        const entry: SavedDroid = { sessionId: body.sessionId, computerId: body.computerId, title, startedAt: Date.now(), jobs: picked.length };
        const next = [entry, ...droids].slice(0, 20);
        setDroids(next);
        window.localStorage.setItem(DROIDS_KEY, JSON.stringify(next));
        setOpenId(body.sessionId);
        setNotice(`Droid ${body.sessionId} started.`);
        setInstructions("");
      } else {
        setNotice(`Droid did not start: ${body.reason ?? body.error ?? response.status}`);
      }
    } catch (error) {
      setNotice(`Droid did not start: ${error instanceof Error ? error.message : "request failed"}`);
    } finally {
      setBusy(false);
    }
  }

  async function sendFollowUp(droid: SavedDroid) {
    const text = followUp.trim();
    if (!text) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/live/droid/${encodeURIComponent(droid.sessionId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, computerId: droid.computerId }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (response.ok) {
        setFollowUp("");
        void refresh(droid);
      } else {
        setNotice(`Message not sent: ${body.error ?? response.status}`);
      }
    } finally {
      setBusy(false);
    }
  }

  function forget(sessionId: string) {
    const next = droids.filter((droid) => droid.sessionId !== sessionId);
    setDroids(next);
    window.localStorage.setItem(DROIDS_KEY, JSON.stringify(next));
    if (openId === sessionId) setOpenId(null);
  }

  const counts = {
    "needs-human": jobs.filter((job) => job.status === "needs-human").length,
    selected: jobs.some((job) => job.id === selectedId) ? 1 : 0,
    all: jobs.length,
  };

  return (
    <section className="sample">
      <div className="sample-h">
        <h2>Brief the droids</h2>
        <span className="mono">Factory workstream · model from your Workstream Defaults{enabled ? "" : " · FACTORY_API_KEY or FACTORY_ENVIRONMENT_ID is not set"}</span>
      </div>
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <label className="mono">
            Work on{" "}
            <select className="field" value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
              <option value="needs-human">Needs human ({counts["needs-human"]})</option>
              <option value="selected">Selected character ({counts.selected})</option>
              <option value="all">Whole backlog ({counts.all})</option>
              <option value="none">No characters, just the brief</option>
            </select>
          </label>
          <label className="mono">
            Title <input className="field" value={title} maxLength={120} onChange={(event) => setTitle(event.target.value)} style={{ width: 220 }} />
          </label>
          {PRESETS.map((preset) => (
            <button key={preset.label} className="ghost" type="button" onClick={() => setInstructions(preset.text)}>
              {preset.label}
            </button>
          ))}
        </div>
        <textarea
          className="field"
          rows={5}
          value={instructions}
          maxLength={8000}
          onChange={(event) => setInstructions(event.target.value)}
          placeholder="What should the Droid do? e.g. Fix the bow on every archer that failed, re-run their fit checks, and open a PR."
          aria-label="Droid instructions"
          style={{ width: "100%", resize: "vertical", fontFamily: "inherit" }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
          <label className="mono">
            <input type="checkbox" checked={withContext} onChange={(event) => setWithContext(event.target.checked)} /> Attach project and character context
          </label>
          <span className="mono">{brief.length.toLocaleString()} / 12,000 characters</span>
          <button className="gold" type="button" onClick={() => void send()} disabled={busy || !enabled || !instructions.trim() || brief.length > 12_000}>
            {busy ? "Sending…" : "Send to Droid"}
          </button>
        </div>
        <details>
          <summary className="mono">Preview the full brief</summary>
          <pre className="logline" style={{ whiteSpace: "pre-wrap", maxHeight: 260, overflow: "auto" }}>{brief || "Nothing yet."}</pre>
        </details>
        {notice ? <p className="mono" style={{ margin: 0 }}>{notice}</p> : null}
        {droids.length ? (
          <div style={{ display: "grid", gap: 8 }}>
            <h3 className="mono" style={{ margin: "6px 0 0" }}>Your droids</h3>
            {droids.map((droid) => {
              const live = state[droid.sessionId];
              const open = openId === droid.sessionId;
              return (
                <div key={droid.sessionId} className="sample-tile" style={{ cursor: "default" }}>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
                    <span>
                      <b>{droid.title}</b>{" "}
                      <span className="mono">
                        · {droid.jobs} character(s) · {new Date(droid.startedAt).toLocaleString()} · {droid.sessionId.slice(0, 8)}
                      </span>
                    </span>
                    <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      {live?.model ? <span className="mono">{live.model}</span> : null}
                      {live ? <span className={`pill ${live.status === "running" || live.status === "pending" ? "run" : ""}`}>{live.status}</span> : null}
                      <button className="ghost" type="button" onClick={() => setOpenId(open ? null : droid.sessionId)}>
                        {open ? "Hide" : "Open"}
                      </button>
                      <button className="ghost" type="button" onClick={() => forget(droid.sessionId)} title="Remove from this list. The Droid keeps running on Factory.">
                        Forget
                      </button>
                    </span>
                  </div>
                  {open ? (
                    <>
                      {live?.error ? <p className="mono">{live.error}</p> : null}
                      <pre className="logline" style={{ whiteSpace: "pre-wrap", maxHeight: 320, overflow: "auto" }}>
                        {live
                          ? live.messages.map((message) => `${message.role === "assistant" ? "Droid" : "You"}: ${message.text}`).join("\n\n") || "No messages yet."
                          : "Loading…"}
                      </pre>
                      <form
                        style={{ display: "flex", gap: 8 }}
                        onSubmit={(event) => {
                          event.preventDefault();
                          void sendFollowUp(droid);
                        }}
                      >
                        <input
                          className="field"
                          style={{ flex: 1 }}
                          value={followUp}
                          maxLength={8000}
                          onChange={(event) => setFollowUp(event.target.value)}
                          placeholder="Follow-up instruction for this Droid"
                          aria-label="Follow-up instruction"
                        />
                        <button className="ghost" type="submit" disabled={busy || !followUp.trim()}>
                          Send
                        </button>
                      </form>
                    </>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
