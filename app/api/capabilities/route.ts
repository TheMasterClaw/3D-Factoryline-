import { readLimits } from "@/lib/limits";
import { sandboxAvailable } from "@/lib/sandbox-fit";
import { boardAvailable } from "@/lib/board";

export async function GET() {
  const limits = readLimits();
  return Response.json({
    ...limits,
    tripo: Boolean(process.env.TRIPO_API_KEY),
    factory: Boolean(process.env.FACTORY_API_KEY),
    factoryTarget: Boolean(process.env.FACTORY_ENVIRONMENT_ID || process.env.FACTORY_COMPUTER_ID),
    board: boardAvailable(),
    sandbox: await sandboxAvailable(),
    loarWriteback: process.env.LOAR_WRITEBACK === "true" && Boolean(process.env.LOAR_API_KEY),
  });
}
