"use client";

import { useMemo, useState } from "react";
import type { BacklogJob, GearAsset } from "@/lib/types";

const EQUIPMENT = "Equipment";

export function GalleryBoard({ jobs, gear, wrenPassed }: { jobs: BacklogJob[]; gear: GearAsset[]; wrenPassed: boolean }) {
  const filters = useMemo(() => {
    const types = Array.from(new Set(jobs.map((job) => job.bodyType).filter((value): value is string => Boolean(value)))).sort();
    return ["All", ...(gear.length ? [EQUIPMENT] : []), ...types, "Lore"];
  }, [jobs, gear.length]);
  const [filter, setFilter] = useState("All");
  const showGear = filter === "All" || filter === EQUIPMENT;
  const shown = filter === EQUIPMENT ? [] : jobs.filter((job) => {
    if (filter === "All") return true;
    if (filter === "Lore") return !job.bodyType;
    return job.bodyType === filter;
  });
  return (
    <>
      <div className="filters">
        {filters.map((item) => (
          <button key={item} className={item === filter ? "on" : ""} type="button" aria-pressed={item === filter} onClick={() => setFilter(item)}>
            {item}
          </button>
        ))}
      </div>
      {showGear && gear.length ? (
        <>
          <h2 className="gallery-h">Equipment · {gear.length}</h2>
          <section className="gallery-grid">
            {gear.map((item) => (
              <article key={item.id} className="gcard">
                {item.imageUrl ? <img src={item.imageUrl} alt="" /> : <span className="ph">{item.name.slice(0, 1)}</span>}
                <h2>{item.name}</h2>
                <p className="mono gmeta">Equipment</p>
                <span className="pill">{item.hasModel ? "LOAR model" : "No GLB yet"}</span>
                <div className="gactions">
                  {item.hasModel ? (
                    <>
                      <a className="gold" href={`/characters/${item.id}`}>Open 3D</a>
                      <a className="ghost" href={`/api/loar/model?entityId=${item.id}`}>Download GLB</a>
                    </>
                  ) : (
                    <>
                      <span className="ghost disabled" aria-disabled="true">No 3D</span>
                      <span className="ghost disabled" aria-disabled="true">No GLB</span>
                    </>
                  )}
                </div>
              </article>
            ))}
          </section>
        </>
      ) : null}
      {shown.length ? (
        <>
          {showGear && gear.length ? <h2 className="gallery-h">Characters · {shown.length}</h2> : null}
          <section className="gallery-grid">
            {shown.map((job) => {
              const wren = job.name === "Wren Ashby";
              const href = wren ? "/characters/wren-ashby" : `/characters/${job.id}`;
              const status = wren ? (wrenPassed ? "Fit check passed" : "Needs human") : job.modelUrl ? "LOAR body · not fit-checked" : "No GLB yet";
              return (
                <article key={job.id} className="gcard">
                  {job.imageUrl ? <img src={job.imageUrl} alt="" /> : <span className="ph">{job.name.slice(0, 1)}</span>}
                  <h2>{job.name}</h2>
                  <p className="mono gmeta">{job.bodyType ?? "Lore"} · {job.gaps.join(" · ")}</p>
                  <span className={wren && !wrenPassed ? "pill human" : wren ? "pill ok" : "pill"}>{status}</span>
                  <div className="gactions">
                    <a className="gold" href={href}>Open 3D</a>
                    {job.modelUrl ? (
                      <a className="ghost" href={`/api/loar/model?entityId=${job.id}`}>Download GLB</a>
                    ) : (
                      <span className="ghost disabled" aria-disabled="true">No GLB</span>
                    )}
                  </div>
                </article>
              );
            })}
          </section>
        </>
      ) : null}
    </>
  );
}
