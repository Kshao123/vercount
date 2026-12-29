import { createClient } from "@redis/client";
import { collectPageCounts, getOriginSiteData, siteHost } from "./migrate.mjs";

// KEYS[1] 保存该站点已初始化的键名，其余键和 ARGV 中的不算子计数一一对应。
// 在 Redis 内完成读取、合并和写入，避免覆盖 /log 并发产生的增量。
const mergeCounts = `
  local initialized = KEYS[1]
  local added, replaced, boosted, skipped = 0, 0, 0, 0
  for i = 2, #KEYS do
    local key = KEYS[i]
    local current = redis.call('GET', key)
    if current and redis.call('SISMEMBER', initialized, key) == 1 then
      redis.call('PERSIST', key)
      skipped = skipped + 1
    else
      local value = tonumber(current or '0')
      local origin = tonumber(ARGV[i - 1])
      if not value or value < 0 or value ~= math.floor(value) then
        return redis.error_reply('Invalid Redis counter')
      end
      if value < 1000 then
        value = value + origin
        added = added + 1
      elseif value > origin then
        value = value + math.floor(origin / 2)
        boosted = boosted + 1
      else
        value = origin
        replaced = replaced + 1
      end
      if value > 9007199254740991 then
        return redis.error_reply('Counter exceeds safe integer range')
      end
      redis.call('SADD', initialized, key)
      redis.call('SET', key, string.format('%.0f', value))
    end
  end
  return {added, replaced, boosted, skipped}
`;

// 不算子可能返回数字字符串。空值、负数和无效响应不能作为零参与累加。
function parseCount(value) {
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return Number(value);
  return typeof value === "number" ? value : NaN;
}

async function initialize() {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.error("[init] 缺少 REDIS_URL");
    process.exitCode = 1;
    return;
  }
  console.info("[init] 开始采集", { host: siteHost });
  const counts = await collectPageCounts({ forInitialization: true });
  const pages = Object.entries(counts);
  if (!pages.length) {
    console.error("[init] 站点地图没有可用页面");
    process.exitCode = 1;
    return;
  }
  const site = await getOriginSiteData();

  // 上游失败时不把空值当作 0，已采集的有效键仍可独立完成初始化。
  const entries = [];
  let missing = 0;
  function addCounter(key, value) {
    if (!Number.isSafeInteger(value) || value < 0) {
      missing++;
      console.warn("[init] 跳过无效计数", { key });
      return;
    }
    entries.push([key, String(value)]);
  }
  for (const [key, page] of pages) {
    // 开发模式的 htmlPv 固定为 0；生产模式需要两种路径都采集成功。
    const root = parseCount(page.rootPagePv);
    const html = parseCount(page.htmlPv);
    addCounter(key, root >= 0 && html >= 0 ? root + html : NaN);
  }
  // site_uv 保存真实访客集合，初始化只合并历史 UV 基数与站点 PV。
  addCounter(`site_uv_live:${siteHost}`, parseCount(site?.site_uv));
  addCounter(`site_pv:${siteHost}`, parseCount(site?.site_pv));

  // 采集全部结束后才连接 Redis，按小批次提交以缩短单次脚本占用时间。
  const redis = createClient({
    url,
    RESP: 2,
    socket: {
      connectTimeout: 5000,
      socketTimeout: 30000,
      reconnectStrategy: false,
    },
  });
  redis.on("error", () => console.error("[init] Redis 连接异常"));
  const batchSize = 100;
  const initialized = `vercount:initialized:${siteHost}`;
  try {
    await redis.connect();
    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const batch = entries.slice(offset, offset + batchSize);
      const [added, replaced, boosted, skipped] = await redis.eval(
        mergeCounts,
        {
          keys: [initialized, ...batch.map(([key]) => key)],
          arguments: batch.map(([, value]) => value),
        },
      );
      console.info("[init] 已处理计数", {
        processed: offset + batch.length,
        total: entries.length,
        added,
        replaced,
        boosted,
        skipped,
      });
    }
  } finally {
    if (redis.isOpen) redis.destroy();
  }
  if (missing) {
    console.error("[init] 部分计数缺失，可重新运行补齐", { missing });
    process.exitCode = 1;
  }
}

try {
  await initialize();
} catch (error) {
  console.error("[init] 初始化中断", { name: error.name, code: error.code });
  process.exitCode = 1;
}
