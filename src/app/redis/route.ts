import type { NextRequest } from "next/server";
import { EXPIRATION_TIME_POST } from "@/lib/get-busuanzi-data";
import { createTrace, type LogStep } from "@/lib/logger";
import { getRedis } from "@/storage";

export const maxDuration = 300;

const expiration = { type: "EX", value: EXPIRATION_TIME_POST } as const;

enum HandleTypes {
  GET_SETS = 41,
  SET = 50,
  SET_ALL = 51,
  SET_ALL_EX = 52,
}

interface RedisRequest {
  type: HandleTypes;
  REDIS_URL?: string;
  REDIS_KEY?: string;
  REDIS_VALUE?: string | number;
  redisData?: Record<string, string | number>;
  cursor?: string | number;
}

async function readVisitors(
  logStep: LogStep,
  key?: string,
  cursor?: string | number,
) {
  try {
    if (typeof key !== "string") throw new TypeError("Invalid argument type");
    logStep("Acquiring Redis connection");
    const redis = await getRedis();
    const options = { COUNT: 1000 };
    if (cursor !== undefined) {
      logStep("Scanning one Redis visitor page");
      const page = await redis.sScan(key, String(cursor), options);
      logStep("Redis visitor page read", {
        members: page.members.length,
        hasMore: page.cursor !== "0",
      });
      return { ips: page.members, cursor: page.cursor, success: true };
    }

    // Calls without a cursor retain the original, complete response.
    const ips: string[] = [];
    let next = "0";
    let pages = 0;
    // Reserve time within the Vercel budget to serialize the full response.
    const deadline = Date.now() + (maxDuration - 30) * 1000;
    logStep("Scanning the full Redis visitor set");
    do {
      if (Date.now() >= deadline) throw new Error("Redis scan timed out");
      const page = await redis.sScan(key, next, options);
      ips.push(...page.members);
      pages++;
      next = page.cursor;
    } while (next !== "0");
    // Log a summary so large scans don't produce a line per page.
    logStep("Full Redis visitor set read", { pages, members: ips.length });
    return { ips, success: true };
  } catch (error) {
    throw new Error(`【batchGetSets】key: ${key}; Error ${error}`);
  }
}

function checkValue(value: unknown): asserts value is string | number {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new TypeError("Invalid argument type");
  }
}

function mSetData(data: Record<string, string | number>) {
  // The previous client accepted string pairs or a string map for MSET.
  if (Array.isArray(data)) {
    const pairs = data.flat();
    if (!pairs.length) return {};
    if (pairs.every((value) => typeof value === "string")) return pairs;
  } else if (Object.values(data).every((value) => typeof value === "string")) {
    return data as Record<string, string>;
  }
  throw new TypeError("Invalid argument type");
}

export async function POST(request: NextRequest) {
  const trace = createTrace("POST /redis");
  trace.step("Reading request JSON");
  const data: RedisRequest =
    (await request.json().catch((error: unknown) => {
      trace.step("Request JSON could not be read");
      trace.finish("error");
      throw error;
    })) ?? {};

  // The production API uses the configured Redis URL as its credential.
  const production = process.env.NODE_ENV === "production";
  if (
    production &&
    (!data.REDIS_URL || data.REDIS_URL !== process.env.REDIS_URL)
  ) {
    trace.step("Redis API credential rejected");
    return trace.response(
      Response.json({ error: "Missing params REDIS_URL" }, { status: 403 }),
    );
  }
  trace.step("Redis API credential check completed", { required: production });

  const { type, REDIS_KEY, REDIS_VALUE, redisData, cursor } = data;
  try {
    switch (type) {
      case HandleTypes.GET_SETS: {
        trace.step("Validating Redis set read");
        const result = await readVisitors(trace.step, REDIS_KEY, cursor);
        return trace.response(Response.json(result));
      }
      case HandleTypes.SET: {
        trace.step("Validating single Redis write");
        if (typeof REDIS_KEY !== "string")
          throw new TypeError("Invalid argument type");
        checkValue(REDIS_VALUE);
        trace.step("Acquiring Redis connection");
        const redis = await getRedis();
        trace.step("Writing a Redis key with expiration");
        await redis.set(REDIS_KEY, REDIS_VALUE, { expiration });
        trace.step("Single Redis write completed");
        break;
      }
      case HandleTypes.SET_ALL:
      case HandleTypes.SET_ALL_EX: {
        trace.step("Validating Redis batch write", {
          expires: type === HandleTypes.SET_ALL_EX,
        });
        if (!redisData) throw new Error("handleSetRedis: redisData is missing");
        trace.step("Acquiring Redis connection");
        const redis = await getRedis();
        if (type === HandleTypes.SET_ALL) {
          // Legacy MSET accepts string values and writes without expiration.
          trace.step("Writing Redis batch with MSET");
          await redis.mSet(mSetData(redisData));
          trace.step("Redis MSET completed");
          break;
        }
        // Queue the expiring writes and apply them in a single transaction.
        trace.step("Preparing Redis batch with expiration");
        const multi = redis.multi();
        try {
          const entries = Object.entries(redisData);
          for (const [key, value] of entries) {
            checkValue(value);
            multi.set(key, value, { expiration });
          }
          trace.step("Executing expiring Redis batch", {
            keys: entries.length,
          });
          await multi.exec();
          trace.step("Expiring Redis batch completed");
        } catch (error) {
          throw new Error(`handleSetRedis: in batch exec -> ${error}`);
        }
        break;
      }
      default:
        // The legacy handler acknowledges unrecognized operation types.
        trace.step("Skipped unrecognized Redis operation");
    }
    return trace.response(Response.json({ success: true, message: "OK" }));
  } catch (error) {
    trace.step("Redis operation failed", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
    return trace.response(
      Response.json({ error: `Server Error: ${error}` }, { status: 500 }),
    );
  }
}
