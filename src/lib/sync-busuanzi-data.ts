import { requestBusuanzi } from "@/lib/get-busuanzi-data";
import { createTrace } from "@/lib/logger";

export default async function syncBusuanziData(
  host: string,
  path: string,
  protocol: string,
  isFirstUser?: number,
  source?: "/log" | "/sync",
) {
  const trace = createTrace("Busuanzi report");
  const headers: Record<string, string> = {
    Referer: `${protocol}//${host}${path}`,
  };

  // Reuse the existing cookie for repeat visitors only.
  if (!isFirstUser) {
    headers["Cookie"] = "busuanziId=2B13C109D79D4BB5B4195A57E61D3086";
  }

  trace.step("Prepared Busuanzi report", {
    repeatVisitor: !isFirstUser,
    source: source ?? "unknown",
  });
  try {
    await requestBusuanzi(
      headers,
      async (response) => {
        // An accepted report must not be retried if releasing the stream fails.
        await response.body?.cancel().catch(() => {});
      },
      trace.step,
    );
    trace.finish("info", "Busuanzi sync completed");
  } catch (error) {
    trace.step("Busuanzi report could not be confirmed", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
    trace.finish("error", "Busuanzi sync failed");
  }
}
