/**
 * Limits shared by every server instance, kept in Redis over the Upstash REST API.
 * Reads UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN, or the KV_REST_API_URL / KV_REST_API_TOKEN
 * names Vercel's Upstash integration sets. With neither set, or when Redis cannot be reached,
 * every function returns null and the caller keeps its per-instance counter instead.
 */

const PREFIX = "factoryline:";

function store(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

export function sharedLimitsEnabled(): boolean {
  return store() !== null;
}

let warned = false;

/** Runs one Lua script atomically. Null when there is no store or the call fails. */
async function evalScript(script: string, keys: string[], args: Array<string | number>): Promise<unknown | null> {
  const target = store();
  if (!target) return null;
  try {
    const response = await fetch(target.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(["EVAL", script, keys.length, ...keys.map((key) => PREFIX + key), ...args.map(String)]),
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const json = (await response.json()) as { result?: unknown; error?: string };
    if (!response.ok || json.error) throw new Error(json.error ?? `HTTP ${response.status}`);
    return json.result ?? null;
  } catch (error) {
    if (!warned) {
      warned = true;
      console.warn(`Shared limits unavailable, using per-instance limits: ${error instanceof Error ? error.message : error}`);
    }
    return null;
  }
}

// Sliding-window counter: true if one more event fits in the last windowMs.
const TAKE = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], now, ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1`;

/** Counts one event against `limit` per `windowMs` across all instances. Null: no shared store. */
export async function takeShared(key: string, limit: number, windowMs: number): Promise<boolean | null> {
  const now = Date.now();
  const result = await evalScript(TAKE, [key], [now, windowMs, limit, `${now}-${crypto.randomUUID()}`]);
  return result === null ? null : Number(result) === 1;
}

// Leases expire on their own, so a crashed instance cannot hold a slot forever.
const ACQUIRE = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], now + tonumber(ARGV[3]), ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1`;

/**
 * Takes one of `cap` slots for at most `leaseMs`. Returns the lease id, false when all slots are
 * taken, or null when there is no shared store.
 */
export async function acquireShared(key: string, cap: number, leaseMs: number): Promise<string | false | null> {
  const id = crypto.randomUUID();
  const result = await evalScript(ACQUIRE, [key], [Date.now(), cap, leaseMs, id]);
  if (result === null) return null;
  return Number(result) === 1 ? id : false;
}

/** Gives a slot back. Safe to call with a null lease. */
export async function releaseShared(key: string, lease: string | null): Promise<void> {
  if (!lease) return;
  await evalScript(`return redis.call('ZREM', KEYS[1], ARGV[1])`, [key], [lease]);
}

/** How many slots are held right now. Null when there is no shared store. */
export async function countShared(key: string): Promise<number | null> {
  const result = await evalScript(
    `redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1]) return redis.call('ZCARD', KEYS[1])`,
    [key],
    [Date.now()],
  );
  return result === null ? null : Number(result);
}

// Reserves the next start time at least gapMs after the last one; returns how long to wait.
const SPACE = `
local now = tonumber(ARGV[1])
local last = tonumber(redis.call('GET', KEYS[1]) or '0')
local start = math.max(now, last)
redis.call('SET', KEYS[1], start + tonumber(ARGV[2]), 'PX', tonumber(ARGV[2]) + 60000)
return start - now`;

/** Milliseconds to wait so starts stay `gapMs` apart across all instances. Null: no shared store. */
export async function spaceShared(key: string, gapMs: number): Promise<number | null> {
  const result = await evalScript(SPACE, [key], [Date.now(), gapMs]);
  return result === null ? null : Math.max(0, Number(result));
}
