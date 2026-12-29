import {
  EXPIRATION_TIME,
  getBusuanziSiteUVData,
} from "@/lib/get-busuanzi-data";
import logger, { type LogStep } from "@/lib/logger";
import { getRedis } from "@/storage";

const pendingUV = new Map<string, Promise<number>>();

// Preserve a concurrent sync, including one that replaced a legacy empty string.
const fillUV = `
  local current = redis.call('GET', KEYS[1])
  if current and current ~= '' then return current end
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return ARGV[1]
`;

async function cacheSiteUV(
  key: string,
  host: string,
  protocol: string,
  logStep: LogStep,
) {
  logStep("Fetching historical UV from Busuanzi");
  const uv = await getBusuanziSiteUVData(host, protocol, logStep).catch(
    (error) => {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      logger.error("Failed to load site UV", errorName);
      logStep("Using zero fallback for historical UV", { error: errorName });
      return 0;
    },
  );
  logStep("Writing historical UV cache if empty");
  const redis = await getRedis();
  const stored = await redis.eval(fillUV, {
    keys: [key],
    arguments: [String(uv), String(EXPIRATION_TIME)],
  });
  return Number(stored);
}

export async function loadSiteUV(
  key: string,
  host: string,
  protocol: string,
  logStep: LogStep,
) {
  // Concurrent requests for this site share one upstream lookup and cache fill.
  let pending = pendingUV.get(key);
  if (!pending) {
    pending = cacheSiteUV(key, host, protocol, logStep).finally(() =>
      pendingUV.delete(key),
    );
    pendingUV.set(key, pending);
  } else {
    logStep("Waiting for in-flight historical UV lookup");
  }
  const uv = await pending;
  logStep("Historical UV ready");
  return uv;
}
