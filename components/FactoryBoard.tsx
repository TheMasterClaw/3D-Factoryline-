"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Backlog, Limits } from "@/lib/types";
import { DroidBriefing } from "./DroidBriefing";
import { counts, isDrained, pickSample, resetJobs, stageOf, stagesFor, tickQueue, TRIPO_STAGES, type FitOutcome, type QueueJob, type RealProgress, type Stage, type TickOptions } from "@/lib/scheduler";

type FitAttempt = {
  try: number;
  pass: boolean;
  issues: string[];
  poses: Record<string, number>;
  fixesApplied: string[];
  renders: { front: string; side: string; back: string };
  gear: { bone: string | null; longestM: number };
};

type FitReport = {
  pass: boolean;
  needsHuman: boolean;
  note: string;
  attempts: FitAttempt[];
};

type Caps = { tripo: boolean; sandbox: boolean; factory: boolean; factoryTarget: boolean; board: boolean };

/** Where a job's rigged body comes from in a real run. */
type BodySource = "loar" | "standin" | "tripo";

const STAGE_LABEL: Record<Stage, string> = {
  generate: "Generate",
  texture: "Texture",
  rig: "Rig",
  equip: "Equip",
  fit: "Fit check",
  ship: "Ship",
};

function seedJobs(backlog: Backlog): QueueJob[] {
  return backlog.jobs.map((job) => ({
    id: job.id,
    name: job.name,
    gaps: job.gaps,
    imageUrl: job.imageUrl,
    wiki: job.wiki,
    description: job.description,
    bodyType: job.bodyType,
    status: "queued",
    stageIndex: -1,
    fitSeen: false,
    hold: null,
  }));
}

export function FactoryBoard({ backlog, limits }: { backlog: Backlog; limits: Limits }) {
  const featuredId = backlog.jobs.find((job) => job.name === "Wren Ashby")?.id ?? backlog.jobs[0]?.id ?? "";
  const [jobs, setJobs] = useState<QueueJob[]>(() => seedJobs(backlog));
  const [active, setActive] = useState(false);
  const [concurrency, setConcurrency] = useState(limits.maxConcurrency);
  const [selectedId, setSelectedId] = useState(featuredId);
  const [prompt, setPrompt] = useState("Greenwood ranger with bow and leather armor");
  const [report, setReport] = useState<FitReport | null>(null);
  const [backends, setBackends] = useState<Record<string, string>>({});
  const [liveLog, setLiveLog] = useState<string[]>([]);
  const [sandboxBusy, setSandboxBusy] = useState(false);
  const [boardBusy, setBoardBusy] = useState(false);
  const [boardNote, setBoardNote] = useState<string | null>(null);
  const sampleMax = Math.max(1, Math.min(backlog.jobs.length, limits.sandboxHobbyCap));
  const [sampleSize, setSampleSize] = useState(() => Math.min(6, sampleMax));
  const [sampleIds, setSampleIds] = useState<ReadonlySet<string> | null>(null);
  const [sampleSummary, setSampleSummary] = useState<string | null>(null);
  /** True while Run sample is the active run; false for Run all (demo replay of the whole backlog). */
  const [sampleRunning, setSampleRunning] = useState(false);
  const [fit, setFit] = useState<Record<string, FitOutcome>>({});
  const [results, setResults] = useState<Record<string, SandboxResult>>({});
  /** Real-run progress per job. A job without an entry is not part of a real run. */
  const [real, setReal] = useState<Record<string, RealProgress>>({});
  /** Finished Tripo rig task per body job, handed to the sandbox fit check. */
  const [rigTasks, setRigTasks] = useState<Record<string, string>>({});
  const [caps, setCaps] = useState<Caps | null>(null);
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const realRef = useRef(real);
  realRef.current = real;
  const rigRef = useRef(rigTasks);
  rigRef.current = rigTasks;
  const runRef = useRef<AbortController | null>(null);
  const startedTripo = useRef(new Set<string>());
  const startedFit = useRef(new Set<string>());
  const log = (line: string) => setLiveLog((lines) => [...lines, line].slice(-160));

  // Restore the queue after a refresh. Runs after hydration so server and client render match.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
    const remote = await fetch("/api/board/state")
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (cancelled) return;
    const saved = remote?.storage === "neon" && remote.state
      ? applySaved(remote.state, backlog)
      : loadBoard(backlog);
    if (saved) {
      setJobs(saved.jobs);
      setFit(saved.fit);
      setResults(saved.results);
      setReal(saved.real);
      setRigTasks(saved.rigTasks);
      setBackends(saved.backends);
      setSampleIds(saved.sampleIds ? new Set(saved.sampleIds) : null);
      setSampleSummary(saved.sampleSummary);
      setSampleRunning(saved.sampleRunning);
      setSampleSize(Math.min(saved.sampleSize, sampleMax));
      setActive(saved.active);
      if (saved.active) {
        // Resume: jobs that reach Equip after the reload start their sandbox from this tab.
        // Work that was in flight when the page closed was marked Needs human by loadBoard.
        runRef.current = new AbortController();
        for (const [id, outcome] of Object.entries(saved.fit)) if (outcome) startedFit.current.add(id);
      }
      const prior = saved.logSummary ?? [];
      if (saved.interrupted.length) {
        setLiveLog([
          ...prior,
          `Page reloaded during a run. ${saved.interrupted.length} sandbox result(s) were not received and are marked Needs human: ${saved.interrupted.join(", ")}. The queue resumed.`,
        ].slice(-40));

      } else if (saved.active) {
        setLiveLog([...prior, "Page reloaded. The queue resumed where it was."].slice(-40));
      } else if (prior.length) {
        setLiveLog(prior);
      }
    }
    setRestored(true);
    })();
    return () => {
      cancelled = true;
    };
    // Only on mount: later backlog changes come with a full page load anyway.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored) return;
    const board = {
      jobs,
      fit,
      results,
      real,
      rigTasks,
      backends,
      sampleIds: sampleIds ? [...sampleIds] : null,
      sampleSummary,
      sampleRunning,
      sampleSize,
      active,
      logSummary: liveLog.slice(-40),
    };
    saveBoard(board);
    const handle = window.setTimeout(() => {
      void fetch("/api/board/state", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(board),
      }).catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(handle);
  }, [restored, jobs, fit, results, real, rigTasks, backends, sampleIds, sampleSummary, sampleRunning, sampleSize, active, liveLog]);

  /** Posts the jobs that have not shipped to Vercel Board as fit-check tasks (up to MAX_CONCURRENCY). */
  async function sendToBoard() {
    const open = jobsRef.current.filter((job) => job.status !== "passed");
    if (!open.length) {
      setBoardNote("Every job has shipped. Nothing to send to Vercel Board.");
      return;
    }
    setBoardBusy(true);
    setBoardNote(null);
    try {
      const response = await fetch("/api/board", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: open.map((job) => ({ id: job.id, name: job.name })) }),
      });
      const body = (await response.json().catch(() => ({}))) as { created?: boolean; count?: number; reason?: string; error?: string };
      setBoardNote(
        body.created
          ? `Vercel Board: ${body.count} fit-check task${body.count === 1 ? "" : "s"} on channel greenwood${open.length > (body.count ?? 0) ? ` (first ${body.count} of ${open.length}, capped by MAX_CONCURRENCY)` : ""}.`
          : `Vercel Board did not take the tasks: ${body.error ?? body.reason ?? `HTTP ${response.status}`}`,
      );
    } catch (error) {
      setBoardNote(`Vercel Board did not take the tasks: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBoardBusy(false);
    }
  }
  function clearBoard() {
    stop();
    window.localStorage.removeItem(BOARD_KEY);
    setJobs(seedJobs(backlog));
    setFit({});
    setResults({});
    setReal({});
    setRigTasks({});
    setBackends({});
    setSampleIds(null);
    setSampleSummary(null);
    setSampleRunning(false);
    setLiveLog([]);
  }

  useEffect(() => {
    fetch("/fitcheck/wren/report.json")
      .then((response) => response.json())
      .then((body: FitReport) => setReport(body))
      .catch(() => setReport(null));
    fetch("/api/capabilities")
      .then((response) => response.json())
      .then((body: Caps) => setCaps(body))
      .catch(() => setCaps(null));
  }, []);

  const opts = useMemo<TickOptions>(
    () => ({
      concurrency,
      tripoMax: limits.tripoMaxConcurrent,
      featuredId,
      featuredPass: Boolean(report?.pass),
      only: sampleRunning && sampleIds ? sampleIds : undefined,
      fit,
      real,
    }),
    [concurrency, limits.tripoMaxConcurrent, featuredId, report?.pass, sampleIds, sampleRunning, fit, real],
  );

  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      const next = tickQueue(jobsRef.current, opts);
      setJobs(next);
      if (!isDrained(next, opts.only)) return;
      setActive(false);
      runRef.current = null;
      const only = opts.only;
      const scope = only ? next.filter((job) => only.has(job.id)) : next;
      const ran = counts(scope);
      const sandboxed = scope.filter((job) => opts.fit?.[job.id] && opts.fit[job.id].state !== "error").length;
      setSampleSummary(
        `${only ? "Sample" : "Full run"} of ${scope.length}: ${ran.passed} shipped, ${ran.needsHuman} need a human${ran.replayed ? `, ${ran.replayed} not run` : ""}. ${sandboxed} ran Blender in Vercel Sandbox.`,
      );
    }, 420);
    return () => window.clearInterval(id);
  }, [active, opts]);

  const tally = counts(jobs);
  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0];
  const needsModel = backlog.jobs.filter((job) => job.gaps.includes("model")).length;
  const sandboxCap = Math.min(concurrency, limits.sandboxHobbyCap);
  const previewIds = useMemo(
    () => (sampleIds ? [...sampleIds] : pickSample(jobs, sampleSize, featuredId)),
    // The pick depends on job ids and gaps, not on status, so a running queue does not reshuffle it.
    [sampleIds, sampleSize, featuredId, jobs.length],
  );

  function bodySource(job: QueueJob): BodySource {
    if (job.id === featuredId) return "standin";
    return job.gaps.includes("model") || job.gaps.includes("rig") ? "tripo" : "loar";
  }

  /** A real run can produce a fit-checked result for this job with the keys this server has. */
  function canRunReal(job: QueueJob): boolean {
    return bodySource(job) !== "tripo" || Boolean(caps?.tripo);
  }

  function realEntry(job: QueueJob): RealProgress {
    const source = bodySource(job);
    if (source === "standin") return { done: ["generate", "texture", "rig"] };
    if (source === "tripo" && !caps?.tripo) return { done: [], error: "TRIPO_API_KEY is not set, so Tripo could not build a body." };
    return { done: [] };
  }

  /** Starts a real run over `ids` (null means every job). The queue decides when each job's work starts. */
  function startRun(ids: ReadonlySet<string> | null) {
    runRef.current?.abort();
    runRef.current = new AbortController();
    startedTripo.current = new Set();
    startedFit.current = new Set();
    const reset = resetJobs(jobsRef.current);
    const scope = ids ? reset.filter((job) => ids.has(job.id)) : reset;
    const nextReal = Object.fromEntries(scope.map((job) => [job.id, realEntry(job)]));
    setReal(nextReal);
    setRigTasks({});
    setFit({});
    setResults({});
    setBackends({});
    setSampleIds(ids);
    setSampleSummary(null);
    setSampleRunning(Boolean(ids));
    const tripoJobs = scope.filter((job) => bodySource(job) === "tripo").length;
    setLiveLog([
      `Real run: ${scope.length} jobs, ${Math.min(concurrency, limits.sandboxHobbyCap)} Vercel Sandboxes at a time.`,
      tripoJobs ? (caps?.tripo ? `${tripoJobs} need a body from Tripo, ${limits.tripoMaxConcurrent} at a time.` : `${tripoJobs} need a body, but TRIPO_API_KEY is not set. They go to Needs human.`) : null,
      scope.some((job) => job.id === featuredId) ? "Wren Ashby uses the CC0 stand-in body, so Tripo is skipped for her." : null,
    ].filter((line): line is string => !!line));
    setJobs(tickQueue(reset, { ...opts, only: ids ?? undefined, fit: {}, real: nextReal }));
    setActive(true);
  }

  function runSample() {
    startRun(new Set(pickSample(resetJobs(jobsRef.current), sampleSize, featuredId)));
  }

  function runAll() {
    const all = jobsRef.current;
    const bodies = all.filter((job) => bodySource(job) === "tripo").length;
    const message =
      `Run all ${all.length} jobs for real? This starts up to ${all.length} Vercel Sandbox runs, ${Math.min(concurrency, limits.sandboxHobbyCap)} at a time` +
      (bodies && caps?.tripo ? `, and spends Tripo credits on ${bodies} new bodies.` : ".");
    if (!window.confirm(message)) return;
    startRun(null);
  }

  // Dispatcher: when the queue moves a real job onto a stage, start the work for that stage.
  useEffect(() => {
    const controller = runRef.current;
    if (!active || !controller || controller.signal.aborted) return;
    for (const job of jobs) {
      if (job.status !== "running") continue;
      const progress = realRef.current[job.id];
      if (!progress || progress.error) continue;
      const stage = stageOf(job);
      // A job that starts on Generate sits there for one tick even when its body needs no Tripo
      // (Wren's stand-in marks those stages done), so only start Tripo for real Tripo bodies.
      if (stage && TRIPO_STAGES.has(stage) && !progress.done.includes(stage) && bodySource(job) === "tripo" && !startedTripo.current.has(job.id)) {
        startedTripo.current.add(job.id);
        void runTripo(job, controller.signal);
      }
      if ((stage === "equip" || stage === "fit") && !startedFit.current.has(job.id)) {
        startedFit.current.add(job.id);
        void runFit(job, controller.signal);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, active]);

  /** Generate → Texture → Rig on Tripo for one job. Marks each stage done as Tripo finishes it. */
  async function runTripo(job: QueueJob, signal: AbortSignal) {
    const who = shortName(job.name);
    const text = tripoPrompt(job);
    let taskId = "";
    let phase: "generate" | "texture" | "rig" = "generate";
    try {
      for (phase of ["generate", "texture", "rig"] as const) {
        const created = await stepCall({ phase, prompt: text, taskId: phase === "generate" ? undefined : taskId }, signal);
        taskId = String(created.taskId ?? "");
        if (!taskId) throw new Error(`Tripo returned no task id for ${phase}.`);
        log(`${who}: Tripo ${phase} task ${taskId}.`);
        const current = phase;
        await pollTripo(taskId, signal, (progress) => setBackends((map) => ({ ...map, [job.id]: `Tripo ${current} ${progress}%` })));
        if (current === "rig") setRigTasks((map) => ({ ...map, [job.id]: taskId }));
        rigRef.current = current === "rig" ? { ...rigRef.current, [job.id]: taskId } : rigRef.current;
        setReal((map) => ({ ...map, [job.id]: { done: [...(map[job.id]?.done ?? []), current] } }));
      }
      log(`${who}: Tripo body is rigged (${taskId}).`);
    } catch (error) {
      const message = signal.aborted ? "Stopped before Tripo finished." : error instanceof Error ? error.message : "Tripo call failed.";
      log(`${who}: Tripo ${phase} failed. ${message}`);
      setReal((map) => ({ ...map, [job.id]: { done: map[job.id]?.done ?? [], error: `Tripo ${phase} failed: ${message}` } }));
      setBackends((map) => ({ ...map, [job.id]: `Tripo ${phase} failed` }));
    }
  }

  /** Equip + Fit check in a Vercel Sandbox for one job. */
  async function runFit(job: QueueJob, signal: AbortSignal) {
    const who = shortName(job.name);
    const source = bodySource(job);
    const rigTask = rigRef.current[job.id];
    const body = source === "standin" ? {} : source === "tripo" ? { tripoTaskId: rigTask, name: job.name } : { jobId: job.id };
    if (source === "tripo" && !rigTask) {
      setFit((map) => ({ ...map, [job.id]: { state: "error", detail: "No finished Tripo rig to check." } }));
      return;
    }
    setFit((map) => ({ ...map, [job.id]: { state: "running" } }));
    setBackends((map) => ({ ...map, [job.id]: "Vercel Sandbox starting…" }));
    const result = await streamFit(body, (line) => log(`${who}: ${line}`), signal);
    setFit((map) => ({ ...map, [job.id]: outcomeOf(result) }));
    setResults((map) => ({ ...map, [job.id]: result }));
    setBackends((map) => ({ ...map, [job.id]: backendLabel(result) }));
    if (job.id === featuredId) {
      const fitReport = result.report as FitReport | null;
      if (fitReport && Array.isArray(fitReport.attempts)) setReport(fitReport);
    }
  }

  function stop() {
    setActive(false);
    if (runRef.current) {
      runRef.current.abort();
      runRef.current = null;
      log("Stopped. No new sandbox or Tripo task starts. Ones already running finish on the server.");
    }
  }

  async function runSandbox(jobId: string) {
    if (sandboxBusy) return;
    setSandboxBusy(true);
    setLiveLog(["Starting Vercel Sandbox…"]);
    setSelectedId(jobId);
    try {
      const result = await streamFit({}, (line) => setLiveLog((lines) => [...lines, line].slice(-80)));
      setBackends((current) => ({ ...current, [jobId]: backendLabel(result) }));
      const fitReport = result.report as FitReport | null;
      if (fitReport && Array.isArray(fitReport.attempts)) setReport(fitReport);
    } finally {
      setSandboxBusy(false);
    }
  }

  function addPrompt(event: React.FormEvent) {
    event.preventDefault();
    const name = prompt.trim();
    if (!name) return;
    const job: QueueJob = {
      id: `prompt-${Date.now()}`,
      name,
      gaps: ["model", "texture", "rig", "gear"],
      imageUrl: null,
      wiki: null,
      description: "Typed prompt. Tripo builds this body from the prompt text.",
      bodyType: null,
      status: "queued",
      stageIndex: -1,
      fitSeen: false,
      hold: null,
    };
    setJobs((current) => [job, ...current]);
    if (active && !sampleRunning) setReal((map) => ({ ...map, [job.id]: realEntry(job) }));
    setSelectedId(job.id);
  }

  const columns: Stage[] = ["generate", "texture", "rig", "equip", "fit", "ship"];
  const [showPrompt, setShowPrompt] = useState(false);
  const telemetry = [
    `local: Running ${tally.running} / queued ${tally.queued}. Tripo lane ${tally.tripo}/${limits.tripoMaxConcurrent}.`,
    tally.needsHuman ? `local: ${tally.needsHuman} fit check needs a human. Those cards are not shipped.` : "local: no fit check is waiting on a person.",
    sampleRunning && sampleIds && active ? `local: sample run, ${sampleIds.size} of ${jobs.length} jobs. The rest stay queued.` : null,
    sampleSummary ? `local: ${sampleSummary}` : null,
    backlog.warning ? `local: ${backlog.warning}` : `local: backlog source ${backlog.source} LOAR entities.list.`,
    ...liveLog,
  ].filter((line): line is string => !!line);

  return (
    <>
      <section className="hero">
        <div>
          <p className="kicker">Greenwood pipeline · Live factory</p>
          <h1 className="headline">
            {tally.running} Droids are building Greenwood characters. <span className="wait">{tally.queued} are waiting,</span>{" "}
            <span className="need">{tally.needsHuman} needs you.</span>
          </h1>
        </div>
        <div className="toolbar">
          <label className="field-label" title="MAX_CONCURRENCY">
            <span>Max at once</span>
            <input
              className="field"
              style={{ width: 72 }}
              type="number"
              min={1}
              max={limits.maxConcurrency}
              value={concurrency}
              onChange={(event) => setConcurrency(Math.min(limits.maxConcurrency, Math.max(1, Number(event.target.value) || 1)))}
            />
          </label>
          <label className="field-label">
            <span>Sample size</span>
            <input
              className="field"
              style={{ width: 64 }}
              type="number"
              min={1}
              max={sampleMax}
              value={sampleSize}
              onChange={(event) => setSampleSize(Math.min(sampleMax, Math.max(1, Number(event.target.value) || 1)))}
            />
          </label>
          <button className="ghost" type="button" onClick={runSample} disabled={active} title="Real run of a small sample: Tripo for missing bodies, then Equip and Fit check in Vercel Sandbox.">
            Run sample
          </button>
          <button className="gold" type="button" onClick={runAll} disabled={active} title="Real run of the whole backlog under MAX_CONCURRENCY and the Tripo lane.">
            Run all {jobs.length}
          </button>
          <button
            className="ghost"
            type="button"
            onClick={() => void sendToBoard()}
            disabled={boardBusy || (caps ? !caps.board : false)}
            title={caps && !caps.board ? "Vercel Board needs a Vercel deploy (OIDC) or BOARD_TOKEN." : "Create a fit-check task on Vercel Board channel greenwood for each job that has not shipped."}
          >
            {boardBusy ? "Sending…" : "Send to Vercel Board"}
          </button>
          <span className="toolbar-sep" aria-hidden="true" />
          <button className="quiet" type="button" onClick={stop} disabled={!active && !runRef.current}>
            Stop
          </button>
          <button className="quiet" type="button" onClick={clearBoard} title="The board is saved in this browser and survives a refresh. This clears it back to the LOAR backlog.">
            Reset board
          </button>
          <button className="quiet" type="button" onClick={() => setShowPrompt((value) => !value)} aria-expanded={showPrompt}>
            + New character
          </button>
        </div>
      </section>
      {showPrompt ? (
        <form className="prompt" onSubmit={addPrompt}>
          <input value={prompt} onChange={(event) => setPrompt(event.target.value)} aria-label="Optional character prompt" placeholder="Describe a new character, e.g. a one-eyed friar with a quarterstaff" maxLength={200} autoFocus />
          <button className="gold" type="submit">Add prompt</button>
        </form>
      ) : null}
      <div className="chips">
        <div className="chip-row">
          <div className="chip"><span>Backlog</span><b>{backlog.jobs.length}</b></div>
          <div className="chip run"><span>Running</span><b>{tally.running}</b></div>
          <div className="chip"><span>Queued</span><b>{tally.queued}</b></div>
          <div className="chip"><span>Shipped</span><b>{tally.passed}</b></div>
          <div className="chip human"><span>Needs human</span><b>{tally.needsHuman}</b></div>
        </div>
      </div>
      {boardNote ? (
        <p className="mono" style={{ marginTop: 0 }} role="status">
          {boardNote}
        </p>
      ) : null}
      {sampleSummary ? (
        <p className="mono" style={{ marginTop: 0 }}>
          {sampleSummary}
        </p>
      ) : null}
      <p className="mono" style={{ color: "rgba(244,241,232,0.7)", marginTop: 0 }}>
        {needsModel} need a body. {backlog.jobs.length - needsModel} need gear. Tripo starts are {limits.tripoMinIntervalMs}ms apart.{" "}
        {caps && !caps.tripo ? "TRIPO_API_KEY is not set, so bodies cannot be built. " : ""}
        {caps && !caps.sandbox ? "Sandbox credentials are not set, so nothing can be fit-checked. " : ""}
        Cards say local until a sandbox run returns an id.
      </p>
      <SamplePreview
        jobs={previewIds.map((id) => jobs.find((job) => job.id === id)).filter((job): job is QueueJob => !!job)}
        started={!!sampleIds || Object.keys(fit).length > 0}
        canRunReal={canRunReal}
        bodySource={bodySource}
        fit={fit}
        results={results}
        selectedId={selected?.id ?? null}
        onSelect={setSelectedId}
      />
      <section className="columns">
        {columns.map((column) => {
          const inColumn = jobs.filter((job) => columnFor(job) === column);
          return (
            <div className="column" key={column}>
              <div className="column-h">
                <h2>{STAGE_LABEL[column]}</h2>
                <span className="count">{inColumn.length}</span>
              </div>
              <div className="stack">
                {inColumn.length === 0 ? <p className="empty">Nothing at this stage</p> : null}
                {inColumn.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    selected={job.id === selected?.id}
                    backend={backends[job.id] ?? "local"}
                    onSelect={() => setSelectedId(job.id)}
                  />
                ))}
              </div>
            </div>
          );
        })}
      </section>
      {selected ? (
        <div className="selbar">
          <p>
            <span className="selbar-k">Selected</span> <b>{selected.name}</b>
            <span className="selbar-hold">{selected.hold ?? "No hold."}</span>
          </p>
          <div className="selbar-actions">
            {selected.id === featuredId ? (
              <button className="ghost" type="button" onClick={() => void runSandbox(selected.id)} disabled={sandboxBusy}>
                {sandboxBusy ? "Sandbox running…" : "Run fit check in Vercel Sandbox"}
              </button>
            ) : null}
            <a className="quiet" href={selected.name === "Wren Ashby" ? "/characters/wren-ashby" : `/characters/${selected.id}`}>Open fit check →</a>
          </div>
        </div>
      ) : null}
      <DroidBriefing jobs={jobs} fit={fit} results={results} selectedId={selected?.id ?? null} enabled={caps ? caps.factory && caps.factoryTarget : true} />
      <section className="telemetry">
        <h2>Live droid telemetry</h2>
        <pre className="logline">{telemetry.join("\n")}</pre>
      </section>
    </>
  );
}

const BOARD_KEY = "factoryline.board.v2";

type SavedBoard = {
  jobs: QueueJob[];
  fit: Record<string, FitOutcome>;
  results: Record<string, SandboxResult>;
  real: Record<string, RealProgress>;
  rigTasks: Record<string, string>;
  backends: Record<string, string>;
  sampleIds: string[] | null;
  sampleSummary: string | null;
  sampleRunning: boolean;
  sampleSize: number;
  active: boolean;
  logSummary?: string[];
};

/** Saves the board; drops render images first if the browser's storage is full. */
function saveBoard(board: SavedBoard) {
  try {
    window.localStorage.setItem(BOARD_KEY, JSON.stringify(board));
  } catch {
    const lean = Object.fromEntries(Object.entries(board.results).map(([id, result]) => [id, { ...result, renders: null }]));
    try {
      window.localStorage.setItem(BOARD_KEY, JSON.stringify({ ...board, results: lean }));
    } catch {
      // Storage unavailable (private mode or full). The board still works; it just won't survive a refresh.
    }
  }
}

/**
 * Loads a saved board and lines it up with the current backlog: jobs that left the backlog
 * are dropped, new ones are queued, typed prompts are kept. A sandbox that was still running
 * when the page closed cannot report back to this tab, so it becomes an error (Needs human).
 */
function loadBoard(backlog: Backlog): (SavedBoard & { interrupted: string[] }) | null {
  try {
    const raw = window.localStorage.getItem(BOARD_KEY);
    if (!raw) return null;
    return applySaved(JSON.parse(raw), backlog);
  } catch {
    return null;
  }
}

function applySaved(raw: unknown, backlog: Backlog): (SavedBoard & { interrupted: string[] }) | null {
  let saved: SavedBoard;
  try {
    saved = raw as SavedBoard;
    if (!saved || !Array.isArray(saved.jobs)) return null;
  } catch {
    return null;
  }
  const byId = new Map(saved.jobs.map((job) => [job.id, job]));
  const fresh = seedJobs(backlog);
  const prompts = saved.jobs.filter((job) => job.id.startsWith("prompt-"));
  const jobs = [...prompts, ...fresh.map((job) => {
    const old = byId.get(job.id);
    return old ? { ...job, status: old.status, stageIndex: old.stageIndex, fitSeen: old.fitSeen, hold: old.hold } : job;
  })];
  const ids = new Set(jobs.map((job) => job.id));
  const interrupted: string[] = [];
  const fit: Record<string, FitOutcome> = {};
  for (const [id, outcome] of Object.entries(saved.fit ?? {})) {
    if (!ids.has(id)) continue;
    if (outcome.state === "running") {
      fit[id] = { state: "error", detail: "Page reloaded while this sandbox ran; its result never reached this tab. Run it again." };
      interrupted.push(jobs.find((job) => job.id === id)?.name ?? id);
    } else {
      fit[id] = outcome;
    }
  }
  const backends = { ...(saved.backends ?? {}) };
  for (const name of interrupted) {
    const id = jobs.find((job) => job.name === name)?.id;
    if (id) backends[id] = "Vercel Sandbox result lost on reload";
  }
  // A Tripo chain that was mid-flight cannot be picked up again from a new tab without
  // re-spending credits, so it becomes Needs human.
  const real: Record<string, RealProgress> = {};
  for (const [id, progress] of Object.entries(saved.real ?? {})) {
    const job = jobs.find((item) => item.id === id);
    if (!job) continue;
    const stage = stageOf(job);
    const midTripo = !progress.error && (job.status === "running" || job.status === "holding") && !!stage && TRIPO_STAGES.has(stage);
    if (midTripo) {
      real[id] = { done: progress.done, error: "Page reloaded while Tripo ran; its result never reached this tab. Run it again." };
      interrupted.push(job.name);
      backends[id] = "Tripo result lost on reload";
    } else {
      real[id] = progress;
    }
  }
  return {
    ...saved,
    jobs,
    fit,
    backends,
    results: saved.results ?? {},
    real,
    rigTasks: saved.rigTasks ?? {},
    sampleIds: saved.sampleIds?.filter((id) => ids.has(id)) ?? null,
    interrupted,
  };
}

type SandboxResult = {
  ok: boolean;
  backend: string;
  sandboxId: string | null;
  durationMs: number;
  reason: string;
  report: unknown;
  renders?: Record<string, string> | null;
};

type FitBody = { jobId?: string; tripoTaskId?: string; name?: string };

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Stopped."));
    const id = window.setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      window.clearTimeout(id);
      reject(new Error("Stopped."));
    }, { once: true });
  });
}

function shortName(name: string): string {
  return name.replace(/\s*\(.*\)$/, "");
}

/** Prompt for Tripo built from the LOAR entry, so the body matches the character. */
function tripoPrompt(job: QueueJob): string {
  const parts = [job.name.replace(/\s*\(.*\)$/, ""), job.bodyType, job.description].filter(Boolean);
  return `Full-body humanoid character in a T-pose, medieval Greenwood outlaw. ${parts.join(". ")}`.slice(0, 500);
}

/** One /api/live/step call. Waits out the route's per-minute budget (429) instead of failing. */
async function stepCall(body: { phase: string; prompt?: string; taskId?: string }, signal: AbortSignal): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetch("/api/live/step", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status === 429) {
      await sleep(Number(json.retryAfterMs) || 5000, signal);
      continue;
    }
    if (!response.ok) throw new Error(String(json.error ?? `Step route returned ${response.status}.`));
    return json;
  }
  throw new Error("Tripo stayed rate limited.");
}

/** Polls a Tripo task every 5s until it succeeds. Failed, cancelled, banned, or expired tasks throw. */
async function pollTripo(taskId: string, signal: AbortSignal, onProgress: (progress: number) => void): Promise<void> {
  const deadline = Date.now() + 20 * 60 * 1000;
  while (Date.now() < deadline) {
    await sleep(5000, signal);
    const data = await stepCall({ phase: "poll", taskId }, signal);
    const status = String(data.status ?? "");
    if (typeof data.progress === "number") onProgress(data.progress);
    if (status === "success") return;
    if (["failed", "cancelled", "banned", "expired"].includes(status)) {
      throw new Error(`Tripo task ${status}${data.error ? `: ${String(data.error)}` : ""}.`);
    }
  }
  throw new Error("Tripo task took over 20 minutes.");
}

/**
 * POSTs /api/sandbox/fit and reads its server-sent events until the final result.
 * {} runs Wren's stand-in, { jobId } a LOAR character, { tripoTaskId, name } a Tripo body.
 * When every sandbox slot on the server is busy (429), waits and tries again.
 */
async function streamFit(body: FitBody, onLine: (line: string) => void, signal?: AbortSignal): Promise<SandboxResult> {
  const failed = (reason: string): SandboxResult => ({ ok: false, backend: "local", sandboxId: null, durationMs: 0, reason, report: null });
  try {
    let response: Response | null = null;
    for (let attempt = 0; attempt < 120; attempt += 1) {
      response = await fetch("/api/sandbox/fit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal,
      });
      if (response.status !== 429) break;
      const busy = (await response.json().catch(() => ({}))) as { retryAfterMs?: number };
      await sleep(busy.retryAfterMs || 5000, signal);
    }
    if (!response || !response.ok || !response.body) {
      if (!response) return failed("Sandbox route did not answer.");
      const text = await response.text();
      onLine(text || `Sandbox route returned ${response.status}.`);
      return failed(text || `Sandbox route returned ${response.status}.`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result: SandboxResult | null = null;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        const data = event.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("");
        if (!data) continue;
        const parsed = JSON.parse(data) as { type?: string; line?: string; result?: SandboxResult };
        if (parsed.type === "log" && parsed.line) onLine(parsed.line);
        if (parsed.type === "done" && parsed.result) {
          result = parsed.result;
          if (result.reason) onLine(result.reason);
        }
      }
    }
    return result ?? failed("Sandbox stream ended without a result.");
  } catch (error) {
    const message = signal?.aborted ? "Stopped before this sandbox finished." : error instanceof Error ? error.message : "Sandbox stream failed";
    onLine(message);
    return failed(message);
  }
}

function outcomeOf(result: SandboxResult): FitOutcome {
  const report = result.report as FitReport | null;
  if (!result.ok || !report) return { state: "error", detail: result.reason };
  if (report.pass) return { state: "pass" };
  const last = report.attempts[report.attempts.length - 1];
  return { state: "fail", detail: last?.issues[0] ?? "" };
}

function backendLabel(result: SandboxResult): string {
  if (result.backend !== "sandbox" || !result.sandboxId) return "local";
  return `Vercel Sandbox ${result.sandboxId} · ${Math.round(result.durationMs / 1000)}s`;
}

function SamplePreview({
  jobs,
  started,
  canRunReal,
  bodySource,
  fit,
  results,
  selectedId,
  onSelect,
}: {
  jobs: QueueJob[];
  started: boolean;
  canRunReal: (job: QueueJob) => boolean;
  bodySource: (job: QueueJob) => BodySource;
  fit: Record<string, FitOutcome>;
  results: Record<string, SandboxResult>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const real = jobs.filter(canRunReal).length;
  return (
    <section className="sample">
      <div className="sample-h">
        <h2>{started ? "Sample run" : "Sample preview"}</h2>
        <span className="mono">
          {jobs.length} characters · {real} can be fit-checked for real{jobs.length - real ? ` · ${jobs.length - real} need a Tripo key` : ""}
          {started ? "" : " · nothing has started"}
        </span>
      </div>
      <div className="sample-grid">
        {jobs.map((job) => {
          const isReal = canRunReal(job);
          const outcome = fit[job.id];
          const result = results[job.id];
          const report = result?.report as FitReport | null | undefined;
          const last = report?.attempts[report.attempts.length - 1];
          const overlap = last ? Math.max(0, ...Object.values(last.poses)) : null;
          const source = bodySource(job);
          const plan = !isReal
            ? "Needs a body from Tripo · TRIPO_API_KEY not set"
            : source === "standin"
              ? "CC0 stand-in body → Fit check in Vercel Sandbox"
              : source === "tripo"
                ? "Tripo body → Equip bow → Fit check in Vercel Sandbox"
                : "LOAR rig → Equip bow → Fit check in Vercel Sandbox";
          const [label, kind] = !started
            ? ["Not started", ""]
            : outcome?.state === "running"
              ? ["Blender running", "run"]
              : outcome?.state === "pass"
                ? ["Passed", "ok"]
                : outcome?.state === "fail"
                  ? ["Needs human", "human"]
                  : outcome?.state === "error"
                    ? ["Run failed", "bad"]
                    : job.status === "needs-human"
                      ? ["Needs human", "human"]
                      : job.status === "replayed"
                        ? ["Not run", ""]
                        : job.status === "queued"
                          ? ["Queued", ""]
                          : ["Running", "run"];
          return (
            <button
              key={job.id}
              type="button"
              className={job.id === selectedId ? "sample-tile selected" : "sample-tile"}
              onClick={() => onSelect(job.id)}
            >
              <div className="sample-top">
                {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
                <div>
                  <h3>{job.name}</h3>
                  <p className={isReal ? "plan real" : "plan"}>{plan}</p>
                  <span className={`pill ${kind}`}>{label}</span>
                </div>
              </div>
              {result?.renders ? (
                <div className="sample-shots">
                  {(["front", "side", "back"] as const).map((view) =>
                    result.renders?.[view] ? <img key={view} src={result.renders[view]} alt={`${job.name} ${view} render`} /> : null,
                  )}
                </div>
              ) : outcome?.state === "running" ? (
                <div className="sample-shots waiting">Renders appear when Blender finishes.</div>
              ) : null}
              {last ? (
                <p className="sample-note">
                  Try {last.try}: {last.pass ? "no overlap" : `${overlap} overlapping triangle pairs`} · gear on {last.gear.bone ?? "nothing"}
                  {last.issues[0] ? <><br />{last.issues[0]}</> : null}
                </p>
              ) : outcome && outcome.state === "error" ? (
                <p className="sample-note">{outcome.detail}</p>
              ) : null}
              {result?.sandboxId ? (
                <p className="backend">
                  {result.sandboxId} · {Math.round(result.durationMs / 1000)}s
                </p>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

function columnFor(job: QueueJob): Stage {
  if (job.status === "needs-human" || job.status === "replayed") return "fit";
  if (job.status === "passed") return "ship";
  return stageOf(job) ?? stagesFor(job.gaps)[0];
}

function JobCard({ job, selected, backend, onSelect }: { job: QueueJob; selected: boolean; backend: string; onSelect: () => void }) {
  const stages = stagesFor(job.gaps);
  const current = columnFor(job);
  const filled = Math.max(0, stages.indexOf(current));
  const label = job.status === "running" ? "Running" : job.status === "holding" ? "Tripo wait" : job.status === "queued" ? "Queued" : job.status === "passed" ? "Shipped" : job.status === "needs-human" ? "Needs human" : "Not shipped";
  const kind = job.status === "running" || job.status === "holding" ? "run" : job.status === "needs-human" ? "human" : job.status === "passed" ? "ok" : "";
  return (
    <button className={selected ? "job selected" : "job"} type="button" onClick={onSelect}>
      {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
      <h3>{job.name}</h3>
      <div className="bars" aria-hidden="true">
        {(["generate", "texture", "rig", "equip", "fit", "ship"] as Stage[]).map((stage, index) => (
          <i key={stage} className={index <= filled && stages.includes(stage) ? "on" : ""} />
        ))}
      </div>
      <span className={`pill ${kind}`}>{label}</span>
      <p className="backend">{backend}</p>
    </button>
  );
}
