import {
  EXPIRATION_TIME,
  getBusuanziSiteUVData,
} from "@/lib/get-busuanzi-data";
import logger from "@/lib/logger";
import { getRedis } from "@/storage";

const pendingUV = new Map<string, Promise<number>>();

// Preserve a concurrent sync, including one that replaced a legacy empty string.
const fillUV = `
  local current = redis.call('GET', KEYS[1])
  if current and current ~= '' then return current end
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return ARGV[1]
`;

async function cacheSiteUV(key: string, host: string, protocol: string) {
  const uv = await getBusuanziSiteUVData(host, protocol).catch((error) => {
    logger.error("Failed to load site UV", String(error));
    return 0;
  });
  const redis = await getRedis();
  const stored = await redis.eval(fillUV, {
    keys: [key],
    arguments: [String(uv), String(EXPIRATION_TIME)],
  });
  return Number(stored);
}

export function loadSiteUV(key: string, host: string, protocol: string) {
  let pending = pendingUV.get(key);
  if (!pending) {
    pending = cacheSiteUV(key, host, protocol).finally(() =>
      pendingUV.delete(key),
    );
    pendingUV.set(key, pending);
  }
  return pending;
}
