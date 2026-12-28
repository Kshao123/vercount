import { getRedis } from "@/storage";
import { loadSiteUV } from "@/lib/get-before-data";

export async function recordVisit(
  host: string,
  path: string,
  protocol: string,
  ip: string,
) {
  const redis = await getRedis();
  const historyKey = `site_uv_live:${host}`;
  const visitorsKey = `site_uv:${host}`;

  // SCARD must see this visit's SADD before another visitor can update the set.
  const [history, isFirstUser, visitors, sitePV, pagePV] = await redis
    .multi()
    .get(historyKey)
    .sAdd(visitorsKey, ip)
    .sCard(visitorsKey)
    .incr(`site_pv:${host}`)
    .incr(`page_pv:${host}${path}`)
    .execTyped();

  const previousUV = history
    ? Number(history)
    : await loadSiteUV(historyKey, host, protocol);
  return {
    isFirstUser,
    counts: {
      site_uv: previousUV + visitors,
      site_pv: sitePV,
      page_pv: pagePV,
    },
  };
}
