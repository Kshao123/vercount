import { after, type NextRequest, NextResponse } from "next/server";
import { MultiErrorReply } from "@redis/client";
import { createTrace } from "@/lib/logger";
import syncBusuanziData from "@/lib/sync-busuanzi-data";
import { recordVisit } from "@/lib/update-data";

export const maxDuration = 60;

const allowedOrigins = [
  "https://ksh7.com",
  "https://www.ksh7.com",
  "http://local.ksh7.com:4000",
];

export async function GET(req: NextRequest) {
  const trace = createTrace("GET /log");
  trace.step("Checking request origin");
  const origin = req.headers.get("origin");
  if (!origin || !allowedOrigins.includes(origin)) {
    trace.step("Request origin rejected");
    return trace.response(new NextResponse(null, { status: 403 }));
  }

  trace.step("Request origin accepted");
  const headers = { "Access-Control-Allow-Origin": origin };
  if (!req.url) {
    trace.step("Request URL missing");
    return trace.response(
      NextResponse.json({ error: "Missing url" }, { status: 400, headers }),
    );
  }

  // Preserve header precedence when choosing the visitor identifier.
  const ip =
    req.headers.get("X-Custom-IP")?.split(",", 1)[0] ||
    req.headers.get("X-Forwarded-For")?.split(",", 1)[0] ||
    req.headers.get("X-Real-IP");
  if (!ip) {
    trace.step("Visitor IP missing");
    return trace.response(
      NextResponse.json({ error: "Missing host" }, { status: 400, headers }),
    );
  }
  trace.step("Visitor IP resolved");

  const url = req.nextUrl.searchParams.get("url");
  if (!url) {
    trace.step("Page URL missing");
    return trace.response(
      NextResponse.json(
        { error: "Missing params url" },
        { status: 400, headers },
      ),
    );
  }

  try {
    trace.step("Normalizing page URL");
    // Domain aliases and index files share the same counters.
    const page = new URL(url);
    const host = page.host.replace("www.ksh7.com", "ksh7.com");
    const path = page.pathname.replace(/\/index(\.html?\/?)$/i, "/");
    const { protocol } = page;
    trace.step("Page URL normalized");
    const { counts, isFirstUser } = await recordVisit(
      host,
      path,
      protocol,
      ip,
      trace.step,
    );

    // Redis returns the live counts. Report to Busuanzi after the response.
    after(() => syncBusuanziData(host, path, protocol, isFirstUser, "/log"));
    trace.step("Scheduled background Busuanzi report");
    return trace.response(NextResponse.json(counts, { headers }));
  } catch (error) {
    trace.step("Visit processing failed", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
    // Keep the original command error, without exposing other transaction replies.
    const errorMessage =
      error instanceof MultiErrorReply
        ? error.replies[error.errorIndexes[0]]
        : error;
    return trace.response(Response.json({ errorMessage }, { status: 500 }));
  }
}
