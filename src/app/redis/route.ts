import type { NextRequest } from "next/server";
import { EXPIRATION_TIME_POST } from "@/lib/get-busuanzi-data";
import logger from "@/lib/logger";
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

async function readVisitors(key?: string, cursor?: string | number) {
  try {
    if (typeof key !== "string") throw new TypeError("Invalid argument type");
    const redis = await getRedis();
    const options = { COUNT: 1000 };
    if (cursor !== undefined) {
      const page = await redis.sScan(key, String(cursor), options);
      return { ips: page.members, cursor: page.cursor, success: true };
    }

    // Calls without a cursor retain the original, complete response.
    const ips: string[] = [];
    let next = "0";
    const deadline = Date.now() + (maxDuration - 30) * 1000;
    do {
      if (Date.now() >= deadline) throw new Error("Redis scan timed out");
      const page = await redis.sScan(key, next, options);
      ips.push(...page.members);
      next = page.cursor;
    } while (next !== "0");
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
  const data: RedisRequest = (await request.json()) ?? {};
  if (
    process.env.NODE_ENV === "production" &&
    (!data.REDIS_URL || data.REDIS_URL !== process.env.REDIS_URL)
  ) {
    return Response.json(
      { error: "Missing params REDIS_URL" },
      { status: 403 },
    );
  }

  const { type, REDIS_KEY, REDIS_VALUE, redisData, cursor } = data;
  try {
    switch (type) {
      case HandleTypes.GET_SETS:
        return Response.json(await readVisitors(REDIS_KEY, cursor));
      case HandleTypes.SET: {
        if (typeof REDIS_KEY !== "string")
          throw new TypeError("Invalid argument type");
        checkValue(REDIS_VALUE);
        const redis = await getRedis();
        await redis.set(REDIS_KEY, REDIS_VALUE, { expiration });
        break;
      }
      case HandleTypes.SET_ALL:
      case HandleTypes.SET_ALL_EX: {
        if (!redisData) throw new Error("handleSetRedis: redisData is missing");
        const redis = await getRedis();
        if (type === HandleTypes.SET_ALL) {
          await redis.mSet(mSetData(redisData));
          break;
        }
        const multi = redis.multi();
        try {
          for (const [key, value] of Object.entries(redisData)) {
            checkValue(value);
            multi.set(key, value, { expiration });
          }
          await multi.exec();
        } catch (error) {
          throw new Error(`handleSetRedis: in batch exec -> ${error}`);
        }
        break;
      }
    }
    return Response.json({ success: true, message: "OK" });
  } catch (error) {
    logger.error("Redis request failed", type, String(error));
    return Response.json({ error: `Server Error: ${error}` }, { status: 500 });
  }
}
