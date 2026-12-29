import { NextResponse, type NextRequest } from "next/server";
import { createTrace } from "@/lib/logger";
import syncBusuanziData from "@/lib/sync-busuanzi-data";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const trace = createTrace("POST /sync");
  trace.step("Reading request JSON");
  const data = await request.json().catch((error: unknown) => {
    trace.step("Request JSON could not be read");
    trace.finish("error");
    throw error;
  });
  const { host, path, protocol, isFirstUser } = data ?? {};

  // Wait for the report attempts before acknowledging the request.
  if (host && path && protocol) {
    trace.step("Dispatching Busuanzi report");
    await syncBusuanziData(host, path, protocol, isFirstUser, "/sync");
    trace.step("Busuanzi report attempts finished");
  } else {
    trace.step("Skipped Busuanzi report because page information is missing");
  }

  // The existing acknowledgement is independent of the upstream result.
  return trace.response(
    NextResponse.json({
      message: "sync busuanzi data successfully",
      success: true,
    }),
  );
}
