export const EXPIRATION_TIME = 60 * 60 * 24 * 30;
export const EXPIRATION_TIME_POST = EXPIRATION_TIME;

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 5000;
const BUSUANZI_URL =
  "https://busuanzi.ibruce.info/busuanzi?jsonpCallback=BusuanziCallback_777487655111";

export async function requestBusuanzi<T>(
  headers: HeadersInit,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(BUSUANZI_URL, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Busuanzi HTTP " + response.status);
      }
      return await consume(response);
    } catch (error) {
      if (attempt === MAX_RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export function getBusuanziSiteUVData(host: string, protocol: string) {
  const headers = {
    Referer: `${protocol}//${host}/`,
    Cookie: "busuanziId=89D15D1F66D2494F91FB315545BF9C2A",
  };

  return requestBusuanzi(headers, async (response) => {
    const jsonp = await response.text();
    const data = JSON.parse(jsonp.substring(34, jsonp.length - 13));
    return Number(data.site_uv || 0);
  });
}
