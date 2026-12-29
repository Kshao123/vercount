import { getRedis } from "@/storage";
import { loadSiteUV } from "@/lib/get-before-data";
import type { LogStep } from "@/lib/logger";

export async function recordVisit(
  host: string,
  path: string,
  protocol: string,
  ip: string,
  logStep: LogStep,
) {
  logStep("Acquiring Redis connection");
  const redis = await getRedis();
  const historyKey = `site_uv_live:${host}`;
  const visitorsKey = `site_uv:${host}`;

  // Read historical UV, deduplicate the visitor and increment both PV counters
  // in one round trip. SCARD sees the result of this visit's SADD.
  logStep("Running Redis visit transaction");
  const [history, isFirstUser, visitors, sitePV, pagePV] = await redis
    .multi()
    .get(historyKey)
    .sAdd(visitorsKey, ip)
    .sCard(visitorsKey)
    .incr(`site_pv:${host}`)
    .incr(`page_pv:${host}${path}`)
    .execTyped();

  logStep("Redis visit transaction completed", {
    cachedSiteUV: Boolean(history),
  });
  const previousUV = history
    ? Number(history)
    : await loadSiteUV(historyKey, host, protocol, logStep);
  logStep("Combined historical and live counters");
  return {
    isFirstUser,
    counts: {
      site_uv: previousUV + visitors,
      site_pv: sitePV,
      page_pv: pagePV,
    },
  };
}
