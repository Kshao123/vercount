import { after, NextRequest, NextResponse } from "next/server";
import { MultiErrorReply } from "@redis/client";
import logger from "@/lib/logger";
import syncBusuanziData from "@/lib/sync-busuanzi-data";
import { recordVisit } from "@/lib/update-data";

export const maxDuration = 60;

const allowedOrigins = [
  "https://ksh7.com",
  "https://www.ksh7.com",
  "http://local.ksh7.com:4000",
];

export async function GET(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin || !allowedOrigins.includes(origin)) {
    return new NextResponse(null, { status: 403 });
  }

  const headers = { "Access-Control-Allow-Origin": origin };
  if (!req.url) {
    return NextResponse.json(
      { error: "Missing url" },
      { status: 400, headers },
    );
  }
  const ip =
    req.headers.get("X-Custom-IP")?.split(",", 1)[0] ||
    req.headers.get("X-Forwarded-For")?.split(",", 1)[0] ||
    req.headers.get("X-Real-IP");
  if (!ip) {
    return NextResponse.json(
      { error: "Missing host" },
      { status: 400, headers },
    );
  }

  const url = req.nextUrl.searchParams.get("url");
  if (!url) {
    return NextResponse.json(
      { error: "Missing params url" },
      { status: 400, headers },
    );
  }

  try {
    const page = new URL(url);
    const host = page.host.replace("www.ksh7.com", "ksh7.com");
    const path = page.pathname.replace(/\/index(\.html?\/?)$/i, "/");
    const { protocol } = page;
    const { counts, isFirstUser } = await recordVisit(host, path, protocol, ip);
    after(() => syncBusuanziData(host, path, protocol, isFirstUser));
    return NextResponse.json(counts, { headers });
  } catch (error) {
    logger.error(`Error processing visit: ${error}`);
    // Keep the original command error, without exposing other transaction replies.
    const errorMessage =
      error instanceof MultiErrorReply
        ? error.replies[error.errorIndexes[0]]
        : error;
    return Response.json({ errorMessage }, { status: 500 });
  }
}
