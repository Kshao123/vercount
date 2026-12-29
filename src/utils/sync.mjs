import {
  migrateOnline,
  getOriginSiteData,
  siteHost as host,
  COUNTS,
  getFile,
} from "./migrate.mjs";
import { syncToGist } from "./gist.mjs";
import { redisHandler } from "./services.mjs";
import {
  DEVELOPMENT_SITE_IP_FILE,
  DevelopmentSiteFile,
  isSyncDevelopment,
} from "./constants.mjs";

const isProduction = process.env.NODE_ENV === "production";
const ORIGIN_SITE_FILE = "origin-site.json";
const CURRENT_SITE_IP_FILE = "site-ip.json";

// 每次运行只执行一轮同步，失败时用最后一个阶段定位中断位置。
const startedAt = performance.now();
let stage = "启动";

function log(message, details = {}, level = "info") {
  console[level](
    `[sync] ${stage} | ${message}`,
    JSON.stringify({
      elapsedMs: Math.round(performance.now() - startedAt),
      ...details,
    }),
  );
}

async function syncFilesToGist(originSiteUvData, siteIps) {
  // 两轮都使用生产页面快照 counts.json。开发站点的 UV 和 IP 使用独立文件名。
  // syncToGist 默认会删除目标 Gist 中本轮文件清单以外的文件。
  const counts = JSON.parse(await getFile(COUNTS));
  const config = {
    GIST_ID: "b3f461eb23fa0bebbc56b6f76062ef70",
    FILES: {
      [COUNTS]: counts,
      [isSyncDevelopment ? DevelopmentSiteFile : ORIGIN_SITE_FILE]:
        originSiteUvData,
      [isSyncDevelopment ? DEVELOPMENT_SITE_IP_FILE : CURRENT_SITE_IP_FILE]: {
        length: siteIps.length,
        ips: siteIps,
      },
    },
    OPTIONS: {
      description: "site uv sync",
    },
  };

  log("准备同步快照", {
    files: Object.keys(config.FILES),
    visitors: siteIps.length,
  });
  await syncToGist(config.GIST_ID, config.FILES, config.OPTIONS);
  log("快照同步完成");
}

// type 41 使用字符串游标读取 Redis 集合。SSCAN 可能重复返回成员，
// 也可能返回空页，结束条件只看游标，最终用 Set 去重后写入快照。
async function getCurrentSiteIps() {
  const ips = new Set();
  let cursor = "0";
  let pages = 0;
  do {
    pages++;
    log("请求访客集合", { page: pages });
    const response = await redisHandler({
      type: 41,
      REDIS_KEY: `site_uv:${host}`,
      cursor,
    });
    if (!response?.success || !Array.isArray(response.ips)) {
      throw new Error("Failed to read site IPs from Redis");
    }
    for (const ip of response.ips) ips.add(ip);
    // 旧版 /redis 一次返回全部成员，缺少 cursor 时按末页处理。
    cursor = String(response.cursor ?? "0");
    log("访客分页读取完成", {
      page: pages,
      received: response.ips.length,
      uniqueVisitors: ips.size,
      hasMore: cursor !== "0",
    });
  } while (cursor !== "0");
  return Array.from(ips);
}

async function sync() {
  log("开始同步", {
    host,
    development: isSyncDevelopment,
    redisEndpoint: isProduction || isSyncDevelopment ? "remote" : "localhost",
    skipRedis: Number(process.env.SYNC_LOCAL) === 1,
  });

  // 普通同步只采集并备份快照。Redis 计数由手动初始化工作流写入。
  stage = "页面统计";
  log("开始读取站点地图并采集页面 PV");
  const pages = await migrateOnline();
  log("页面统计阶段结束", pages);

  stage = "站点统计";
  log("请求不算子首页统计");
  const siteData = await getOriginSiteData();
  const hasSiteCounts = siteData?.site_uv != null && siteData?.site_pv != null;
  if (hasSiteCounts) {
    log("获取站点统计成功", { uv: siteData.site_uv, pv: siteData.site_pv });
  } else {
    log("站点 UV 或 PV 缺失", {}, "warn");
  }

  // Redis 只读访客集合，任意一页读取失败都会中断备份。
  stage = "访客集合";
  const siteIps = await getCurrentSiteIps();
  stage = "Gist 备份";
  log("读取页面快照", { file: COUNTS });
  await syncFilesToGist(siteData, siteIps);

  const complete = !pages.missing && hasSiteCounts;
  stage = "汇总";
  log(
    complete ? "同步完成" : "同步结束，部分数据缺失",
    { pages, hasSiteCounts, visitors: siteIps.length },
    complete ? "info" : "warn",
  );
}

try {
  await sync();
} catch (error) {
  // 第三方异常可能包含请求头和响应体，只输出异常类型与可用的 HTTP 状态。
  log(
    "同步中断",
    { error: error?.name, status: error?.status, code: error?.code },
    "error",
  );
  process.exitCode = 1;
}
