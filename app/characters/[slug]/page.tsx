import Link from "next/link";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { notFound } from "next/navigation";
import { CharacterStage } from "@/components/CharacterStage";
import { getBacklog } from "@/lib/backlog";

export const dynamic = "force-dynamic";

type Attempt = {
  try: number;
  pass: boolean;
  issues: string[];
  poses: Record<string, number>;
  fixesApplied: string[];
  renders: { front: string; side: string; back: string };
  gear: { bone: string | null; longestM: number; bodyHeightM?: number; gapM?: number };
};

type Report = { pass: boolean; note: string; glb?: string | null; attempts: Attempt[] };

export default async function CharacterPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug === "wren-ashby") return <WrenPage />;
  const backlog = await getBacklog();
  const job = backlog.jobs.find((item) => item.id === slug);
  if (!job) {
    const gear = backlog.gearAssets.find((item) => item.id === slug);
    if (!gear) notFound();
    return (
      <main className="page">
        <p className="back"><Link href="/gallery">← Gallery</Link></p>
        <h1>{gear.name}</h1>
        <p>Equipment</p>
        {gear.description ? <p style={{ color: "rgba(244,241,232,0.7)" }}>{gear.description}</p> : null}
        {gear.hasModel ? (
          <>
            <CharacterStage src={`/api/loar/model?entityId=${gear.id}`} label={`${gear.name} LOAR model.`} />
            <p><a className="gold" style={{ display: "inline-block", marginTop: 12 }} href={`/api/loar/model?entityId=${gear.id}`}>Download GLB</a></p>
          </>
        ) : (
          <p>LOAR has no GLB for this item yet.</p>
        )}
      </main>
    );
  }
  return (
    <main className="page">
      <p className="back"><Link href="/">← Board</Link></p>
      <h1>{job.name}</h1>
      <p>{job.bodyType ?? "Lore cast"} · {job.gaps.join(" · ")}</p>
      <p style={{ color: "rgba(244,241,232,0.7)" }}>{job.description}</p>
      {job.modelUrl ? (
        <>
          <CharacterStage src={`/api/loar/model?entityId=${job.id}`} label={`${job.name} LOAR model. Not fit-checked by this factory.`} />
          <p><a className="gold" style={{ display: "inline-block", marginTop: 12 }} href={`/api/loar/model?entityId=${job.id}`}>Download GLB</a></p>
        </>
      ) : (
        <p>LOAR has no GLB for this character yet, so there is nothing to ship.</p>
      )}
    </main>
  );
}

async function WrenPage() {
  const report = JSON.parse(await readFile(path.join(process.cwd(), "public", "fitcheck", "wren", "report.json"), "utf8")) as Report;
  const last = report.attempts[report.attempts.length - 1];
  const checks = last
    ? [
        { name: "Idle overlap", detail: `${last.poses.idle ?? 0} triangle pairs`, pass: (last.poses.idle ?? 0) === 0 },
        { name: "Gear on a hand or back bone", detail: last.gear.bone ?? "unparented", pass: !last.issues.some((issue) => issue.startsWith("Gear bone") || issue.includes("in front of the body")) && Boolean(last.gear.bone) },
        {
          name: "Gear scale",
          detail: last.gear.bodyHeightM
            ? `${last.gear.longestM}m on a ${last.gear.bodyHeightM}m body (${(last.gear.longestM / last.gear.bodyHeightM).toFixed(2)}x)`
            : `${last.gear.longestM}m`,
          pass: !last.issues.some((issue) => issue.startsWith("Gear length")),
        },
        {
          name: "Rests against the body",
          detail: last.gear.gapM === undefined ? "not measured" : `${Math.round(last.gear.gapM * 100)}cm gap`,
          pass: !last.issues.some((issue) => issue.includes("floats")),
        },
        { name: "Arms-up pose", detail: `${last.poses.armsUp ?? 0} triangle pairs`, pass: (last.poses.armsUp ?? 0) === 0 },
        { name: "Walk pose", detail: `${last.poses.walk ?? 0} triangle pairs`, pass: (last.poses.walk ?? 0) === 0 },
      ]
    : [];
  const passed = checks.filter((check) => check.pass).length;
  return (
    <main className="page">
      <p className="back"><Link href="/">← Board</Link></p>
      <p className="kicker">Stage {report.pass ? "6" : "5"} of 6 · Automated QA gate</p>
      <div className="title-row">
        <h1>Wren Ashby <span className={report.pass ? "pill ok" : "pill human"}>{report.pass ? "Passed" : "Needs human"}</span></h1>
        <p className="backend">local · recorded Blender fit check. Not a Vercel Sandbox id.</p>
      </div>
      <p>Ranger · Bow · Leather armor stand-in. {report.note}</p>
      <div className="fit-grid">
        <div>
          <CharacterStage
            src={report.pass && report.glb ? `/fitcheck/wren/${report.glb}` : "/models/wren-under-test.glb"}
            label={report.pass ? "Stand-in that passed fit check." : "Mesh under test. Fit check did not pass, so this is not shipped."}
          />
          {last ? (
            <div className="shots">
              {(["front", "side", "back"] as const).map((view) => (
                <figure key={view}>
                  <img src={`/fitcheck/wren/${last.renders[view]}`} alt={`${view} render from the local Blender run`} />
                  <figcaption>{view} · idle overlap {last.poses.idle ?? 0}</figcaption>
                </figure>
              ))}
            </div>
          ) : null}
        </div>
        <aside className="setup-card">
          <div className="card-h">
            <h2>Fit Check</h2>
            <span className="pill">{passed}/{checks.length} passed</span>
          </div>
          {checks.map((check) => (
            <div key={check.name} className={check.pass ? "check pass" : "check fail"}>
              <div>
                <b>{check.name}</b>
                <span>{check.detail}</span>
              </div>
              <strong>{check.pass ? "Pass" : "Fail"}</strong>
            </div>
          ))}
          <p className="mono">Auto-fix attempts: {Math.max(0, report.attempts.length - 1)} / 2</p>
          <ul>
            {report.attempts.slice(1).map((attempt) => (
              <li key={attempt.try}>Attempt {attempt.try - 1}: {attempt.fixesApplied.at(-1) ?? "no fix recorded"} — {attempt.pass ? "Passed" : "Failed"}</li>
            ))}
          </ul>
          <p className="mono">{report.pass ? "Ship is allowed." : "Limit reached. Ship stays closed."}</p>
        </aside>
      </div>
    </main>
  );
}
