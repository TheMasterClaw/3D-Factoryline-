import { boardDatabaseUrl, ensureBoardTable } from "../lib/board-store.ts";

const storage = await ensureBoardTable();
if (storage === "none") {
  console.error("No DATABASE_URL or POSTGRES_URL set. Nothing to migrate.");
  process.exit(1);
}
const host = (() => {
  try {
    return new URL(boardDatabaseUrl() ?? "").host;
  } catch {
    return "database";
  }
})();
console.log(`factory_board is ready on ${host}`);
