import type { LogStep } from "@/lib/logger";

export const EXPIRATION_TIME = 60 * 60 * 24 * 30;
export const EXPIRATION_TIME_POST = EXPIRATION_TIME;

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 300;
const BUSUANZI_URL =
  "https://busuanzi.ibruce.info/busuanzi?jsonpCallback=BusuanziCallback_777487655111";

export async function requestBusuanzi<T>(
  headers: HeadersInit,
  consume: (response: Response) => Promise<T>,
  logStep?: LogStep,
): Promise<T> {
  // Five per-attempt timeouts and four delays fit within /sync's 30s budget.
  for (let attempt = 1; ; attempt++) {
    logStep?.("Requesting Busuanzi", { attempt, maxAttempts: MAX_ATTEMPTS });
    try {
      const response = await fetch(BUSUANZI_URL, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      logStep?.("Busuanzi responded", { attempt, status: response.status });
      if (!response.ok) {
        // Release the failed response while preserving its HTTP status on error.
        await response.body?.cancel().catch(() => {});
        throw new Error("Busuanzi HTTP " + response.status);
      }
      const result = await consume(response);
      logStep?.("Busuanzi response handled", { attempt });
      return result;
    } catch (error) {
      logStep?.("Busuanzi attempt failed", {
        attempt,
        error: error instanceof Error ? error.name : "UnknownError",
      });
      if (attempt === MAX_ATTEMPTS) throw error;
      logStep?.("Waiting to retry Busuanzi", { delayMs: RETRY_DELAY_MS });
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
}

export function getBusuanziSiteUVData(
  host: string,
  protocol: string,
  logStep?: LogStep,
) {
  const headers = {
    Referer: `${protocol}//${host}/`,
    Cookie: "busuanziId=89D15D1F66D2494F91FB315545BF9C2A",
  };

  return requestBusuanzi(
    headers,
    async (response) => {
      // The site UV is wrapped in the configured JSONP callback.
      const jsonp = await response.text();
      const data = JSON.parse(jsonp.substring(34, jsonp.length - 13));
      return Number(data.site_uv || 0);
    },
    logStep,
  );
}
