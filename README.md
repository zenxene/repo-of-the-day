# Repository Of The Day

每日精选一个值得关注的 GitHub 项目：现代深色静态站 + RSS，全部由 GitHub Actions 每日生成并部署到 GitHub Pages，零服务器、零依赖（Node 20+ 内置 `fetch`/`fs`）。

灵感来自 Trendshift 的仓库信息结构（描述、语言、stars、forks、license、增长、排名），但做成「每天只推一个」的精选站。

## 架构

```
config.json            topics / 权重 / 排除名单（可调）
scripts/generate.mjs   多路 Search API 查询 → 评分 → 选出当日精选 + 10 个候选
data/history.json      历史入选记录（Actions 每日回提交，近 60 天不重复入选）
dist/                  生成产物：index.html / archive.html / feed.xml / data.json / 404.html
.github/workflows/daily.yml   cron 每日 01:00 UTC + 手动触发 + push main
```

流程：Actions 运行生成器 → 回提交 `history.json`（`[skip ci]` 防循环触发）→ `upload-pages-artifact` + `deploy-pages` 发布 `dist/`。

## 候选来源（多路查询）

1. 近 30 天新建、stars > 50 —— 爆发式新项目
2. 近 90 天新建、近 7 天有 push、stars > 100 —— 持续增长
3. `config.topics` 每个 topic：近 7 天有 push、stars > 100 —— 重点领域活跃项目

硬过滤：fork、archived、排除名单、近 60 天已入选。

## 评分模型（满分 100，透明可调）

| 维度 | 权重 | 公式 |
|---|---|---|
| 增长速度 velocity | 35 | `stars / 仓库年龄(天)`，log 缩放，2,000 stars/天封顶 |
| Star 总量 | 20 | log 缩放，500,000 封顶 |
| Fork 热度 | 10 | log 缩放，50,000 封顶 |
| 近期活跃 | 15 | 最近 push 天数线性衰减，0 天满分、30 天归零 |
| 开源协议 | 5 | 有 license 满分 |
| 描述完整 | 5 | 描述 ≥30 字符满分，有描述 3 分 |
| 主题标签 | 10 | topics ≥5 个满分 |

说明：contributors 数需要对每个仓库额外请求 API（限流成本高），默认跳过；如需加入，在 `scoreRepo` 中扩展即可。增长速度用「总 stars / 年龄」近似（Search API 不提供历史 star 曲线），对新仓库更敏感，这正是精选站想要的。

## 本地运行

```bash
node scripts/generate.mjs        # 无 token 也能跑（未认证限流 60 次/小时，Search 10 次/分钟）
GITHUB_TOKEN=ghp_xxx node scripts/generate.mjs   # 推荐，限流宽松
npm run serve                    # http://localhost:8080 预览 dist/
```

API 全部失败或无候选时，生成器使用**明确标注的 fallback 示例数据**（页面有徽标、`data.json` 中 `fallback: true`），且不写入 `history.json`，不会污染归档。同日重跑复用当天已选结果，不会一天内换人。

## 部署到 GitHub Pages

1. 把本目录推到一个 GitHub 仓库的 `main` 分支。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. **Settings → Actions → General → Workflow permissions** 选择 **Read and write permissions**（回提交 history 需要）。
4. 手动跑一次：**Actions → Repository Of The Day → Run workflow**；之后每日 01:00 UTC（北京时间 09:00）自动更新。

站点地址：`https://<用户名>.github.io/<仓库名>/`

## RSS

订阅地址：`https://<用户名>.github.io/<仓库名>/feed.xml`（RSS 2.0，包含全部历史条目，可导入 Feedly / Inoreader / NetNewsWire 等阅读器）。

## 自定义

编辑 `config.json`：

- `topics`：关注的 GitHub topic 列表
- `weights`：七个维度的权重（总和即满分）
- `queries`：新建天数 / 最低 stars / 活跃天数
- `historyExcludeDays`：入选后多少天内不重复（默认 60）
- `exclude.repos` / `exclude.owners`：排除名单
- `candidateCount`：候选榜单长度（默认 10）

改完 push 到 `main` 即自动重新生成部署。

## 已知限制

- star 增速为近似值（无历史曲线），老牌大项目靠总量分、不用担心被新项目完全淹没，但增速维度天然偏向新仓库。
- Search API 结果上限与排序由 GitHub 决定，候选池是「多路查询的并集」，不是全站扫描。
- 未认证运行容易触发限流；Actions 中已自动注入 `GITHUB_TOKEN`。
- 页面为单文件内嵌 CSS、无外部 CDN，owner 头像来自 GitHub 头像 CDN。
