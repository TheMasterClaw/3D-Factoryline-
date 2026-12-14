import { neon } from "@neondatabase/serverless";

/** One row. The board UI still owns the shape; we store it as JSON. */
export const BOARD_ROW_ID = "greenwood";

export function boardDatabaseUrl(): string | null {
  const url = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim();
  return url || null;
}

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Array<Record<string, unknown>>>;

let ready: Promise<Sql> | null = null;

async function client(): Promise<Sql | null> {
  const url = boardDatabaseUrl();
  if (!url) return null;
  if (!ready) {
    ready = (async () => {
      const sql = neon(url);
      await sql`CREATE TABLE IF NOT EXISTS factory_board (
        id text PRIMARY KEY,
        state jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`;
      return sql as unknown as Sql;
    })().catch((error: unknown) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

/** Creates factory_board if this process can see a database URL. */
export async function ensureBoardTable(): Promise<"neon" | "none"> {
  const sql = await client();
  return sql ? "neon" : "none";
}

export async function readBoardState(): Promise<{ storage: "neon" | "none"; state: unknown }> {
  const sql = await client();
  if (!sql) return { storage: "none", state: null };
  const rows = await sql`SELECT state FROM factory_board WHERE id = ${BOARD_ROW_ID}`;
  const row = rows[0];
  return { storage: "neon", state: row?.state ?? null };
}

/** Drops bulky render images. Jobs, stages, fit results, sandbox ids, and the log summary stay. */
export function leanBoardState(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const board = input as { results?: Record<string, { renders?: unknown }> };
  if (!board.results || typeof board.results !== "object") return input;
  const results = Object.fromEntries(
    Object.entries(board.results).map(([id, result]) => [id, { ...result, renders: null }]),
  );
  return { ...board, results };
}

export async function writeBoardState(state: unknown): Promise<"neon" | "none"> {
  const sql = await client();
  if (!sql) return "none";
  const lean = leanBoardState(state);
  await sql`
    INSERT INTO factory_board (id, state, updated_at)
    VALUES (${BOARD_ROW_ID}, ${JSON.stringify(lean)}::jsonb, now())
    ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()
  `;
  return "neon";
}
