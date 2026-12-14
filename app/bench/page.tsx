import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { BenchDroidHandoff } from "@/components/BenchDroidHandoff";

export const dynamic = "force-dynamic";

type Attempt = {
  try: number;
  pass: boolean;
  issues: string[];
  poses: Record<string, number>;
  gear: { bone: string; longestM: number; bodyHeightM: number; gapM: number };
  fixesApplied: string[];
  renders: Record<string, string>;
};

type CaseResult = {
  id: string;
  label: string;
  rig: string;
  gear: string;
  pass: boolean;
  tries: number;
  firstTryOverlap: number | null;
  finalOverlap: number | null;
  finalGapM: number | null;
  finalBone: string | null;
  flags: string[];
  status: "clean" | "suspect" | "fail" | "error";
  attempts: Attempt[];
  coverage: Record<string, number>;
  gearVisibility?: {
    gear: string;
    views: Record<string, { unblocked: number; rendered: number }>;
    clearMaterials: { object: string; material: string; alpha: number }[];
  } | null;
  seconds: number;
  error?: string;
};

type Totals = { cases: number; passed: number; clean: number; suspect: number; firstTryPassed: number; finalOverlap: number; meanSeconds: number };

type Run = {
  runId: string;
  at: string;
  label: string;
  git: { sha: string; dirty: boolean };
  blender: string;
  scripts: { fitCheck: string; equip: string };
  totals: Totals;
  cases: CaseResult[];
  vsBaseline?: { baselineRunId: string; regressions: string[]; improvements: string[]; review?: string[] };
};

type HistoryEntry = Omit<Run, "cases">;

const dir = path.join(process.cwd(), "public", "bench");

function readJson<T>(file: string): T | null {
  const full = path.join(dir, file);
  return existsSync(full) ? (JSON.parse(readFileSync(full, "utf8")) as T) : null;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

const REPO = "https://github.com/TheMasterClaw/3D-Factoryline-";

/** The Droid's brief: the standing rules live in BLENDER_OPS.md; this adds what the latest run found. */
function droidBrief(run: Run): string {
  const open = run.cases.filter((c) => c.status !== "clean");
  const lines = open.map((c) => {
    const first = c.attempts[0];
    const last = c.attempts.at(-1);
    const facts = [
      `${c.id} (${c.label}; ${c.rig}; ${c.gear}): ${c.status}`,
      `tries ${c.tries}, overlap ${c.firstTryOverlap} → ${c.finalOverlap}`,
      last ? `ends on ${last.gear.bone}, body ${last.gear.bodyHeightM} m, gear ${first?.gear.longestM} → ${last.gear.longestM} m` : "",
    ].filter(Boolean);
    const why = [...c.flags, ...(c.error ? [c.error.split("\n")[0]] : []), ...(c.status === "fail" ? (last?.issues ?? []) : [])];
    return `- ${facts.join(" · ")}${why.map((w) => `\n    · ${w}`).join("")}`;
  });
  const t = run.totals;
  return [
    "You own the Blender stage of 3D Factoryline: scripts/blender/equip.py and scripts/blender/fit_check.py.",
    `Repo: ${REPO}. Read BLENDER_OPS.md first and follow it. Do not spend Tripo, Sandbox, or Factory credits.`,
    "",
    `Latest fit-check test set run ${run.runId} (${run.label || "no label"}; fit_check ${run.scripts.fitCheck}; ${run.blender}):`,
    `${t.clean} clean, ${t.suspect} suspect, ${t.cases - t.passed} fail of ${t.cases}; ${t.firstTryPassed} pass on try 1.`,
    "",
    open.length ? `Open cases:\n${lines.join("\n")}` : "Every case is clean. Work the research backlog in BLENDER_OPS.md instead, and add harder cases to bench/corpus.json.",
    "",
    "Task: pick the change that turns the most suspect or failing cases into honest results (clean, or a real fail with a clear reason).",
    "Run npm run bench before and after (install Blender 5.2 LTS if it is missing), keep one idea per pull request,",
    "and open a pull request against main with the before/after table and the contact sheets of every case that changed status.",
    "Then report what you changed, the numbers, and what you would try next.",
  ].join("\n");
}

/** Best view for the gear: share unblocked by the body, and whether it draws at all. */
function gearSeen(c: CaseResult): string {
  const vis = c.gearVisibility;
  if (!vis) return "–";
  const best = Object.entries(vis.views).sort(([, a], [, b]) => b.unblocked - a.unblocked)[0];
  if (!best) return "–";
  const [view, v] = best;
  return `${Math.round(v.unblocked * 100)}% ${view}${v.rendered < 0.0005 ? ", draws nothing" : ""}`;
}

const statusText: Record<CaseResult["status"], string> = {
  clean: "Clean pass",
  suspect: "Suspect pass",
  fail: "Fails",
  error: "Error",
};

export default function BenchPage() {
  const history = readJson<HistoryEntry[]>("history.json") ?? [];
  const baseline = readJson<Run>("baseline.json");
  const corpus = JSON.parse(readFileSync(path.join(process.cwd(), "bench", "corpus.json"), "utf8")) as { cases: { id: string; why?: string }[] };
  // An --only run checks one case; show the newest run of the whole test set when there is one.
  const shown = history.find((h) => h.totals.cases >= corpus.cases.length) ?? history[0];
  const latest = shown ? readJson<Run>(path.join("runs", `${shown.runId}.json`)) : null;
  const why = new Map(corpus.cases.map((c) => [c.id, c.why]));

  if (!latest) {
    return (
      <main className="page">
        <p className="kicker">Blender ops · fit-check test set</p>
        <h1 className="headline">No test set run yet.</h1>
        <p className="bench-muted">Run <code className="mono">npm run bench -- --set-baseline</code> on a machine with Blender. It spends no credits.</p>
      </main>
    );
  }

  const t = latest.totals;
  const delta = latest.vsBaseline;
  const isBaseline = baseline?.runId === latest.runId;
  const factoryReady = Boolean(process.env.FACTORY_API_KEY && (process.env.FACTORY_ENVIRONMENT_ID || process.env.FACTORY_COMPUTER_ID));
  const openCases = latest.cases.filter((c) => c.status !== "clean").length;

  return (
    <main className="page bench">
      <p className="kicker">Blender ops · fit-check test set</p>
      <div className="hero">
        <h1 className="headline">
          {t.clean} of {t.cases} fit checks pass cleanly.{" "}
          {t.suspect > 0 && <span className="need">{t.suspect} pass but should not be trusted.</span>}
          {t.cases - t.passed > 0 && <span className="wait"> {t.cases - t.passed} fail.</span>}
        </h1>
      </div>
      <p className="bench-muted">
        Every case runs <code className="mono">equip.py</code> and <code className="mono">fit_check.py</code> on local Blender. No Tripo, Sandbox, or Factory credits.
        A pass is <b>suspect</b> when the evidence behind it is weak: blank contact sheets, a body at an odd scale, gear the auto-fix resized, bow-only rules applied to other gear, or gear a reviewer cannot see in any view.
      </p>

      <div className="chip-row bench-chips">
        <span className="chip"><b>{t.clean}</b> clean</span>
        <span className="chip human"><b>{t.suspect}</b> suspect</span>
        <span className="chip"><b>{t.cases - t.passed}</b> fail</span>
        <span className="chip"><b>{t.firstTryPassed}</b> pass on try 1</span>
        <span className="chip"><b>{t.finalOverlap}</b> final overlap</span>
        <span className="chip"><b>{t.meanSeconds}s</b> mean per case</span>
      </div>

      <section className="bench-run mono">
        Run {latest.runId} · {when(latest.at)} · {latest.label || "no label"} · git {latest.git.sha}
        {latest.git.dirty ? " + uncommitted Blender changes" : ""} · fit_check {latest.scripts.fitCheck} · equip {latest.scripts.equip} · {latest.blender}
      </section>

      <BenchDroidHandoff brief={droidBrief(latest)} enabled={factoryReady} openCases={openCases} />

      <section className="bench-delta">
        <h2>Against baseline</h2>
        {isBaseline ? (
          <p className="bench-muted">This run is the baseline. Later runs are compared to it, and <code className="mono">npm run bench</code> exits 1 on a regression.</p>
        ) : !delta ? (
          <p className="bench-muted">No baseline yet. Set one with <code className="mono">npm run bench -- --set-baseline</code>.</p>
        ) : !delta.regressions.length && !delta.improvements.length && !delta.review?.length ? (
          <p className="bench-muted">Same as baseline {delta.baselineRunId}.</p>
        ) : (
          <ul>
            {delta.regressions.map((line) => <li key={line} className="bench-bad">− {line}</li>)}
            {delta.improvements.map((line) => <li key={line} className="bench-good">+ {line}</li>)}
            {(delta.review ?? []).map((line) => <li key={line}>? {line} (not a regression: check the reason)</li>)}
          </ul>
        )}
      </section>

      <section className="bench-cases">
        {latest.cases.map((c) => {
          const last = c.attempts.at(-1);
          const first = c.attempts[0];
          const base = baseline?.cases.find((b) => b.id === c.id);
          return (
            <article key={c.id} className={`bench-case ${c.status}`}>
              <header>
                <div>
                  <h3>{c.label}</h3>
                  <p className="bench-muted mono">{c.rig} · {c.gear}</p>
                </div>
                <span className={`bench-badge ${c.status}`}>{statusText[c.status]}</span>
              </header>
              {why.get(c.id) && <p className="bench-why">{why.get(c.id)}</p>}
              {c.error && <pre className="bench-error">{c.error}</pre>}

              {last && first && (
                <dl className="bench-stats">
                  <div><dt>Overlap</dt><dd>{c.firstTryOverlap} → {c.finalOverlap}</dd></div>
                  <div><dt>Tries</dt><dd>{c.tries}</dd></div>
                  <div><dt>Ends on</dt><dd>{c.finalBone}</dd></div>
                  <div><dt>Gap</dt><dd>{c.finalGapM !== null ? `${(c.finalGapM * 100).toFixed(1)} cm` : "–"}</dd></div>
                  <div><dt>Body</dt><dd>{last.gear.bodyHeightM} m</dd></div>
                  <div><dt>Gear</dt><dd>{first.gear.longestM} → {last.gear.longestM} m</dd></div>
                  <div><dt>Gear seen</dt><dd>{gearSeen(c)}</dd></div>
                  <div><dt>Time</dt><dd>{c.seconds}s</dd></div>
                  <div><dt>Baseline</dt><dd>{base ? statusText[base.status] : "new case"}</dd></div>
                </dl>
              )}

              {c.flags.length > 0 && (
                <ul className="bench-flags">
                  {c.flags.map((flag) => <li key={flag}>{flag}</li>)}
                </ul>
              )}

              {c.attempts.map((a) => (
                <details key={a.try} open={a === last}>
                  <summary>
                    Try {a.try}: {a.pass ? "passes" : "fails"} · idle {a.poses.idle} / arms up {a.poses.armsUp} / walk {a.poses.walk}
                  </summary>
                  {a.fixesApplied.length > 0 && a.try > 1 && <p className="bench-muted">Fix: {a.fixesApplied.at(-1)}</p>}
                  {a.issues.length > 0 && (
                    <ul className="bench-issues">{a.issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
                  )}
                  <div className="bench-sheets">
                    {Object.entries(a.renders).map(([view, file]) => {
                      const share = c.coverage[file];
                      return (
                        <figure key={view}>
                          <img src={`/bench/latest/${c.id}/${file}?v=${latest.runId}`} alt={`${c.label}, try ${a.try}, ${view} view`} loading="lazy" />
                          <figcaption className="mono">
                            {view}
                            {share !== undefined && <span className={share < 0.01 ? "bench-bad" : ""}> · {(share * 100).toFixed(1)}% visible</span>}
                          </figcaption>
                        </figure>
                      );
                    })}
                  </div>
                </details>
              ))}
            </article>
          );
        })}
      </section>

      <section className="bench-history">
        <h2>Run history</h2>
        <table className="mono">
          <thead>
            <tr><th>Run</th><th>When</th><th>Label</th><th>git</th><th>fit_check</th><th>Clean</th><th>Suspect</th><th>Fail</th><th>Try 1</th><th>Overlap</th><th>Mean</th></tr>
          </thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.runId} className={h.runId === baseline?.runId ? "is-baseline" : ""}>
                <td>{h.runId}{h.runId === baseline?.runId ? " ★" : ""}</td>
                <td>{when(h.at)}</td>
                <td>{h.label}</td>
                <td>{h.git.sha}{h.git.dirty ? "*" : ""}</td>
                <td>{h.scripts.fitCheck}</td>
                <td>{h.totals.clean}</td>
                <td>{h.totals.suspect}</td>
                <td>{h.totals.cases - h.totals.passed}</td>
                <td>{h.totals.firstTryPassed}</td>
                <td>{h.totals.finalOverlap}</td>
                <td>{h.totals.meanSeconds}s</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="bench-muted">★ baseline · * Blender scripts had uncommitted changes. Run <code className="mono">npm run bench -- --label &quot;what changed&quot;</code> after every fit-check change.</p>
      </section>
    </main>
  );
}
