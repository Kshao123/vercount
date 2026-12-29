# 站点统计同步

[`sync.mjs`](./sync.mjs) 从不算子采集页面和站点统计，读取 Redis 访客集合，保存本地快照并备份到 Gist。只有手动运行的 [`init-counts.mjs`](./init-counts.mjs) 负责向 Redis 合并写入计数。

## 手动初始化 Redis

仓库所有者在 GitHub Actions 中选择 **Initialize Redis Counts → Run workflow**。该工作流仅支持手动触发，依次初始化生产站点和开发站点，复用普通同步的页面筛选、每页 2 秒等待和失败重试规则。Runner 需要通过 `REDIS_URL` 直连 Redis 并执行 Lua 脚本。初始化只需配置 `REDIS_URL` 这一项 Secret。[工作流配置](../../.github/workflows/init-counts.yml)

初始化使用当轮采集的数据，按 `page_pv:<host><path>`、`site_pv:<host>`、`site_uv_live:<host>` 三类键逐个合并，写入时清除原有过期时间。页面路径与 `/log` 对齐，例如 `/about/index.html` 计入 `/about/`。`site_uv:<host>` 是访客集合，由 `/log` 在历史 UV 上叠加集合人数。

| Redis 当前计数 R | 不算子计数 B | 写入值           | 示例              |
| ---------------- | ------------ | ---------------- | ----------------- |
| 键不存在         | 有效         | B                | 缺失、80 → 80     |
| R < 1000         | 有效         | R + B            | 999、80 → 1079    |
| R ≥ 1000         | R ≤ B        | B                | 1000、1500 → 1500 |
| R ≥ 1000         | R > B        | R + floor(B / 2) | 1500、101 → 1550  |

脚本按每批最多 100 个计数键在 Redis 内原子合并，并把已完成的键名记录在常驻集合 `vercount:initialized:<host>`。重跑会跳过已初始化且仍存在的计数，保留后续实时访问增量。上游计数缺失时跳过对应键并将本轮标为失败，重新运行可补齐缺失项。日志中 `added`、`replaced`、`boosted`、`skipped` 分别表示全量相加、取不算子值、加半数和已初始化跳过的键数。

## 普通同步运行方式

在 GitHub Actions 中选择 **Sync Repository Counts → Run workflow**。仓库所有者可以手动触发。定时任务使用 UTC 表达式 `0 16 */29 * *`，即每月 1 日和当月存在的 30 日 16:00 UTC，北京时间为次日 00:00。工作流依次运行生产轮和开发轮，最后自动提交仓库中的快照变更。[工作流配置](../../.github/workflows/sync-counts.yml)

本地运行使用 Node.js 24 和项目指定的 pnpm。在仓库根目录安装完整依赖，脚本会用到开发依赖中的 Cheerio 和 Octokit。

```powershell
pnpm install --frozen-lockfile
```

将以下凭据注入当前进程的环境变量，脚本直接读取 `process.env`。

| 环境变量       | GitHub Actions Secret | 用途                                                                        |
| -------------- | --------------------- | --------------------------------------------------------------------------- |
| `GITHUB_TOKEN` | `GIST_GITHUB_TOKEN`   | 读取、创建和更新目标 Gist，令牌需要对应的 Gist 权限                         |
| `REDIS_URL`    | `REDIS_URL`           | 普通同步用它调用 `/redis` 读取访客。初始化使用 `@redis/client` 直连 Redis。 |

下列命令分别复现普通同步的两轮执行。两轮都会读取远程 Redis、更新同一个 Gist，并保存 `src/utils/files/` 下的快照。执行前将 `SITE_URL` 留空。

```powershell
# 生产轮
$env:NODE_ENV = 'production'
$env:SYNC_DEV = '0'
$env:SYNC_LOCAL = '0'
node ./src/utils/sync.mjs

# 开发轮
$env:NODE_ENV = 'development'
$env:SYNC_DEV = '1'
node ./src/utils/sync.mjs
```

## 同步顺序与写入范围

| 步骤         | 生产轮                                            | 开发轮                                                                         |
| ------------ | ------------------------------------------------- | ------------------------------------------------------------------------------ |
| 页面采集     | 遍历线上站点地图，合并原路径和 `index.html` 的 PV | 筛选 URL 包含 `post` 或 `/2020/04` 的页面，将域名替换为开发站点，只取原路径 PV |
| 本地页面快照 | `files/counts.json`                               | `files/local-counts.json`                                                      |
| 站点首页     | `https://ksh7.com/`                               | `http://local.ksh7.com:4000/`                                                  |
| Gist 文件    | `counts.json`、`origin-site.json`、`site-ip.json` | `counts.json`、`local-site.json`、`local-site-ip.json`                         |

1. [页面采集](./migrate.mjs)读取线上 `sitemap.xml`，按顺序发起查询，每页等待 2 秒。采集结束后保存页面快照。
2. 使用首页作为 Referer 获取不算子站点 UV 和 PV。通过类型 41 读取 `site_uv:<host>`，从字符串游标 `"0"` 开始，直到下一游标为 `"0"`。脚本对访客去重，兼容旧接口一次返回完整集合的格式。
3. [Gist 备份](./gist.mjs)读取生产快照 `counts.json`，将它与当轮站点统计、访客 IP 列表一起上传。开发轮也依赖这份生产快照。当前默认开启 `deleteOrphaned`，每轮会删除目标 Gist 中本轮清单以外的文件，开发轮会移除上一轮的 `origin-site.json` 和 `site-ip.json`。

### 其他环境配置

- `NODE_ENV=production` 或 `SYNC_DEV=1` 时，请求 `https://busuanzi.ksh7.com/redis`。两者都未启用时请求 `http://localhost:3000/redis`。页面筛选和快照命名由 `SYNC_DEV` 单独决定。
- 按当前条件表达式，非空 `SITE_URL` 会选中生产首页。脚本使用内置地址，传入自定义地址也会选中生产首页。
- `SYNC_LOCAL=1` 跳过全部 Redis 请求。页面采集和本地文件保存仍会执行，随后因无法读取访客集合而在 Gist 备份前中断。

## 日志与排查

在工作流日志中搜索 `[sync]`。先看最后一条汇总或中断记录，再回到对应阶段。主流程的 `elapsedMs` 为从本轮启动到当前日志的累计毫秒数。

| 日志或字段           | 含义与排查方式                                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `不算子请求失败`     | 用 `page`、`status`、`attempt` 定位页面和响应。定时脚本最多请求 3 次，每次失败后等待 1 秒。`exhausted=true` 表示本次采集已耗尽尝试次数。实时接口另用 `requestBusuanzi`，最多请求 5 次，间隔 300 毫秒。 |
| `Redis 接口等待重试` | 网络异常或 JSON 解析失败时最多请求 3 次，先后等待 1 秒、2 秒。收到可解析的错误响应时直接记录 HTTP 状态与 `success`。403 时核对工作流和服务端的 `REDIS_URL` 配置。                                      |
| `访客分页读取完成`   | `received` 为本页数量，`uniqueVisitors` 为累计去重数，`hasMore` 表示还有后续页。空页也可能还有下一页。                                                                                                 |
| `汇总`               | `pages.total` 为页面键数，`pages.missing` 为缺失的页面 PV 数。`hasSiteCounts` 表示上游同时返回了 UV 和 PV，零值有效。数据缺失时会输出警告。                                                            |
| `同步中断`           | 进程以退出码 1 结束。结合阶段与上一条日志检查站点地图、Redis 分页、快照读取或 Gist 权限。中断前已完成的写入会保留。                                                                                    |
