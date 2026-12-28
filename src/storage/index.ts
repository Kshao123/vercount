import { createClient } from "@redis/client";
import logger from "@/lib/logger";

function createRedisClient() {
  const client = createClient({
    url: process.env.REDIS_URL,
    RESP: 2,
    disableClientInfo: true,
    commandOptions: { timeout: 5000, rejectInFlight: true },
    socket: {
      connectTimeout: 3000,
      reconnectStrategy: (retries) => (retries < 1 ? 100 : false),
    },
  });

  // connectTimeout ends at TCP/TLS connect, before AUTH and SELECT finish.
  let handshakeTimeout: NodeJS.Timeout | undefined;
  client.on("connect", () => {
    handshakeTimeout = setTimeout(() => client.destroy(), 5000);
  });
  client.on("ready", () => clearTimeout(handshakeTimeout));
  client.on("end", () => clearTimeout(handshakeTimeout));
  client.on("error", (error) => {
    clearTimeout(handshakeTimeout);
    logger.error("Redis client error", error.message);
  });
  return client;
}

type RedisClient = ReturnType<typeof createRedisClient>;

// Share the in-flight connection across requests in this function instance.
const instance = globalThis as typeof globalThis & {
  vercountRedis?: { client: RedisClient; connection: Promise<RedisClient> };
};

export function getRedis() {
  if (!instance.vercountRedis?.client.isOpen) {
    const client = createRedisClient();
    instance.vercountRedis = { client, connection: client.connect() };
  }
  return instance.vercountRedis.connection;
}
