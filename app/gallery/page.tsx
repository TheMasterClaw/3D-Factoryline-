import Link from "next/link";
import { GalleryBoard } from "@/components/GalleryBoard";
import { getBacklog } from "@/lib/backlog";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

export default async function GalleryPage() {
  const backlog = await getBacklog();
  const report = JSON.parse(await readFile(path.join(process.cwd(), "public", "fitcheck", "wren", "report.json"), "utf8")) as { pass: boolean };
  const withModels = backlog.jobs.filter((job) => job.modelUrl);
  const shipped = report.pass ? 1 : 0;
  return (
    <main className="page">
      <h1 className="headline">
        {shipped} Greenwood {shipped === 1 ? "character" : "characters"} shipped by this factory. {withModels.length} already have a LOAR body. {backlog.gearAssets.length} pieces of equipment.
      </h1>
      <p style={{ color: "rgba(244,241,232,0.7)" }}>
        Fit check passed is only shown when the recorded Blender report passed. LOAR bodies below still need gear and have not been through that gate.
      </p>
      <GalleryBoard jobs={backlog.jobs} gear={backlog.gearAssets} wrenPassed={report.pass} />
      <p><Link href="/characters/wren-ashby">Wren Ashby fit check</Link></p>
    </main>
  );
}
