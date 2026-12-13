// Fit-check test set runner. Runs equip.py and fit_check.py on every case in
// bench/corpus.json with local Blender and records the numbers, so a
// fit-check change can be judged against the last baseline.
// Spends no credits: no Tripo, no Sandbox, no Factory.
//
//   npm run bench                         run the test set, compare to baseline
//   npm run bench -- --label "tilt 25°"   name the run in the history
//   npm run bench -- --set-baseline       make this run the new baseline
//   npm run bench -- --only knight-bow    run one case
//
// Writes:
//   public/bench/runs/<runId>.json   full results for one run
//   public/bench/history.json        one line per run (newest first)
//   public/bench/baseline.json       the run later runs are compared against
//   public/bench/latest/<case>/      contact sheets from the latest run
// Exits 1 if a case regressed against the baseline.
//
// A pass can still be suspect. Each case also gets trust flags: blank contact
// sheets, a body outside 0.5–2.5 m, gear the auto-fix resized, or a report
// that calls non-bow gear a bow. A suspect pass is not counted as clean.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

type Case = {
  id: string;
  label: string;
  character: string;
  rig: string;
  gear: "bow" | "sword";
  weapon?: string;
  equip?: boolean;
  why?: string;
};

type Attempt = {
  try: number;
  pass: boolean;
  issues: string[];
  poses: Record<string, number>;
  gear: { bone: string; longestM: number; upDot: number; bodyHeightM: number; gapM: number };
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
  finalIssues: string[];
  fixes: string[];
  attempts: Attempt[];
  coverage: Record<string, number>;
  flags: string[];
  status: "clean" | "suspect" | "fail" | "error";
  seconds: number;
  error?: string;
};

type Run = {
  runId: string;
  at: string;
  label: string;
  git: { sha: string; dirty: boolean };
  blender: string;
  scripts: { fitCheck: string; equip: string };
  totals: {
    cases: number;
    passed: number;
    clean: number;
    suspect: number;
    firstTryPassed: number;
    finalOverlap: number;
    meanSeconds: number;
  };
  cases: CaseResult[];
  vsBaseline?: Comparison;
};

type Comparison = {
  baselineRunId: string;
  regressions: string[];
  improvements: string[];
};

const root = process.cwd();
const blender = process.env.BLENDER_BIN || "blender";
const benchDir = path.join(root, "public", "bench");
const scratch = path.join(root, "fit-runs", "bench");

function arg(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function sh(cmd: string, args: string[]): { ok: boolean; out: string } {
  const res = spawnSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: res.status === 0, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function fileHash(rel: string): string {
  return createHash("sha256").update(readFileSync(path.join(root, rel))).digest("hex").slice(0, 10);
}

function maxPose(attempt: Attempt | undefined): number | null {
  if (!attempt) return null;
  return Math.max(0, ...Object.values(attempt.poses));
}

function tail(text: string, lines = 12): string {
  return text.trim().split("\n").slice(-lines).join("\n");
}

function runCase(c: Case, runScratch: string): CaseResult {
  const started = Date.now();
  const work = path.join(runScratch, c.id);
  mkdirSync(work, { recursive: true });
  const base: CaseResult = {
    id: c.id,
    label: c.label,
    rig: c.rig,
    gear: c.gear,
    pass: false,
    tries: 0,
    firstTryOverlap: null,
    finalOverlap: null,
    finalGapM: null,
    finalBone: null,
    finalIssues: [],
    fixes: [],
    attempts: [],
    coverage: {},
    flags: [],
    status: "error",
    seconds: 0,
  };

  let character = c.character;
  if (c.equip) {
    const equipped = path.join(work, "equipped.glb");
    const equipArgs = ["--background", "--python", "scripts/blender/equip.py", "--", "--character", c.character, "--out", equipped, "--gear", c.gear];
    if (c.weapon) equipArgs.push("--weapon", c.weapon);
    const eq = sh(blender, equipArgs);
    if (!eq.ok || !existsSync(equipped)) {
      return { ...base, seconds: (Date.now() - started) / 1000, error: `equip.py failed:\n${tail(eq.out)}` };
    }
    character = equipped;
  }

  const fitOut = path.join(work, "fit");
  const fit = sh(blender, [
    "--background", "--python", "scripts/blender/fit_check.py", "--",
    "--character", character, "--out-dir", fitOut, "--name", c.label, "--gear", c.gear,
    "--note", "Fit-check test set run (scripts/bench-fit.ts).",
  ]);
  const reportPath = path.join(fitOut, "report.json");
  if (!existsSync(reportPath)) {
    return { ...base, seconds: (Date.now() - started) / 1000, error: `fit_check.py wrote no report:\n${tail(fit.out)}` };
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8")) as { pass: boolean; attempts: Attempt[] };
  const last = report.attempts.at(-1);

  // Keep the contact sheets for the page; the GLBs stay in fit-runs/ (gitignored).
  const shots = path.join(benchDir, "latest", c.id);
  rmSync(shots, { recursive: true, force: true });
  mkdirSync(shots, { recursive: true });
  const pngs = readdirSync(fitOut).filter((name) => name.endsWith(".png"));
  for (const name of pngs) cpSync(path.join(fitOut, name), path.join(shots, name));

  const coverage = renderCoverage(pngs.map((name) => path.join(fitOut, name)));
  const flags = trustFlags(c, report.attempts, coverage);
  const status = !report.pass ? "fail" : flags.length ? "suspect" : "clean";

  return {
    ...base,
    coverage,
    flags,
    status,
    pass: report.pass,
    tries: report.attempts.length,
    firstTryOverlap: maxPose(report.attempts[0]),
    finalOverlap: maxPose(last),
    finalGapM: last?.gear.gapM ?? null,
    finalBone: last?.gear.bone ?? null,
    finalIssues: last?.issues ?? [],
    fixes: last?.fixesApplied ?? [],
    attempts: report.attempts,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
}

function renderCoverage(files: string[]): Record<string, number> {
  if (!files.length) return {};
  const res = sh(blender, ["--background", "--python", "scripts/blender/render_coverage.py", "--", ...files]);
  const line = res.out.split("\n").find((l) => l.startsWith("COVERAGE "));
  if (!line) return {};
  const raw = JSON.parse(line.slice("COVERAGE ".length)) as Record<string, number>;
  return Object.fromEntries(Object.entries(raw).map(([file, share]) => [path.basename(file), share]));
}

function trustFlags(c: Case, attempts: Attempt[], coverage: Record<string, number>): string[] {
  const flags: string[] = [];
  const first = attempts[0];
  const last = attempts.at(-1);
  if (!first || !last) return flags;

  const finalTag = `try${last.try}-`;
  const blank = Object.entries(coverage).filter(([name, share]) => name.startsWith(finalTag) && share < 0.01);
  if (blank.length) {
    flags.push(`Blank contact sheet: ${blank.map(([n, s]) => `${n} ${(s * 100).toFixed(1)}%`).join(", ")} visible. The character did not render, so a reviewer cannot see the fit.`);
  }

  const height = last.gear.bodyHeightM;
  if (height < 0.5 || height > 2.5) {
    flags.push(`Body measures ${height} m tall. Sizing rules are ratios of height, so a unit-scale mistake goes unnoticed.`);
  }

  const growth = last.gear.longestM / Math.max(first.gear.longestM, 0.001);
  if (growth > 1.5 || growth < 0.67) {
    flags.push(`Auto-fix resized the ${c.gear} from ${first.gear.longestM} m to ${last.gear.longestM} m (×${growth.toFixed(1)}).`);
  }

  if (c.gear !== "bow") {
    const text = attempts.flatMap((a) => [...a.issues, ...a.fixesApplied]).join(" ");
    if (/\bbow\b/i.test(text)) flags.push(`Report calls the ${c.gear} a bow: the rules and the back-carry fix are bow-specific.`);
  }
  return flags;
}

function compare(run: Run, baseline: Run): Comparison {
  const regressions: string[] = [];
  const improvements: string[] = [];
  for (const now of run.cases) {
    const was = baseline.cases.find((c) => c.id === now.id);
    if (!was) {
      improvements.push(`${now.id}: new case (${now.pass ? "passes" : "fails"})`);
      continue;
    }
    if (was.status === "clean" && now.status === "suspect") regressions.push(`${now.id}: clean in baseline, suspect now`);
    if (was.status === "suspect" && now.status === "clean") improvements.push(`${now.id}: suspect in baseline, clean now`);
    if (was.pass && !now.pass) regressions.push(`${now.id}: passed in baseline, fails now`);
    if (!was.pass && now.pass) improvements.push(`${now.id}: failed in baseline, passes now`);
    if (was.pass && now.pass && now.tries > was.tries) regressions.push(`${now.id}: needs ${now.tries} tries, baseline needed ${was.tries}`);
    if (was.pass && now.pass && now.tries < was.tries) improvements.push(`${now.id}: needs ${now.tries} tries, baseline needed ${was.tries}`);
    if (was.finalOverlap !== null && now.finalOverlap !== null) {
      if (now.finalOverlap > was.finalOverlap) regressions.push(`${now.id}: final overlap ${was.finalOverlap} → ${now.finalOverlap}`);
      if (now.finalOverlap < was.finalOverlap) improvements.push(`${now.id}: final overlap ${was.finalOverlap} → ${now.finalOverlap}`);
    }
  }
  return { baselineRunId: baseline.runId, regressions, improvements };
}

function main(): void {
  const version = sh(blender, ["--version"]);
  if (!version.ok) {
    console.error(`Blender not found (${blender}). Install it or set BLENDER_BIN.`);
    process.exit(2);
  }
  const corpus = JSON.parse(readFileSync(path.join(root, "bench", "corpus.json"), "utf8")) as { cases: Case[] };
  const only = arg("--only");
  const cases = only ? corpus.cases.filter((c) => c.id === only) : corpus.cases;
  if (!cases.length) {
    console.error(`No case named ${only}.`);
    process.exit(2);
  }

  const at = new Date();
  const runId = at.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
  const runScratch = path.join(scratch, runId);
  mkdirSync(path.join(benchDir, "runs"), { recursive: true });

  const results: CaseResult[] = [];
  for (const c of cases) {
    process.stdout.write(`▸ ${c.id.padEnd(16)} `);
    const r = runCase(c, runScratch);
    results.push(r);
    console.log(r.error ? `ERROR  ${r.error.split("\n")[0]}` : `${r.status.toUpperCase().padEnd(7)}  tries ${r.tries}  overlap ${r.firstTryOverlap} → ${r.finalOverlap}  gap ${r.finalGapM}m  ${r.seconds}s`);
    for (const flag of r.flags) console.log(`    ⚠ ${flag}`);
  }

  const sha = sh("git", ["rev-parse", "--short", "HEAD"]).out.trim();
  const dirty = sh("git", ["status", "--porcelain", "scripts/blender"]).out.trim().length > 0;
  const run: Run = {
    runId,
    at: at.toISOString(),
    label: arg("--label") ?? (only ? `only ${only}` : ""),
    git: { sha, dirty },
    blender: version.out.split("\n")[0].trim(),
    scripts: { fitCheck: fileHash("scripts/blender/fit_check.py"), equip: fileHash("scripts/blender/equip.py") },
    totals: {
      cases: results.length,
      passed: results.filter((r) => r.pass).length,
      clean: results.filter((r) => r.status === "clean").length,
      suspect: results.filter((r) => r.status === "suspect").length,
      firstTryPassed: results.filter((r) => r.pass && r.tries === 1).length,
      finalOverlap: results.reduce((sum, r) => sum + (r.finalOverlap ?? 0), 0),
      meanSeconds: Math.round((results.reduce((s, r) => s + r.seconds, 0) / results.length) * 10) / 10,
    },
    cases: results,
  };

  const baselinePath = path.join(benchDir, "baseline.json");
  if (existsSync(baselinePath)) {
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Run;
    run.vsBaseline = compare(run, baseline);
  }

  writeFileSync(path.join(benchDir, "runs", `${runId}.json`), JSON.stringify(run, null, 2));
  const historyPath = path.join(benchDir, "history.json");
  const history = existsSync(historyPath) ? (JSON.parse(readFileSync(historyPath, "utf8")) as unknown[]) : [];
  const { cases: _omit, ...summary } = run;
  writeFileSync(historyPath, JSON.stringify([{ ...summary, caseIds: results.map((r) => r.id) }, ...history], null, 2));
  if (process.argv.includes("--set-baseline")) {
    writeFileSync(baselinePath, JSON.stringify(run, null, 2));
    console.log(`Baseline set to ${runId}.`);
  }

  console.log(`\n${run.totals.passed}/${run.totals.cases} pass (${run.totals.clean} clean, ${run.totals.suspect} suspect) · ${run.totals.firstTryPassed} on try 1 · final overlap ${run.totals.finalOverlap} · ${run.totals.meanSeconds}s mean`);
  if (run.vsBaseline) {
    for (const line of run.vsBaseline.improvements) console.log(`  + ${line}`);
    for (const line of run.vsBaseline.regressions) console.log(`  − ${line}`);
    if (!run.vsBaseline.improvements.length && !run.vsBaseline.regressions.length) console.log(`  = same as baseline ${run.vsBaseline.baselineRunId}`);
  }
  console.log(`Results: public/bench/runs/${runId}.json · page: /bench`);
  if (run.vsBaseline?.regressions.length && !process.argv.includes("--no-fail")) process.exit(1);
}

main();
