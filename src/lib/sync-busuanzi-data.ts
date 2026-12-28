import { requestBusuanzi } from "@/lib/get-busuanzi-data";
import logger from "@/lib/logger";

export default async function syncBusuanziData(
  host: string,
  path: string,
  protocol: string,
  isFirstUser?: number,
) {
  const headers: Record<string, string> = {
    Referer: `${protocol}//${host}${path}`,
  };

  // Reuse the existing cookie for repeat visitors only.
  if (!isFirstUser) {
    headers["Cookie"] = "busuanziId=2B13C109D79D4BB5B4195A57E61D3086";
  }

  try {
    await requestBusuanzi(headers, async (response) => {
      // An accepted report must not be retried if releasing the stream fails.
      await response.body?.cancel().catch(() => {});
    });
  } catch (error) {
    logger.error("Busuanzi sync failed", String(error));
  }
}
