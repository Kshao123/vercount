import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "@redis/client";

const redisUrl = process.env.REDIS_URL;
assert.ok(redisUrl, "Missing REDIS_URL secret");

const endpoint =
  process.env.NODE_ENV === "production"
    ? "https://busuanzi.ksh7.com/redis"
    : "http://localhost:3000/redis";
const testTTL = 300;
const singleKey = "vercount:test:redis:single";
const setKey = "vercount:test:redis:visitors";
const member = "192.0.2.1";

async function post(data) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, REDIS_URL: redisUrl }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(
    response.status,
    200,
    `/redis type ${data.type} HTTP ${response.status}`,
  );
  return response.json();
}

async function checkWrite(redis, data) {
  const expected = data.redisData ?? { [data.REDIS_KEY]: data.REDIS_VALUE };
  try {
    const result = await post(data);
    assert.deepEqual(result, { success: true, message: "OK" });
    for (const [key, expectedValue] of Object.entries(expected)) {
      const [value, ttl] = await redis.multi().get(key).ttl(key).exec();
      assert.equal(value, String(expectedValue), `Unexpected value for ${key}`);
      assert.ok(ttl > 0, `Missing expiration for ${key}`);
    }
  } finally {
    // Shorten the API's 30-day TTL even when a response or value check fails.
    await Promise.all(
      Object.keys(expected).map((key) => redis.expire(key, testTTL)),
    );
  }
  console.log(`PASS /redis type ${data.type} — values and TTL verified`);
}

async function test(redis) {
  // Vary the values so stale data from another run cannot pass the checks.
  await checkWrite(redis, {
    type: 50,
    REDIS_KEY: singleKey,
    REDIS_VALUE: randomUUID(),
  });
  await checkWrite(redis, {
    type: 52,
    redisData: {
      "vercount:test:redis:batch:1": randomUUID(),
      "vercount:test:redis:batch:2": Date.now(),
    },
  });

  await redis.multi().sAdd(setKey, member).expire(setKey, testTTL).exec();
  const result = await post({ type: 41, REDIS_KEY: setKey });
  assert.deepEqual(result, { success: true, ips: [member] });
  const page = await post({ type: 41, REDIS_KEY: setKey, cursor: "0" });
  assert.deepEqual(page, { ...result, cursor: "0" });
  console.log("PASS /redis type 41 — set read verified");
}

const redis = createClient({
  url: redisUrl,
  RESP: 2,
  socket: {
    connectTimeout: 5000,
    socketTimeout: 30000,
    reconnectStrategy: false,
  },
});
redis.on("error", () => console.error("Redis connection failed"));
try {
  await redis.connect();
  await test(redis);
} finally {
  if (redis.isOpen) redis.destroy();
}
