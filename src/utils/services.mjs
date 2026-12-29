const isProduction = process.env.NODE_ENV === "production";

// SYNC_LOCAL 会跳过所有 Redis 请求，包含后续的访客集合读取。
const isSyncLocal = Number(process.env.SYNC_LOCAL) === 1;
const isSyncDevelopment = Number(process.env.SYNC_DEV) === 1;

export async function redisHandler(data, maxRetries = 3) {
  const { type } = data;
  if (isSyncLocal) {
    console.warn("[sync] SYNC_LOCAL 已跳过 Redis 请求", { type });
    return;
  }

  // 请求体包含连接凭据和统计数据，日志仅输出操作类型、请求状态和重试进度。
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    let status;
    try {
      const response = await fetch(
        isProduction || isSyncDevelopment
          ? "https://busuanzi.ksh7.com/redis"
          : "http://localhost:3000/redis",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            ...data,
            REDIS_URL: process.env.REDIS_URL,
          }),
        },
      );
      status = response.status;
      const result = await response.json();
      // 已解析的业务响应直接交给调用方处理，避免重复提交写操作。
      const success = result?.success === true;
      console[success ? "info" : "warn"]("[sync] Redis 接口响应", {
        type,
        attempt: attempt + 1,
        status,
        success,
      });
      return result;
    } catch (error) {
      const details = { type, attempt: attempt + 1, status, error: error.name };
      if (attempt === maxRetries - 1) {
        console.error("[sync] Redis 接口重试耗尽", details);
        return;
      }
      // 网络异常或响应体解析失败时指数退避，默认依次等待 1 秒和 2 秒。
      const delayMs = 1000 * 2 ** attempt;
      console.warn("[sync] Redis 接口等待重试", { ...details, delayMs });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
