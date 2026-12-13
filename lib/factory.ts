export async function startBacklogWorkstream(title: string, brief: string): Promise<{ started: boolean; sessionId?: string; reason?: string }> {
  const apiKey = process.env.FACTORY_API_KEY;
  if (!apiKey) return { started: false, reason: "FACTORY_API_KEY is not set. Factory Router model id is auto." };
  const environmentId = process.env.FACTORY_ENVIRONMENT_ID;
  const computerId = process.env.FACTORY_COMPUTER_ID;
  const target = environmentId
    ? { kind: "environment" as const, environmentId }
    : computerId
      ? { kind: "computer" as const, computerId }
      : null;
  if (!target) {
    return {
      started: false,
      reason: "Factory key is set. Add FACTORY_ENVIRONMENT_ID or FACTORY_COMPUTER_ID before a workstream can start. Model id stays auto (Factory Router).",
    };
  }
  const factoryApi = await import("@factory/droid-sdk/api");
  const client = factoryApi.createFactoryClient({ apiKey });
  const started = await factoryApi.createWorkstream({
    client,
    body: {
      target,
      title: title.slice(0, 120),
      brief,
    },
  });
  if (started.error !== undefined) {
    const detail = typeof started.error === "object" && started.error && "detail" in started.error
      ? String((started.error as { detail?: unknown }).detail ?? "Factory refused the workstream")
      : "Factory refused the workstream";
    return { started: false, reason: detail.slice(0, 240) };
  }
  return { started: true, sessionId: started.data.sessionId };
}

export type DroidMessage = { id: string; role: string; text: string };
export type DroidSession = { sessionId: string; title: string | null; status: string; messageCount: number; updatedAt: number | null; messages: DroidMessage[] };

async function factoryClient() {
  const apiKey = process.env.FACTORY_API_KEY;
  if (!apiKey) throw new Error("FACTORY_API_KEY is not set.");
  const factoryApi = await import("@factory/droid-sdk/api");
  return { factoryApi, client: factoryApi.createFactoryClient({ apiKey }) };
}

function errorDetail(error: unknown, fallback: string): string {
  const detail = typeof error === "object" && error && "detail" in error ? String((error as { detail?: unknown }).detail ?? "") : "";
  return (detail || fallback).slice(0, 240);
}

/** A workstream's status and its latest user and assistant text, oldest first. Tool calls, thinking, and Factory's system reminders are left out. */
export async function readDroidSession(sessionId: string, limit = 30): Promise<DroidSession> {
  const { factoryApi, client } = await factoryClient();
  const [session, messages] = await Promise.all([
    factoryApi.getSession({ client, path: { sessionId } }),
    factoryApi.getMessages({ client, path: { sessionId }, query: { limit } }),
  ]);
  if (session.error !== undefined) throw new Error(errorDetail(session.error, "Factory did not return this session."));
  const list = messages.error === undefined ? messages.data.messages : [];
  const texts: DroidMessage[] = [];
  for (const message of list) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const text = message.content
      .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof (part as { text?: unknown }).text === "string")
      .map((part) => part.text)
      .join("\n")
      .trim();
    // Factory injects its own <system-reminder> turns as user messages; they are not the owner's words.
    if (text && !text.startsWith("<system-reminder>")) texts.push({ id: message.id, role: message.role, text: text.slice(0, 4000) });
  }
  // Factory returns newest first.
  texts.reverse();
  return {
    sessionId: session.data.sessionId,
    title: session.data.title ?? null,
    status: String(session.data.status),
    messageCount: session.data.messageCount,
    updatedAt: session.data.updatedAt ?? null,
    messages: texts,
  };
}

/** Sends a follow-up instruction to a running workstream. */
export async function messageDroid(sessionId: string, text: string): Promise<void> {
  const { factoryApi, client } = await factoryClient();
  const sent = await factoryApi.postMessage({ client, path: { sessionId }, body: { text } });
  if (sent.error !== undefined) throw new Error(errorDetail(sent.error, "Factory refused the message."));
}
