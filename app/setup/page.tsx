import { sandboxAuth } from "@/lib/sandbox-fit";

export const dynamic = "force-dynamic";

type Row = { name: string; set: boolean; note: string };

function flag(name: string): boolean {
  return Boolean(process.env[name]?.trim());
}

export default function SetupPage() {
  const tripo: Row[] = [{ name: "TRIPO_API_KEY", set: flag("TRIPO_API_KEY"), note: "Tripo text-to-model, texture, and rig." }];
  const factory: Row[] = [
    { name: "FACTORY_API_KEY", set: flag("FACTORY_API_KEY"), note: "Factory workstreams. The model comes from Workstream Defaults in Factory settings." },
    { name: "FACTORY_ENVIRONMENT_ID", set: flag("FACTORY_ENVIRONMENT_ID"), note: "Environment the workstream boots." },
    { name: "FACTORY_COMPUTER_ID", set: flag("FACTORY_COMPUTER_ID"), note: "Existing computer, if you are not using an environment." },
  ];
  const sandboxSet = sandboxAuth() !== "missing";
  const sandbox: Row[] = [
    { name: "SANDBOX_ACCESS_TOKEN", set: flag("SANDBOX_ACCESS_TOKEN"), note: "Vercel access token, passed to Sandbox.create as token." },
    { name: "SANDBOX_TEAM_ID", set: flag("SANDBOX_TEAM_ID"), note: "Team id, passed as teamId." },
    { name: "SANDBOX_PROJECT_ID", set: flag("SANDBOX_PROJECT_ID"), note: "Project id, passed as projectId." },
    { name: "VERCEL_OIDC_TOKEN", set: flag("VERCEL_OIDC_TOKEN"), note: "Present on Vercel deployments. Not used as a stored app secret." },
    { name: "GREENWOOD_SANDBOX_SNAPSHOT", set: flag("GREENWOOD_SANDBOX_SNAPSHOT"), note: "Snapshot id with Blender installed. Fit checks skip apt-get; Blender jobs need it (or BLENDER_JOB_SNAPSHOT)." },
    { name: "BLENDER_JOB_SNAPSHOT", set: flag("BLENDER_JOB_SNAPSHOT"), note: "Optional snapshot for Blender jobs. Unset uses GREENWOOD_SANDBOX_SNAPSHOT." },
    { name: "BLENDER_DROID_MODEL", set: flag("BLENDER_DROID_MODEL"), note: "Optional model id for the Droid in each Blender job." },
  ];
  const loar: Row[] = [
    { name: "LOAR_API_KEY", set: flag("LOAR_API_KEY"), note: "Write-back only, and it turns write-back on. The public backlog read does not need it." },
    { name: "LOAR_API_BASE_URL", set: flag("LOAR_API_BASE_URL"), note: "Unset uses https://api.loar.fun in code." },
    { name: "LOAR_WRITEBACK", set: flag("LOAR_WRITEBACK"), note: "Opt-out. The word false keeps write-back off. Any other value, or unset, leaves it on with LOAR_API_KEY." },
  ];
  const groups = [
    { title: "Tripo3D", body: "Generates and textures 3D models", rows: tripo, on: tripo.every((row) => row.set) },
    { title: "Factory", body: "Droid workstreams take briefs from the board", rows: factory, on: flag("FACTORY_API_KEY") },
    { title: "Vercel Sandbox", body: "Runs headless Blender for Equip and Fit Check", rows: sandbox, on: sandboxSet },
    { title: "LOAR API", body: "Public backlog works without a key. With a key, write-back is on. LOAR_WRITEBACK=false turns it off.", rows: loar, on: flag("LOAR_API_KEY") },
  ];
  const connected = groups.filter((group) => group.on).length;
  return (
    <main className="page">
      <div className="hero">
        <h1 className="headline">
          {connected} of {groups.length} integrations connected.
          {sandboxSet ? " Sandbox credentials are set." : " Add Vercel Sandbox so Blender jobs run in the cloud."}
        </h1>
        <span className="pill">{connected} / {groups.length} connected</span>
      </div>
      <p className="lede">Key names only. Values are never shown.</p>
      <section className="setup-grid">
        {groups.map((group) => (
          <article key={group.title} className="setup-card">
            <div className="card-h">
              <h2>{group.title}</h2>
              <span className={group.on ? "pill ok" : "pill human"}>{group.on ? "Connected" : "Not connected"}</span>
            </div>
            <p style={{ color: "rgba(244,241,232,0.7)" }}>{group.body}</p>
            {group.rows.map((row) => (
              <div key={row.name}>
                <div className="keyname">{row.name}</div>
                <p className="keynote"><span className={row.set ? "dot on" : "dot"} aria-hidden="true" />{row.set ? "Set" : "Not set"} · {row.note}</p>
              </div>
            ))}
            {group.title === "Vercel Sandbox" && !group.on ? (
              <p className="mono">Create a token at vercel.com/account/tokens, then add the token, team id, and project id in Apps → App Secrets. This page does not accept values.</p>
            ) : null}
          </article>
        ))}
      </section>
    </main>
  );
}
