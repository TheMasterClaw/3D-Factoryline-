import { BlenderJobs } from "@/components/BlenderJobs";
import { FactoryBoard } from "@/components/FactoryBoard";
import { getBacklog } from "@/lib/backlog";
import { readLimits } from "@/lib/limits";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [backlog, limits] = await Promise.all([getBacklog(), Promise.resolve(readLimits())]);
  const characters = backlog.jobs.filter((job) => job.modelUrl).map((job) => ({ id: job.id, name: job.name }));
  return (
    <main className="page">
      <FactoryBoard backlog={backlog} limits={limits} />
      <BlenderJobs characters={characters} />
    </main>
  );
}
