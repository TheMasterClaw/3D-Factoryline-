/**
 * The GitHub repo Factory Droids are told to work in. Both Droid briefs (the board's panel and /bench) use it.
 * Defaults to the canonical repo, where AGENTS.md says pull requests go. If Droids cannot push there,
 * set NEXT_PUBLIC_DROID_REPO_URL to the mirror they can push to (HANDOFF.md, Repos).
 */
export const DROID_REPO_URL = process.env.NEXT_PUBLIC_DROID_REPO_URL || "https://github.com/TheMasterClaw/3D-Factoryline-";
