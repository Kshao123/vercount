import { NextResponse, type NextRequest } from "next/server";
import syncBusuanziData from "@/lib/sync-busuanzi-data";

export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const data = await request.json();
  const { host, path, protocol, isFirstUser } = data ?? {};

  // The response acknowledges the request even if upstream reporting fails.
  if (host && path && protocol) {
    await syncBusuanziData(host, path, protocol, isFirstUser);
  }

  return NextResponse.json({
    message: "sync busuanzi data successfully",
    success: true,
  });
}
