// 普通同步和手动初始化共享采集逻辑。这里仅访问站点地图和不算子。
import * as cheerio from "cheerio";
import fs from "fs/promises";
import path from "path";
import { DevelopmentSiteCOUNTS, isSyncDevelopment } from "./constants.mjs";

export const SITE_MAP = "sitemap.xml";
export const COUNTS = "counts.json";
export const BUSUANZI_URL =
  "https://busuanzi.ibruce.info/busuanzi?jsonpCallback=BusuanziCallback_777487655111";
// 沿用同步工作流的站点选择规则，非空 SITE_URL 会选中生产首页。
const siteUrl =
  process.env.SITE_URL || process.env.NODE_ENV === "production"
    ? "https://ksh7.com/"
    : "http://local.ksh7.com:4000/";
export const siteHost = new URL(siteUrl).host;

export function getOriginSiteData() {
  return fetchBusuanziData(BUSUANZI_URL, {
    Referer: siteUrl,
    Cookie: "busuanziId=89D15D1F66D2494F91FB315545BF9C2A",
  });
}

export const __dirname = import.meta.dirname;

export async function saveFile(name, value) {
  await fs.writeFile(path.join(__dirname, `./files/${name}`), value, "utf8");
}

export async function getFile(name) {
  return await fs.readFile(path.join(__dirname, `./files/${name}`), "utf8");
}

function getRedisKey(url) {
  const urlConstants = new URL(url);
  const { host, pathname, protocol } = urlConstants;
  const realPath = pathname.replace(/\/index(\.html?\/?)$/i, "");
  return [`page_pv:${host}${realPath}`, host, pathname, protocol];
}

export async function fetchBusuanziData(url, headers) {
  // 定时采集有独立的重试节奏。每次失败后都等待 1 秒，包括最后一次。
  const MAX_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    let status;
    try {
      const response = await fetch(url, {
        method: "GET",
        headers,
      });
      status = response.status;
      if (!response.ok) throw new Error("Busuanzi HTTP error");
      const dataStr = await response.text();
      // 按固定 JSONP 回调格式去掉前缀和后缀，再解析统计结果。
      return JSON.parse(dataStr.substring(34, dataStr.length - 13));
    } catch (e) {
      const exhausted = attempt + 1 === MAX_RETRIES;
      console[exhausted ? "error" : "warn"]("[sync] 不算子请求失败", {
        page: headers?.Referer?.split(/[?#]/, 1)[0],
        attempt: attempt + 1,
        status,
        error: e.name,
        exhausted,
      });
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  return null;
}

function parseUrlsFromSiteMap(sitemap) {
  const $ = cheerio.load(sitemap, {
    xmlMode: true,
  });

  let urls = $("loc")
    .map((index, item) => {
      return $(item).text();
    })
    .get();

  // 开发轮只采集文章和早期使用年月路径的页面，生产轮处理完整站点地图。
  urls = isSyncDevelopment
    ? urls.filter((url) => url.includes("post") || url.includes("/2020/04"))
    : urls;

  return urls.map((url) => {
    const nextUrl = isSyncDevelopment
      ? url.replace("https://ksh7.com", "http://local.ksh7.com:4000")
      : url;
    return [nextUrl];
  });
}

export async function getPostUrls(sitemap = "https://ksh7.com/sitemap.xml") {
  let status;
  try {
    const response = await fetch(sitemap);
    status = response.status;
    if (!response.ok) {
      throw new Error(`Failed to fetch sitemap: ${response.status}`);
    }
    const dataStr = await response.text();
    return parseUrlsFromSiteMap(dataStr);
  } catch (error) {
    console.error("[sync] 站点地图读取失败", { error: error.name, status });
  }
}

/**
 * 按站点地图顺序启动请求。生产环境同时查询原路径与 index.html，开发环境
 * 只查询原路径。页间等待从发起请求开始计算，慢请求可能与后续页面重叠。
 */
async function updateCountLoop(urls) {
  const countEntries = {};
  const delayTime = 2000;

  for (let i = 0; i < urls.length; i++) {
    const [url] = urls[i];
    const [key, host, path, protocol] = getRedisKey(url);
    console.info("[sync] 开始采集页面", {
      page: i + 1,
      total: urls.length,
      path,
    });
    const getHeaders = (isHtml) => {
      return {
        Referer: isHtml
          ? `${protocol}//${host}${path}index.html`
          : `${protocol}//${host}${path}`,
        Cookie: "busuanziId=89D15D1F66D2494F91FB315545BF9C2A",
      };
    };

    const item = { key, pagePv: 0, htmlPv: 0, rootPagePv: 0 };
    countEntries[key] = item;

    if (!isSyncDevelopment) {
      item.htmlPv = fetchBusuanziData(BUSUANZI_URL, getHeaders(true)).then(
        (res) => {
          countEntries[key].htmlPv = res?.page_pv;
        },
      );
    }

    item.rootPagePv = fetchBusuanziData(BUSUANZI_URL, getHeaders()).then(
      (res) => {
        countEntries[key].rootPagePv = res?.page_pv;
      },
    );

    // 每页均等待 2 秒，避免短时间集中请求不算子。
    await new Promise((resolve) => setTimeout(() => resolve(), delayTime));
  }

  // 部分请求仍在执行，先等待对应 Promise 完成，再计算每个页面的总 PV。
  const errorPageKeys = [];

  for (const key in countEntries) {
    const item = countEntries[key];
    if (item.htmlPv instanceof Promise) {
      try {
        await item.htmlPv;
      } catch (error) {
        errorPageKeys.push({ key: item.key, reason: error, fields: "htmlPv" });
      }
    }

    if (item.rootPagePv instanceof Promise) {
      try {
        await item.rootPagePv;
      } catch (error) {
        errorPageKeys.push({
          key: item.key,
          reason: error,
          fields: "rootPagePv",
        });
      }
    }

    if (isSyncDevelopment) {
      countEntries[item.key].pagePv = item.rootPagePv;
    } else {
      countEntries[item.key].pagePv = item.htmlPv + item.rootPagePv;
    }
  }

  if (errorPageKeys.length) {
    console.warn("[sync] 页面请求异常", { count: errorPageKeys.length });
  }

  if (errorPageKeys?.length && !isSyncDevelopment) {
    await saveFile(
      "errorPageKeys.json",
      JSON.stringify({
        date: new Date().toISOString(),
        errorPageKeys,
      }),
    );
  }

  return countEntries;
}

/**
 * local files 迁移步骤：
 * 根据 todo 顺序来
 */
export async function migrateLocal() {
  const sitemap = await getFile(SITE_MAP);
  // 从 sitemap 中获取所有 post url
  const filteredUrls = parseUrlsFromSiteMap(sitemap);

  // const counts = await updateCountLoop(filteredUrls.slice(0, 4));
  // todo 2 获取对应在 busaunzi 的数据
  // const counts = await updateCountLoop(filteredUrls);
  // saveFile(COUNTS, JSON.stringify(counts));

  // todo 3
  // const counts = JSON.parse(await getFile(COUNTS));
  // console.log(counts);

  console.log("migrate done");
}

// migrateLocal();

export async function collectPageCounts({
  sitemap,
  forInitialization = false,
} = {}) {
  const filteredUrls = await getPostUrls(sitemap);
  if (!filteredUrls) throw new Error("Sitemap unavailable");
  console.info("[sync] 站点地图解析完成", { pages: filteredUrls.length });

  if (forInitialization) {
    // 与 /log 的计数键对齐。例如 /about/index.html 归入 /about/，
    // 再由采集循环查询目录和 index.html 各一次。普通同步保留原快照键名。
    const pages = new Set();
    for (const [url] of filteredUrls) {
      const page = new URL(url);
      const host = page.host.replace("www.ksh7.com", "ksh7.com");
      if (host !== siteHost) throw new Error("Unexpected sitemap host");
      const path = page.pathname.replace(/\/index(\.html?\/?)$/i, "/");
      pages.add(`${page.protocol}//${host}${path}`);
    }
    return updateCountLoop(Array.from(pages, (url) => [url]));
  }
  return updateCountLoop(filteredUrls);
}

export async function migrateOnline(config) {
  const counts = await collectPageCounts(config);
  const file = isSyncDevelopment ? DevelopmentSiteCOUNTS : COUNTS;
  await saveFile(file, JSON.stringify(counts));
  console.info("[sync] 页面快照已保存", { file });

  const pages = Object.values(counts);
  const missing = pages.filter(
    ({ pagePv }) => pagePv == null || Number.isNaN(pagePv),
  ).length;
  return { total: pages.length, missing };
}

// migrate();
