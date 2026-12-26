# Repository Of The Day

每日精选值得关注的 GitHub 项目：浅色极简静态站 + RSS，全部由 GitHub Actions 每日生成并部署到 GitHub Pages，零服务器、零依赖（Node 20+ 内置 `fetch`/`fs`）。

**站点（点击直达）：**

- 首页：https://zenxene.github.io/repo-of-the-day/
- Blog 双语对照：https://zenxene.github.io/repo-of-the-day/blog/
- Skills：https://zenxene.github.io/repo-of-the-day/skills/
- Papers 文献推荐：https://zenxene.github.io/repo-of-the-day/papers/
- 我的收藏（浏览器本地）：https://zenxene.github.io/repo-of-the-day/collection.html
- 项目对比：https://zenxene.github.io/repo-of-the-day/compare.html
- 项目趋势：https://zenxene.github.io/repo-of-the-day/trends.html
- RSS：https://zenxene.github.io/repo-of-the-day/feed.xml · https://zenxene.github.io/repo-of-the-day/blog.xml · https://zenxene.github.io/repo-of-the-day/skills.xml · https://zenxene.github.io/repo-of-the-day/papers.xml

页面分两个榜 + 一个 blog 分组，口径不同、互不冒充：

1. **今日精选 REPOSITORY OF THE DAY（前三）**——真实日增量，回答「今天什么正在涨」。
2. **历史爆款榜**——终身评分，回答「历史上什么爆过、经得起时间验证」。
3. **Papers 文献推荐**——每日五篇，信号以文献自身为主（引用增速/被引用关系/主题命中），回答「今天什么论文值得读」。
4. **Blog 双语对照**——Claude（默认）/ ChatGPT / DeepSeek / DeepMind / Qwen 五家官方 Blog 的 Tab 切换 + 段落级中英对照，另有「更多」厂商待接入列表，回答「各家又发了什么精华」。

## 为什么分两个榜

v1 只有终身评分一个榜，结果把 `morluto/rea`（约 49.5 万 stars、终身平均增速约 2,060/天）选成了「今日精选」——但终身平均增速只说明它历史上爆过，不说明它今天在涨。Search API 不提供 star 历史曲线，靠它算不出真实日增量。v2 因此把两件事拆开：今日精选改用真实当日增量数据源，终身评分保留但降为历史爆款榜，并明确标注口径。

## 今日精选：真实日增量（前三）

数据源优先级：

1. **GitHub Trending 日榜** `https://github.com/trending?since=daily`：页面自带每个仓库的「N stars today」，是真实当日增量。生成器正则解析仓库名、今日新增、描述、语言、总 stars/forks；解析条数不足 3 视为页面结构变化，降级到下一源。
2. **自建快照差值**：每日把候选池前 50 + Trending 全部仓库的 stars/forks 快照合并存进 `data/history.json` 当日条目的 `snapshots` 字段（不新增文件，现有 workflow 只回提交 `history.json` 即可，零额外操作）。次日起用差值（按间隔天数归一）算日增量：Trending 正常时与之交叉验证（对照结果写入 `data.json` 的 `crossCheck`），Trending 失败时顶替为数据源，页面会标注来源。
3. 两者都失败 → 页面显示明确标注的 fallback，不写 history、不编造数据。

排序与门槛：以今日新增 stars 为主排序；质量门槛为有描述、非排除名单（Trending 本身已排除 fork）；license 仅作同增量时的优先项并展示，不硬卡（靠前候选会额外查一次 API 补 license，失败不阻塞）。近 `historyExcludeDays`（默认 60）天进过前三的仓库排除，防同一项目连日霸榜；若排除后不足三个，自动放宽防重复以保证有前三。`history.json` 每日记录 `todayTop` 前三与 `todaySource`；`repo` 字段保留为今日第 1 名以兼容旧逻辑。

## 历史爆款榜：终身评分（满分 100，透明可调）

候选来源（Search API 多路查询）：近 30 天新建高星、近 90 天新建且近期活跃、`config.topics` 近期活跃项目。硬过滤：fork、archived、排除名单。

| 维度 | 权重 | 公式 |
|---|---|---|
| 增长速度 velocity | 35 | `stars / 仓库年龄(天)` 即终身平均增速，log 缩放，2,000 stars/天封顶 |
| Star 总量 | 20 | log 缩放，500,000 封顶 |
| Fork 热度 | 10 | log 缩放，50,000 封顶 |
| 近期活跃 | 15 | 最近 push 天数线性衰减，0 天满分、30 天归零 |
| 开源协议 | 5 | 有 license 满分 |
| 描述完整 | 5 | 描述 ≥30 字符满分，有描述 3 分 |
| 主题标签 | 10 | topics ≥5 个满分 |

### 异常量级如何处理（决定与理由）

stars ≥ 250,000 的仓库打「异常量级 · 需人工核验」标记，但**不删除、不额外降权**。理由：

- 全球达到这个量级的仓库只有个位数，既有真实的（如内核、框架类项目），也有数据明显异常的（如 rea 的 49.5 万 stars / 11.9 万 forks）。生成器没有可靠依据自动区分真伪，硬删会误伤真项目，硬降权等于用拍脑袋的系数掩盖问题。
- 现有 log 封顶（增速 2,000/天、总量 500k、fork 50k）已经限制了异常量级刷分的上限——它最多拿满这三项，不会无限碾压；它在历史榜靠前本身就是「历史上爆过」这一口径的如实结果。
- 把判断权交回读者：页面和入选理由里明示异常标记，读者点进仓库自行核验，比算法悄悄替读者做决定更诚实。
- 若确认某仓库数据造假，用 `config.exclude.repos` 人工排除即可，这是已有的、明确的处置通道。

同理，终身平均增速天然偏向新仓库，这在历史榜口径下是特性而非 bug：它找的是「爆发过且仍活跃」的项目，页面文案已明示它不是今日热度。

## Skills 榜（独立 Tab）

顶部导航 **Skills** 页（`skills/index.html`，RSS `skills.xml`）单独追踪正在流行的 agent skills，每日前十，首页另有前三小节。口径与历史爆款榜一致、候选池独立：

- 候选查询：`topic:agent-skills` / `topic:claude-skills` + 关键词 `"agent skills"` / `"claude skills"`（名称/描述），近 `skills.activeDays`（默认 90）天活跃、有描述、stars ≥ `skills.minStars`（默认 10），且 topics 或名称/描述须与 skill 相关。
- 排序：与历史爆款榜相同的终身评分（满分 100，权重见 `config.weights`），不是日增量排序；异常量级（stars ≥ 25 万）同样打标记。
- 日增量：自建快照差值（`history.json` 条目 `skillsSnapshots`，候选池前 50），积累一天后在行内显示「今日 +N」，首日不编造。
- 去重：近 `historyExcludeDays`（默认 60）天进过 Skills 前十的不重复入选（与主榜一致），候选不足时自动放宽，保证榜单每日轮换、持续发现新 skills。
- 快照与榜单存 `history.json` 当日条目的 `skillsTop` / `skillsSource` / `skillsSnapshots` 新字段，不破坏现有结构，workflow 无需改动；Skills 查询失败不拖垮主榜与 Blog，页面明示数据暂不可用。

## Papers 文献推荐（独立 Tab）

顶部导航 **Papers** 页（`papers/index.html`，RSS `papers.xml`）每日推荐五篇文献，首页另有前三小节。文献不在 GitHub 建仓，信号以文献自身为主，作者实现代码只作加分：

- **候选池**：arXiv `cs.AI / cs.CL / cs.LG / cs.SE` 近 `papers.lookbackDays`（默认 14）天新论文为主池；Semantic Scholar 主题检索的引用候选为可选池（未认证接口共享限流、常 429，失败时页面明示降级，不编造）；`papers.manualInclude` 可人工纳入指定 arXiv 论文（`arxivId` + `expiresOn` 截止日 + 公共价值 `reason`，不受时效窗与主题命中限制，信号行明示「人工纳入」，近期已入选过的不再置顶、只进一期）。
- **入选信号**（按强度）：引用增速（Semantic Scholar `citationCount` 的自建每日快照差值，存 `history.json` 条目 `papersSnapshots`，积累一天后显示，首日明示无快照；Semantic Scholar 对新论文收录有滞后，未收录时页面明示引用信号积累中）；被引用关系（`influentialCitationCount` 有影响力引用 + 被当日精选/Skills 榜描述以 arXiv 编号直接引用）；主题命中公共关注面（agent 运行时 / 工具治理 / 记忆 / 沙箱 / 评测 / 多智能体，标题+摘要关键词）；加分项为作者公开实现代码（摘要/注释中的 GitHub 链接，标注为作者实现并计固定加分，仓 stars 仅展示作证据强度参考、不计分；Semantic Scholar 候选设 180 天年龄上限（`papers.s2MaxAgeDays`），防老高引经典以引用总量碾压当日新论文）。
- **评分**：主题 ≤30 + 引用总量 ≤25（log 缩放）+ 引用增速 ≤25（log 缩放）+ 有影响力引用 ≤10 + 时效 ≤10 + 作者实现代码 5，构成写入 `data.json` 的 `scoreBreakdown` 可核。
- **排除与异常**：纯综述（标题含 survey/review/overview 等）、标题党、重复（arXiv 编号/标题去重；近 `historyExcludeDays` 天入选过不重复，候选不足时放宽）排除；引用周增速 >300 或发表一年内引用 >5 万打「异常量级 · 需人工核验」，不删除。
- **展示三件套**：论文链接（arXiv/DOI）、命中信号及数值、一句话推荐原因（公共价值陈述：主题 + 摘要首句抽取，不绑私人项目）。数据源全失败时页面明示暂不可用，不编造推荐；快照与榜单存 `history.json` 当日条目 `papersTop` / `papersSource` / `papersSnapshots` / `papersNote`，workflow 无需改动。

## Blog 双语对照（多厂商）

顶部是厂商 Tab：**Claude（默认）→ ChatGPT → DeepSeek → DeepMind → Qwen → 更多**。首页卡片区可点 Tab 切换各厂商最新 3 篇；点进 Blog 后顶部厂商 Tab 切换，下方全宽是该厂商文章列表，每厂商一个静态页 `blog/<vendor>/index.html` 可直达，文章单栏双语页 `blog/<vendor>/<slug>.html`（与首页同一设计语言：浅色、同一 token/字体/导航，顶栏带全站搜索；吸收双语模板的中文/双语/EN 三档切换且偏好全站记忆。正文流式排版、无段落方框：双语模式中文段落后跟英文小一号弱色段落；原文的表格（含 Anthropic 的 ARIA div 表格）、列表、引用、代码、图片按原结构还原渲染）。旧 Claude 文章 URL `blog/<slug>.html` 保留重定向页兼容。

选这五家的理由：Claude 的 engineering/research 密度最高（默认）；ChatGPT 与 DeepMind 有官方 RSS、正文可抓；DeepSeek 官方动态有英文版原文；Qwen 官方 RSS 有中英双版。Meta AI / Kimi / xAI / Mistral / Cohere 放在「更多」页，只列官方入口与待接入状态，不假装有内容。

各厂商数据源（2026-12-10 实测，均为官方源）：

| 厂商 | 列表源 | 正文 | 对照形态 |
|---|---|---|---|
| Claude | anthropic.com 无官方 RSS，解析 Next.js RSC payload（engineering/research，`config.blog.sources` 可开关 news） | 文章页 `<article>` 段落提取 | 全文段落对照 |
| ChatGPT | OpenAI 官方 RSS `openai.com/news/rss.xml` | 文章页正文提取 | 全文段落对照 |
| DeepSeek | `deepseek.com/news/` 列表链接 | 英文版文章页 `/en/news/<slug>/` | 全文段落对照 |
| DeepMind | 官方 RSS `deepmind.google/blog/rss.xml` | 文章页正文提取 | 全文段落对照 |
| Qwen | 官方 RSS `qwen.ai/research/rss` + 中文版 `?language=zh-CN` | 文章页 JS 渲染、正文抓不到 | **摘要对照**（官方中英标题+摘要，明确标注，不编造正文） |

- **缓存**：原文+元数据+译文存 `data/blog/<vendor>/<slug>.json`，段落对齐、只翻一次；原文微调时按段落文本哈希复用已有译文。旧文章保留沉淀。旧版 Claude 缓存 `data/blog/<slug>.json` 仍可读作迁移兜底。
- **翻译**：OpenAI 兼容接口，按可翻译单元（段落/标题/列表项/表格单元格/图注；代码与图片不译）批量翻译，译文按单元文本哈希缓存复用，带 `config.blog.glossary` 术语表。环境变量：`LLM_API_KEY`（必填才翻译）、`LLM_BASE_URL`（默认 `https://api.openai.com/v1`）、`LLM_MODEL`（默认 `config.blog.model`）。**无 key 不崩溃**：生成原文页并标注「待翻译」。Qwen 摘要译文来自官方中文 RSS，不走机器翻译。
- **RSS**：`blog.xml` 汇总全部厂商（标题带厂商前缀），另每厂商一条 `blog/<vendor>/feed.xml` 可单独订阅；与今日精选 `feed.xml` 分开。
- **版权**：译文为非官方学习用途翻译，每篇显著标注原文链接与声明，原文版权归各厂商所有。

本地单独跑：`node scripts/blog.mjs`（或 `npm run blog`）；`node scripts/generate.mjs` 会集成调用，blog 失败不拖垮主站。

### 启用每小时监控（workflow v3，无 LLM_API_KEY 可先启用）

workflow 文件无法由云端推送（GitHub App 无 workflows 写权限），粘贴文本已备好：
`docs/workflow-daily-v3.yml` 全文粘贴替换 `.github/workflows/daily.yml`
（GitHub 网页编辑或本地 git 提交），提交到 main 即生效，push 本身触发一次运行验证。
现行远端 daily.yml 只有每日 `37 1 * * *` 一条 cron、回提交只含 `data/history.json`，
v3 与之差异：

1. cron 增加小时级 `17 1-23 * * *`（UTC 每小时 :17 查各厂商 Blog 新文章；
   今日精选同日复用，不会一天内换人）。不含 00 时，避免在每日选精选之前
   抢先生成新一天榜单；每日 `37 1 * * *` 保留为精选兜底。GitHub schedule
   可能延迟（小时级延迟可接受，整轮不触发才是故障）。
2. 生成步注入 `LLM_API_KEY`（Secrets）与 `LLM_BASE_URL` / `LLM_MODEL`
   （Variables，可留空用默认）。**未配置时为空字符串，生成器自动降级、不崩溃。**
3. 回提交从只 `data/history.json` 扩为 `data/history.json data/blog`
   （新文章原文/译文缓存沉淀回仓库，小时级运行才不会重复抓取丢失）。

**无 `LLM_API_KEY` 的翻译/摘要降级方案**（可先启用小时级、后补 key）：

| 环节 | 无 key 时 | 补配 key 后 |
|---|---|---|
| Blog 抓取与发布 | 照常每小时上站 | 不变 |
| 新文章正文 | 原文发布，标「待翻译」，文章页默认 EN | 下一轮自动补翻为段落级双语对照 |
| 首页卡片标题/摘要 | 回退英文原文，栏目注明显式说明降级中 | 显示中文标题/摘要，英文标题小字保留 |
| 已缓存译文 | 照常双语显示（`data/blog` 缓存） | 不变，只翻一次 |
| Qwen 摘要对照 | 官方中文 RSS，照常双语 | 不变，不走机器翻译 |
| 摘要生成 | 官方摘要或正文首段抽取，不依赖 LLM，不编造中文摘要 | 摘要译文随标题一并翻译 |

补配方式：仓库 **Settings → Secrets and variables → Actions** → New repository
secret 建 `LLM_API_KEY`；可选在 Variables 建 `LLM_BASE_URL` / `LLM_MODEL`。
补配后无需再改 workflow，pending 文章在下一轮小时级运行自动补翻。

## 宝藏帖 · linux.do

每日从 linux.do `latest.rss` 与 `top.rss` 两条 RSS 筛选宝藏帖：AI 工具与模型、开源项目、开发效率、免费资源与福利、避坑与安全五类命中才入选，每条标注入选理由，每源配额封顶、总数上限 10、宁缺毋滥，灌水闲聊剔除，两源重叠按链接去重。栏目在首页，条目并入本站 `feed.xml` 一条订阅（标注来源 linux.do 与入选理由），不另开 feed。云端机房 IP 可能被 Cloudflare 挡（403）：源不可达时页面栏目与 RSS 具名显示「源不可达（HTTP 403）已跳过」，不静默消失、不编造帖子；源恢复可达后自动出帖。配置：`config.json` 的 `linuxdo`（enabled/topCount/perSourceQuota）。

## 源目录精选

每日从源目录（liushu-plugin 注册表 `plugins/rss/data/feeds.json`，生成时拉取、不复制）取 top200 文章源聚合：视频/播客不进主 feed；每源限量（AI/工程分类 2 条、其余 1 条）、链接归一去重、总量上限 30 条、只收近 4 天条目，逐篇并入本站 `feed.xml` 一条订阅，条目标注来源名、分类与命中关键词，只带标题、摘要与回链，不搬全文。关键词两类筛选由 `config.json` 的 `catalog.boostKeywords` / `catalog.blockKeywords` 驱动，改词表不改代码：boost 命中增权排序优先，block 命中直接剔除不显示，词表逐步优化。失败源具名进生成日志与首页栏目状态，不静默、不编造、不重试。配置：`config.json` 的 `catalog`（pack/kind/totalLimit/perSourceQuota/weightedCategories/maxAgeDays/boostKeywords/blockKeywords）。

## 架构

```
config.json            topics / 权重 / 排除名单（可调）
scripts/generate.mjs   Trending 日榜 + 快照差值 → 今日精选前三；
                       多路 Search API → 终身评分 → 历史爆款榜；集成调用 blog
scripts/blog.mjs       多厂商 Blog 抓取/翻译/双语页生成（可独立运行）
scripts/papers.mjs     Papers 文献推荐：arXiv 主池 + Semantic Scholar 引用信号
data/blog/<vendor>/<slug>.json  各厂商原文+译文缓存（Actions 回提交）
docs/workflow-daily-v3.yml  新版 workflow 全文（手动粘贴替换）
data/history.json      每日条目：todayTop 前三、historicalBoard、
                       snapshots 快照（Actions 每日回提交）
dist/                  生成产物：index.html / archive.html / feed.xml / skills/index.html /
                       skills.xml / papers/index.html / papers.xml / blog.xml /
                       blog/index.html（默认 Claude）/ blog/<vendor>/index.html /
                       blog/<vendor>/<slug>.html / blog/<vendor>/feed.xml /
                       blog/more/index.html / data.json / 404.html
.github/workflows/daily.yml   现行：cron 每日 01:37 UTC + 手动触发 + push main；
                               v3 粘贴启用后增加小时级 17 1-23（见上）
```

流程：Actions 运行生成器 → 回提交 `history.json`（v3 另含 `data/blog`，`[skip ci]` 防循环触发）→ `upload-pages-artifact` + `deploy-pages` 发布 `dist/`。快照已合并进 `history.json`。

## P2：个人研究工作流

- **我的收藏**：在项目/论文条目上标记「收藏」「稍后读」「已读」，记录只存当前浏览器 localStorage，不上传、不跨设备同步；清除站点数据会清除这些状态。
- **项目对比**：最多选择 4 个仓库，比较当前 stars/forks、采样区间净增量与累计 stars 曲线。
- **项目趋势**：按仓库查看每日 stars/forks 快照、区间净增和日均增量。趋势数据来自 `history.json`，当前覆盖 14 个 UTC 日期；每个项目的采样点数量不同，缺失日期不插值。

## 本地运行

```bash
node scripts/generate.mjs        # 无 token 也能跑（未认证限流 60 次/小时，Search 10 次/分钟）
GITHUB_TOKEN=ghp_xxx node scripts/generate.mjs   # 推荐，限流宽松
npm run serve                    # http://localhost:8080 预览 dist/
```

同日重跑复用当天已选前三，不会一天内换人；旧格式（v1）当日条目会被自动升级为 v2 结构，原 winner+candidates 转为历史爆款榜。

## 部署到 GitHub Pages

1. 把本目录推到一个 GitHub 仓库的 `main` 分支。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. **Settings → Actions → General → Workflow permissions** 选择 **Read and write permissions**（回提交 history 需要）。
4. 手动跑一次：**Actions → Repository Of The Day → Run workflow**；之后每日 01:00 UTC（北京时间 09:00）自动更新。

站点地址：`https://<用户名>.github.io/<仓库名>/`

## RSS

订阅地址：`https://<用户名>.github.io/<仓库名>/feed.xml`（RSS 2.0）。每日一条：标题含今日第 1 名及日增量，正文列前三及各自日增量，历史爆款榜首仅作附注一行。v1 旧条目保持原格式兼容。

## 自定义

编辑 `config.json`：

- `topics`：关注的 GitHub topic 列表（历史榜候选）
- `weights`：终身评分七个维度的权重（总和即满分）
- `queries`：新建天数 / 最低 stars / 活跃天数
- `historyExcludeDays`：进过今日前三后多少天内不重复（默认 60）
- `exclude.repos` / `exclude.owners`：排除名单（两榜都生效）
- `candidateCount`：历史爆款榜除榜首外的长度（默认 10）
- `skills.enabled` / `skills.topCount` / `skills.activeDays` / `skills.minStars`：Skills 榜开关与口径（默认开 / 前十 / 近 90 天活跃 / stars ≥ 10）
- `blog.vendors.<id>.enabled` / `blog.perVendor`：厂商开关与每厂商篇数（默认 5；Claude 另有 `blog.sources` / `blog.perSource` 控制 engineering/research/news 每源篇数）
- `blog.glossary`：翻译术语表；`blog.model`：默认翻译模型；`blog.translateBatch`：每批段落数

改完 push 到 `main` 即自动重新生成部署。

## 已知限制

- Trending 是 HTML 页面而非官方 API，GitHub 改版可能导致解析失败；已做条数校验 + 快照差值降级，但快照差值需要至少积累一天，且只覆盖候选池内的仓库。
- Trending 日榜条数有限（实测 12 条），今日前三只能从中选；它反映的是全站热度，不按个人 topics 过滤。
- 快照差值的「日增量」按两次运行间隔天数归一，运行时间漂移会带来小误差；与 Trending 数字口径（自然日）不完全一致，交叉验证只看量级是否吻合。
- 未认证运行容易触发限流；Actions 中已自动注入 `GITHUB_TOKEN`。
- 页面为单文件内嵌 CSS、无外部 CDN，owner 头像来自 GitHub 头像 CDN。
- Claude/DeepSeek 无官方 RSS，抓取依赖页面结构（Anthropic Next.js RSC payload / DeepSeek 列表链接）；ChatGPT/DeepMind/Qwen 用官方 RSS 做列表、正文仍靠文章页提取。任一厂商改版可能导致该厂商降级或跳过，已做校验与缓存沿用，且单厂商失败不拖垮其余厂商与主站。
- Qwen 文章页为 JS 渲染，正文暂抓不到，只做官方中英摘要对照；DeepSeek 更新频率低（以模型发布为主），列表可能长期不变。
- blog 译文为机器翻译（种子篇除外标注），术语表只能约束常见词，长文细微语气可能丢失；以原文为准。
