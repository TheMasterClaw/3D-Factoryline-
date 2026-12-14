"use client";

import Link from "next/link";
import { useState } from "react";

/** Same key DroidBriefing reads, so a Droid started here shows up in the board's Droid panel. */
const DROIDS_KEY = "factoryline.droids.v1";

/**
 * Hands the latest fit-check test set findings to a Factory Droid.
 * Starting a workstream spends Factory credits, so it only happens on an explicit click,
 * and /api/live/workstream checks the owner first.
 */
export function BenchDroidHandoff({ brief: initial, enabled, openCases }: { brief: string; enabled: boolean; openCases: number }) {
  const [brief, setBrief] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const title = "Blender ops: fit-check test set";

  async function start() {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/live/workstream", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, brief }),
      });
      const body = (await response.json().catch(() => ({}))) as { started?: boolean; sessionId?: string; computerId?: string; reason?: string; error?: string };
      if (!body.started || !body.sessionId) {
        setNotice(body.reason ?? body.error ?? `Factory did not start a Droid (HTTP ${response.status}).`);
        return;
      }
      try {
        const raw = window.localStorage.getItem(DROIDS_KEY);
        const list = raw ? (JSON.parse(raw) as unknown[]) : [];
        const saved = { sessionId: body.sessionId, computerId: body.computerId, title, startedAt: Date.now(), jobs: openCases };
        window.localStorage.setItem(DROIDS_KEY, JSON.stringify([saved, ...(Array.isArray(list) ? list : [])]));
      } catch {
        // The Droid still runs; it just won't be listed on the board in this browser.
      }
      setStarted(true);
      setNotice(`Droid started (session ${body.sessionId}). Follow it in the Droid panel on the board.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="bench-handoff">
      <div className="bench-handoff-head">
        <div>
          <h2>Hand to a Droid</h2>
          <p className="bench-muted">
            Droids own the Blender scripts (<code className="mono">BLENDER_OPS.md</code>). This brief sends them the open findings below. They fix one thing per pull request
            and prove it with <code className="mono">npm run bench</code>. Starting a Droid spends Factory credits.
          </p>
        </div>
        <div className="bench-handoff-actions">
          <button className="gold" onClick={start} disabled={busy || started || !enabled || !brief.trim()}>
            {busy ? "Starting…" : started ? "Droid started" : "Start Blender ops Droid"}
          </button>
          {started && <Link className="ghost" href="/">Open board</Link>}
        </div>
      </div>
      {!enabled && <p className="bench-bad">Factory is not set up on this server: set FACTORY_API_KEY and FACTORY_ENVIRONMENT_ID or FACTORY_COMPUTER_ID.</p>}
      {notice && <p className={started ? "bench-good" : "bench-bad"}>{notice}</p>}
      <details>
        <summary>Brief ({brief.length.toLocaleString()} characters, editable)</summary>
        <textarea className="mono bench-brief" value={brief} onChange={(event) => setBrief(event.target.value)} rows={16} />
      </details>
    </section>
  );
}
