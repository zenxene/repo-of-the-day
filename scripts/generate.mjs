// Repository Of The Day — 零依赖生成器 v2（Node 20+，仅内置 fetch/fs）
//
// 两套口径，互不冒充：
// A) 今日精选 REPOSITORY OF THE DAY（前三）——真实日增量。
//    数据源优先级：
//    1. GitHub Trending 日榜 https://github.com/trending?since=daily
//       页面自带「N stars today」，是真实当日增量；正则解析，失败降级。
//    2. 自建快照差值：每日把候选池 + Trending 仓库的 stars/forks 快照
//       合并存进 data/history.json 的 entry.snapshots（不新增文件，
//       现有 workflow 只回提交 history.json 即可，零用户操作）；
//       次日起用差值算日增量，与 Trending 交叉验证 / 在其失败时顶替。
//    3. 两者都失败 → fallback 明确标注，不写 history、不编造数据。
//    排序：今日新增 stars 为主；质量门槛=有描述、非排除名单；
//    license 仅作同增量时的优先项，不硬卡。近 historyExcludeDays 天
//    进过前三的仓库排除（防同一项目连日霸榜；候选不足 3 个时自动放宽）。
// B) 历史爆款榜——终身评分（满分 = config.weights 之和，默认 100）：
//    velocity 35  stars/仓库年龄(天) 即终身平均增速，log 缩放 2,000/天封顶
//    stars 20 / forks 10  log 缩放，500k / 50k 封顶
//    recency 15 / license 5 / description 5 / topics 10
//    它代表「历史上爆过、经得起时间验证」，不是今日热度，页面文案明示。
//    异常量级（stars ≥ 250k，全球仅个位数仓库）不删除、不降权到消失，
//    但打「异常量级·需人工核验」标记：log 封顶已限制其刷分上限，
//    是否可信交给读者判断（理由见 README）。

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBlog, blogHomeSection } from './blog.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86_400_000;
const now = new Date();
const today = now.toISOString().slice(0, 10); // UTC 日期
const TOP_N = 3;
const ANOMALY_STARS = 250_000;

const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
let history = [];
try { history = JSON.parse(await readFile(join(ROOT, 'data/history.json'), 'utf8')); } catch { history = []; }
if (!Array.isArray(history)) history = [];

const W = config.weights;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const logScale = (v, cap) => clamp01(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + cap));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = (s) => String(s ?? '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
const stripTags = (s) => unesc(String(s ?? '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const fmt = (n) => (n == null ? '—' : Intl.NumberFormat('en', { notation: n >= 10000 ? 'compact' : 'standard' }).format(n));
const fmtFull = (n) => (n == null ? '—' : Intl.NumberFormat('en').format(n));
const isoDaysAgo = (d) => new Date(now - d * DAY).toISOString().slice(0, 10);
const parseNum = (s) => { const n = parseInt(String(s ?? '').replace(/[^\d]/g, ''), 10); return Number.isFinite(n) ? n : null; };

const LANG_COLORS = { JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Go: '#00ADD8', Rust: '#dea584', Java: '#b07219', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600', Ruby: '#701516', PHP: '#4F5D95', Swift: '#F05138', Kotlin: '#A97BFF', Shell: '#89e051', HTML: '#e34c26', CSS: '#663399', Vue: '#41b883', Dart: '#00B4AB', Lua: '#000080', Zig: '#ec915c', Elixir: '#6e4a7e', Haskell: '#5e5086', Scala: '#c22d40', Jupyter: '#DA5B0B' };

const excludeRepos = new Set((config.exclude.repos ?? []).map((s) => s.toLowerCase()));
const excludeOwners = new Set((config.exclude.owners ?? []).map((s) => s.toLowerCase()));
const isExcluded = (fullName) => excludeRepos.has(fullName.toLowerCase())
  || excludeOwners.has(fullName.split('/')[0].toLowerCase());

// ---------- GitHub API ----------
function apiHeaders() {
  const h = { Accept: 'application/vnd.github+json', 'User-Agent': 'repository-of-the-day', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}
async function search(q) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${config.queries.perQuery}`;
  const res = await fetch(url, { headers: apiHeaders() });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for query: ${q}`);
  return (await res.json()).items ?? [];
}
async function fetchLicense(fullName) {
  try {
    const res = await fetch(`https://api.github.com/repos/${fullName}`, { headers: apiHeaders() });
    if (!res.ok) return null;
    const d = await res.json();
    const id = d.license?.spdx_id;
    return id && id !== 'NOASSERTION' ? id : null;
  } catch { return null; }
}

function buildQueries() {
  const { newRepoDays, newRepoMinStars, activeDays, topicMinStars } = config.queries;
  const qs = [
    `created:>${isoDaysAgo(newRepoDays)} stars:>${newRepoMinStars} fork:false archived:false`,
    `created:>${isoDaysAgo(90)} pushed:>${isoDaysAgo(activeDays)} stars:>${newRepoMinStars * 2} fork:false archived:false`,
  ];
  for (const t of config.topics) {
    qs.push(`topic:${t} pushed:>${isoDaysAgo(activeDays)} stars:>${topicMinStars} fork:false archived:false`);
  }
  return qs;
}

// ---------- 历史爆款榜：终身评分 ----------
function scoreRepo(r) {
  const ageDays = Math.max(1, (now - new Date(r.created_at)) / DAY);
  const velocity = (r.stargazers_count ?? 0) / ageDays;
  const pushAgeDays = Math.max(0, (now - new Date(r.pushed_at)) / DAY);
  const breakdown = {
    velocity: +(W.velocity * logScale(velocity, 2000)).toFixed(1),
    stars: +(W.stars * logScale(r.stargazers_count ?? 0, 500000)).toFixed(1),
    forks: +(W.forks * logScale(r.forks_count ?? 0, 50000)).toFixed(1),
    recency: +(W.recency * clamp01(1 - pushAgeDays / 30)).toFixed(1),
    license: r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? W.license : 0,
    description: !r.description ? 0 : r.description.length >= 30 ? W.description : Math.round(W.description * 0.6),
    topics: +(W.topics * clamp01((r.topics?.length ?? 0) / 5)).toFixed(1),
  };
  const total = +Object.values(breakdown).reduce((a, b) => a + b, 0).toFixed(1);
  return { total, breakdown, velocity: +velocity.toFixed(2), ageDays: Math.round(ageDays), pushAgeDays: Math.round(pushAgeDays) };
}

function reasonsFor(r, s) {
  const out = [];
  if ((r.stargazers_count ?? 0) >= ANOMALY_STARS) out.push('异常量级：stars 超过 25 万（全球仅个位数仓库），数据请人工核验');
  if (s.velocity >= 10) out.push(`终身平均增速约 ${s.velocity}/天，历史上爆发过`);
  else if (s.velocity >= 2) out.push(`终身平均增速约 ${s.velocity}/天，持续受关注`);
  if ((r.stargazers_count ?? 0) >= 10000) out.push(`已积累 ${fmt(r.stargazers_count)} stars，社区验证充分`);
  if (s.pushAgeDays <= 2) out.push('最近两天仍有提交，项目活跃');
  else if (s.pushAgeDays <= 7) out.push('本周内有更新，维护积极');
  if (r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION') out.push(`采用 ${r.license.spdx_id} 开源协议，可放心使用`);
  if ((r.topics?.length ?? 0) >= 3) out.push(`覆盖 ${r.topics.slice(0, 3).join(' / ')} 等方向`);
  if ((r.forks_count ?? 0) >= 500) out.push(`${fmt(r.forks_count)} 个 fork，二次开发活跃`);
  return out.length ? out : ['综合评分在候选中最高'];
}

function snapshot(r, s) {
  return {
    fullName: r.full_name, name: r.name, owner: r.owner.login,
    avatarUrl: r.owner.avatar_url, htmlUrl: r.html_url,
    description: r.description ?? '', language: r.language ?? null,
    stars: r.stargazers_count ?? null, forks: r.forks_count ?? null,
    openIssues: r.open_issues_count ?? null,
    license: r.license?.spdx_id ?? null, topics: r.topics ?? [],
    createdAt: r.created_at, pushedAt: r.pushed_at,
    score: s.total, breakdown: s.breakdown, velocity: s.velocity,
    anomaly: (r.stargazers_count ?? 0) >= ANOMALY_STARS,
    reasons: reasonsFor(r, s),
  };
}

// ---------- 今日精选：Trending 日榜解析 ----------
async function fetchTrending() {
  const res = await fetch('https://github.com/trending?since=daily', {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; repository-of-the-day)', Accept: 'text/html' },
  });
  if (!res.ok) throw new Error(`Trending HTTP ${res.status}`);
  const html = await res.text();
  const articles = html.match(/<article class="Box-row"[\s\S]*?<\/article>/g) ?? [];
  const out = [];
  for (const a of articles) {
    const nameM = a.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"/]+\/[^"/]+)"/);
    const todayM = a.match(/([\d,]+)\s+stars today/);
    if (!nameM || !todayM) continue;
    const fullName = unesc(nameM[1]);
    const descM = a.match(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/);
    const langM = a.match(/itemprop="programmingLanguage">([^<]+)</);
    const starsM = a.match(/href="\/[^"]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/);
    const forksM = a.match(/href="\/[^"]+\/forks"[^>]*>([\s\S]*?)<\/a>/);
    out.push({
      fullName, owner: fullName.split('/')[0], name: fullName.split('/')[1],
      htmlUrl: `https://github.com/${fullName}`,
      avatarUrl: `https://github.com/${fullName.split('/')[0]}.png?size=80`,
      description: descM ? stripTags(descM[1]) : '',
      language: langM ? unesc(langM[1].trim()) : null,
      stars: starsM ? parseNum(stripTags(starsM[1])) : null,
      forks: forksM ? parseNum(stripTags(forksM[1])) : null,
      todayStars: parseNum(todayM[1]),
      license: null, source: 'trending',
    });
  }
  if (out.length < TOP_N) throw new Error(`Trending 解析仅得到 ${out.length} 条，疑似页面结构变化`);
  return out;
}

// ---------- 今日精选：快照差值（交叉验证 / 降级顶替） ----------
// 历史快照合并在 history entry.snapshots：{ "owner/repo": {stars, forks} }
function previousSnapshot() {
  const prev = [...history].filter((h) => h.date < today && h.snapshots)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return prev ? { date: prev.date, map: prev.snapshots } : null;
}
function snapshotDeltas(currentMap) {
  const prev = previousSnapshot();
  if (!prev) return [];
  const days = Math.max(1, Math.round((new Date(today) - new Date(prev.date)) / DAY));
  const out = [];
  for (const [fullName, cur] of Object.entries(currentMap)) {
    const old = prev.map[fullName];
    if (!old || cur.stars == null || old.stars == null) continue;
    const delta = Math.round((cur.stars - old.stars) / days);
    if (delta > 0) out.push({ fullName, todayStars: delta, stars: cur.stars, forks: cur.forks, source: 'snapshot' });
  }
  return out.sort((a, b) => b.todayStars - a.todayStars);
}

// ---------- 主流程 ----------
let fallback = false;
let todayTop = [];        // 今日精选前三
let todaySource = null;   // 'trending' | 'snapshot' | 'fallback'
let historicalBoard = []; // 历史爆款榜（终身评分）
let crossCheck = null;    // 快照差值与 Trending 的对照说明

const existingToday = history.find((h) => h.date === today);

if (existingToday?.todayTop?.length) {
  // 同日重跑复用，避免一天内换人
  todayTop = existingToday.todayTop;
  todaySource = existingToday.todaySource ?? 'trending';
  historicalBoard = existingToday.historicalBoard ?? [existingToday.repo, ...(existingToday.candidates ?? [])].filter(Boolean);
  console.log(`复用今日已选前三：${todayTop.map((r) => r.fullName).join(', ')}`);
} else {
  // 1) 历史爆款榜候选池（Search API 多路查询）
  const byName = new Map();
  const errors = [];
  for (const q of buildQueries()) {
    try {
      for (const r of await search(q)) if (!byName.has(r.full_name)) byName.set(r.full_name, r);
    } catch (e) { errors.push(e.message); console.warn('查询失败：', e.message); }
  }
  console.log(`历史榜候选池：${byName.size} 个仓库（${errors.length} 路查询失败）`);

  const rankedAll = [...byName.values()]
    .filter((r) => !r.fork && !r.archived && !isExcluded(r.full_name))
    .map((r) => snapshot(r, scoreRepo(r)))
    .sort((a, b) => b.score - a.score);

  if (rankedAll.length) {
    historicalBoard = rankedAll.slice(0, 1 + config.candidateCount);
  } else if (existingToday) {
    // 旧格式当日条目（v1）：其 winner+candidates 即历史榜
    historicalBoard = [existingToday.repo, ...(existingToday.candidates ?? [])].filter(Boolean);
    console.warn('Search API 无结果，历史榜沿用当日已有条目');
  }

  // 2) 今日精选：Trending 优先
  let trending = [];
  try {
    trending = await fetchTrending();
    console.log(`Trending 日榜解析：${trending.length} 条`);
  } catch (e) { console.warn('Trending 获取失败：', e.message); }

  // 今日快照（候选池前 50 + Trending 全部），合并进 history 条目
  const snapshots = {};
  for (const r of rankedAll.slice(0, 50)) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };
  for (const r of trending) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };

  // 快照差值：交叉验证 Trending，或在其失败时顶替
  const deltas = snapshotDeltas(snapshots);
  if (trending.length && deltas.length) {
    const dMap = new Map(deltas.map((d) => [d.fullName.toLowerCase(), d.todayStars]));
    const compared = trending.filter((r) => dMap.has(r.fullName.toLowerCase()));
    crossCheck = compared.length
      ? `快照差值对照 ${compared.length} 个仓库：` + compared.slice(0, 3)
        .map((r) => `${r.fullName} Trending +${fmtFull(r.todayStars)} / 快照 +${fmtFull(dMap.get(r.fullName.toLowerCase()))}`).join('；')
      : null;
  }

  // 近 N 天进过前三的排除（防连日霸榜）；不足 3 个时放宽
  const recentTop = new Set(
    history.filter((h) => h.date < today && (now - new Date(h.date)) / DAY < config.historyExcludeDays)
      .flatMap((h) => (h.todayTop ?? []).map((r) => r.fullName.toLowerCase())),
  );
  const pickTop = (list) => {
    const eligible = list.filter((r) => r.description && !isExcluded(r.fullName));
    let picked = eligible.filter((r) => !recentTop.has(r.fullName.toLowerCase()));
    if (picked.length < TOP_N) picked = eligible; // 放宽防重复，保证有前三
    return picked
      .sort((a, b) => (b.todayStars - a.todayStars)
        || ((b.license ? 1 : 0) - (a.license ? 1 : 0))
        || ((b.stars ?? 0) - (a.stars ?? 0)))
      .slice(0, TOP_N);
  };

  if (trending.length) {
    // 给靠前候选补 license（优先项 + 页面展示），失败不阻塞
    const sorted = [...trending].sort((a, b) => b.todayStars - a.todayStars);
    await Promise.all(sorted.slice(0, 8).map(async (r) => { r.license = await fetchLicense(r.fullName); }));
    todayTop = pickTop(trending);
    todaySource = 'trending';
  }
  if (todayTop.length < TOP_N && deltas.length) {
    // Trending 失败/不足：快照差值顶替，元数据从候选池补
    const meta = new Map(rankedAll.map((r) => [r.fullName.toLowerCase(), r]));
    const enriched = deltas.map((d) => {
      const m = meta.get(d.fullName.toLowerCase());
      return {
        ...d, owner: d.fullName.split('/')[0], name: d.fullName.split('/')[1],
        htmlUrl: `https://github.com/${d.fullName}`,
        avatarUrl: m?.avatarUrl ?? `https://github.com/${d.fullName.split('/')[0]}.png?size=80`,
        description: m?.description ?? '', language: m?.language ?? null,
        license: m?.license ?? null,
      };
    });
    const picked = pickTop(enriched);
    if (picked.length > todayTop.length) { todayTop = picked; todaySource = 'snapshot'; }
  }

  if (todayTop.length === 0) {
    fallback = true;
    todaySource = 'fallback';
    console.warn('今日精选数据源全部失败，使用 fallback 标注（不写 history）');
  } else {
    const entry = {
      date: today,
      todayTop, todaySource,
      // repo 保留为今日第 1 名，兼容旧归档/阅读器逻辑
      repo: { ...todayTop[0], score: todayTop[0].todayStars },
      historicalBoard,
      candidates: historicalBoard.slice(1),
      snapshots,
    };
    if (existingToday) Object.assign(existingToday, entry);
    else history.push(entry);
    history.sort((a, b) => a.date.localeCompare(b.date));
    await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`今日精选前三（${todaySource}）：` + todayTop.map((r) => `${r.fullName} +${fmtFull(r.todayStars)}`).join(' / '));
    if (crossCheck) console.log(crossCheck);
  }
}

// ---------- HTML ----------
const CSS = `
:root{--bg:#0b0e14;--panel:#12161f;--panel2:#171c28;--line:#232a3a;--text:#e6eaf2;--muted:#94a0b4;--accent:#f5c542;--accent2:#58a6ff;--green:#3fb950;--radius:18px;--desc:#c9d2e0;--glow:#1c2a4a;--chip-bg:#1d2740;--chip-fg:#9db8e8;--warn-bg:#4a3410;--warn-fg:#f0883e}
html[data-theme="light"]{--bg:#f4f6fa;--panel:#ffffff;--panel2:#eef2f8;--line:#d8dee9;--text:#17202e;--muted:#5b6a7f;--accent:#b8860b;--accent2:#0969da;--green:#1a7f37;--desc:#33415c;--glow:#dbe7fb;--chip-bg:#e3ecfb;--chip-fg:#2456a6;--warn-bg:#fdf0d5;--warn-fg:#b25e09}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 500px at 80% -10%,var(--glow) 0,transparent 60%),var(--bg);color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:960px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px;letter-spacing:.2px}.brand span{color:var(--accent)}
nav a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:1px solid var(--line);border-radius:999px;padding:6px 14px;color:var(--accent)!important}
.theme-ctl{display:inline-flex;gap:4px;background:var(--panel);padding:3px;border-radius:999px;border:1px solid var(--line);margin-left:18px;vertical-align:middle}
.theme-ctl button{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;padding:4px 13px;border-radius:999px;cursor:pointer}
.theme-ctl button[aria-pressed="true"]{background:var(--accent);color:#141414;font-weight:700}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:2px}
.hero{background:linear-gradient(160deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:var(--radius);padding:34px}
.hero h1{margin:10px 0 6px;font-size:clamp(26px,4.5vw,40px);line-height:1.2;word-break:break-word}
.hero h1 a{color:var(--text)}
.owner{display:flex;align-items:center;gap:10px;color:var(--muted)}
.owner img{width:34px;height:34px;border-radius:50%}
.desc{font-size:18px;color:var(--desc);margin:14px 0 20px}
.stats{display:flex;gap:22px;flex-wrap:wrap;color:var(--muted);font-size:15px}
.stats b{color:var(--text);font-size:18px}
.today-stars{color:var(--green);font-weight:800}
.dot{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:6px;vertical-align:-1px}
.chips{margin:18px 0 4px}.chip{display:inline-block;background:var(--chip-bg);color:var(--chip-fg);border-radius:999px;padding:3px 12px;margin:0 6px 8px 0;font-size:13px}
.top-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}@media(max-width:720px){.top-grid{grid-template-columns:1fr}.hero{padding:24px}}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:22px}
.card h3{margin:8px 0 6px;font-size:20px;word-break:break-word}.card h3 a{color:var(--text)}
.card .desc{font-size:15px;margin:8px 0 14px}
.medal{font-size:13px;font-weight:800;letter-spacing:1px;color:var(--accent)}
h2{font-size:17px;margin:0 0 14px}
section{margin-top:44px}
.section-note{color:var(--muted);font-size:14px;margin:-6px 0 16px}
.row{display:flex;gap:16px;align-items:baseline;padding:15px 18px;background:var(--panel);border:1px solid var(--line);border-radius:14px;margin-bottom:10px;flex-wrap:wrap}
.rank{color:var(--accent);font-weight:800;min-width:30px}
.row .name{font-weight:700}.row .meta{color:var(--muted);font-size:14px;margin-left:auto;white-space:nowrap}
.row .d{flex-basis:100%;color:var(--muted);font-size:14px}
footer{margin-top:56px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
.badge{display:inline-block;background:var(--warn-bg);color:var(--accent);border-radius:6px;padding:2px 10px;font-size:13px;margin-bottom:10px}
.warn{display:inline-block;background:var(--warn-bg);color:var(--warn-fg);border-radius:6px;padding:1px 8px;font-size:12px;margin-left:8px;vertical-align:2px}
`;

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="${esc(config.site.language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.site.title)}</title>
<meta name="description" content="${esc(config.site.subtitle)}">
<link rel="alternate" type="application/rss+xml" title="${esc(config.site.title)} RSS" href="feed.xml">
<style>${CSS}</style></head><body><div class="wrap">
<header><div class="brand">★ Repository <span>Of The Day</span></div>
<nav><a href="index.html">今日精选</a><a href="blog/index.html">Blog 双语对照</a><a href="archive.html">往期归档</a><a class="rss" href="feed.xml">RSS 订阅</a><span class="theme-ctl" role="group" aria-label="主题切换"><button id="th-dark" aria-pressed="true">深色</button><button id="th-light" aria-pressed="false">浅色</button></span></nav></header>
${body}
<footer>由 GitHub Actions 每日自动生成 · 今日精选来自 GitHub Trending 日榜真实日增量，历史爆款榜为终身评分 · 算法见仓库 README · 生成于 ${now.toISOString()}</footer>
</div><script>(function(){var r=document.documentElement;function set(t){r.setAttribute('data-theme',t);
document.getElementById('th-dark').setAttribute('aria-pressed',t==='dark');
document.getElementById('th-light').setAttribute('aria-pressed',t==='light');
try{localStorage.setItem('rotd-theme',t)}catch(e){}}
document.getElementById('th-dark').onclick=function(){set('dark')};
document.getElementById('th-light').onclick=function(){set('light')};
var t='dark';try{t=localStorage.getItem('rotd-theme')||localStorage.getItem('deliverable-theme')||'dark'}catch(e){}
set(t==='light'?'light':'dark');})();</script></body></html>`;
}

function langHtml(r) {
  return r.language ? `<span><i class="dot" style="background:${LANG_COLORS[r.language] ?? '#8b949e'}"></i>${esc(r.language)}</span>` : '';
}

function todayHeroHtml() {
  if (fallback || !todayTop.length) {
    return `<p class="date">${today} · 今日精选 REPOSITORY OF THE DAY</p>
<article class="hero"><span class="badge">示例数据 · Trending 与快照均暂不可用</span>
<p class="desc">今日真实日增量数据源暂时不可用，未编造精选结果。请稍后刷新，或查看下方历史爆款榜。</p></article>`;
  }
  const [first, ...rest] = todayTop;
  const sourceNote = todaySource === 'snapshot'
    ? '数据源：自建快照差值（Trending 暂不可用时顶替）'
    : '数据源：GitHub Trending 日榜「stars today」真实当日增量';
  const card = (r, i) => `<article class="card">
<div class="medal">#${i + 1} · 今日 +${fmtFull(r.todayStars)} stars</div>
<div class="owner" style="margin-top:10px">${r.avatarUrl ? `<img src="${esc(r.avatarUrl)}" alt="${esc(r.owner)}">` : ''}<span>${esc(r.owner)}</span></div>
<h3><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a></h3>
<p class="desc">${esc(r.description || '（该仓库未填写描述）')}</p>
<div class="stats"><span>★ <b>${fmt(r.stars)}</b> 总 stars</span><span>⑂ <b>${fmt(r.forks)}</b> forks</span>${langHtml(r)}${r.license ? `<span>⚖ ${esc(r.license)}</span>` : ''}</div>
</article>`;
  return `
<p class="date">${today} · 今日精选 REPOSITORY OF THE DAY · 前三</p>
<article class="hero">
<div class="medal">#1 · 今日 <span class="today-stars">+${fmtFull(first.todayStars)} stars</span></div>
<div class="owner" style="margin-top:12px">${first.avatarUrl ? `<img src="${esc(first.avatarUrl)}" alt="${esc(first.owner)}">` : ''}<span>${esc(first.owner)}</span></div>
<h1><a href="${esc(first.htmlUrl)}">${esc(first.fullName)}</a></h1>
<p class="desc">${esc(first.description || '（该仓库未填写描述）')}</p>
<div class="stats">
<span>★ <b>${fmt(first.stars)}</b> 总 stars</span><span>⑂ <b>${fmt(first.forks)}</b> forks</span>
${langHtml(first)}${first.license ? `<span>⚖ ${esc(first.license)}</span>` : ''}
</div>
<p style="margin-top:18px"><a href="${esc(first.htmlUrl)}">在 GitHub 查看 →</a></p>
</article>
<div class="top-grid">${rest.map((r, i) => card(r, i + 1)).join('')}</div>
<p class="section-note" style="margin-top:14px">${sourceNote}；按今日新增 stars 排序，有描述为门槛，license 仅作优先项。近 ${config.historyExcludeDays} 天进过前三的不重复入选。</p>`;
}

function historicalRowHtml(r, i) {
  const anomaly = r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS;
  return `<div class="row"><span class="rank">#${i}</span>
<a class="name" href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomaly ? '<span class="warn">异常量级 · 需人工核验</span>' : ''}
<span class="meta">★ ${fmt(r.stars)} · ⑂ ${fmt(r.forks)}${r.language ? ` · <i class="dot" style="background:${LANG_COLORS[r.language] ?? '#8b949e'}"></i>${esc(r.language)}` : ''} · 终身评分 ${r.score}</span>
<span class="d">${esc(r.description || '')}${r.velocity != null ? `（终身平均增速约 ${r.velocity} stars/天）` : ''}</span></div>`;
}

// Blog 双语对照（多厂商，失败不拖垮主站）
let blogArticles = { vendors: [], articles: [] };
try { blogArticles = await runBlog(config); }
catch (e) { console.warn('blog 生成失败，主站继续：', e.message); }

const indexBody = todayHeroHtml() + blogHomeSection(blogArticles, esc) + `
<section><h2>历史爆款榜</h2>
<p class="section-note">终身评分口径：增长速度（stars ÷ 仓库年龄，即终身平均增速）35 + star 总量 20 + 近期活跃 15 + fork 10 + topics 10 + license 5 + 描述 5，满分 100。它代表「历史上爆过、经社区长期验证」的项目，<b>不是今日热度</b>；今日正在涨的看上方今日精选。stars ≥ 25 万的异常量级仓库会打标记，请人工核验。</p>
${historicalBoard.length ? historicalBoard.map((c, i) => historicalRowHtml(c, i + 1)).join('') : '<p style="color:var(--muted)">今日无历史榜数据。</p>'}
</section>`;

const archiveBody = `<p class="date">ARCHIVE</p><h1 style="margin:0 0 22px">往期精选</h1>` +
  ([...history].reverse().map((h) => {
    if (h.todayTop?.length) {
      const lines = h.todayTop.map((r, i) =>
        `#${i + 1} <a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>（今日 +${fmtFull(r.todayStars)}）`).join(' · ');
      return `<div class="row"><span class="rank">${esc(h.date)}</span><span class="d" style="flex-basis:auto">${lines}</span></div>`;
    }
    return `<div class="row"><span class="rank">${esc(h.date)}</span><a class="name" href="${esc(h.repo.htmlUrl)}">${esc(h.repo.fullName)}</a>
<span class="meta">★ ${fmt(h.repo.stars)} · 终身评分 ${h.repo.score}</span><span class="d">${esc(h.repo.description || '')}</span></div>`;
  }).join('') || '<p style="color:var(--muted)">暂无归档。</p>');

// ---------- RSS 2.0：每日一条 = 今日精选前三汇总 ----------
function feedXml() {
  const items = [...history].reverse().map((h) => {
    if (h.todayTop?.length) {
      const first = h.todayTop[0];
      const lines = h.todayTop.map((r, i) =>
        `#${i + 1} ${r.fullName}（今日 +${fmtFull(r.todayStars)} stars · 总 ★ ${fmt(r.stars)}${r.language ? ' · ' + r.language : ''}${r.license ? ' · ' + r.license : ''}）${r.description || ''} ${r.htmlUrl}`);
      const hist = h.historicalBoard?.[0];
      const desc = lines.join('\n')
        + (hist ? `\n附注·历史爆款榜首：${hist.fullName}（终身评分 ${hist.score}，★ ${fmt(hist.stars)}）` : '');
      return `  <item>
    <title>${esc(h.date)} 今日精选 · ${esc(first.fullName)}（+${fmtFull(first.todayStars)}）等前三</title>
    <link>${esc(first.htmlUrl)}</link>
    <guid isPermaLink="false">rotd-${esc(h.date)}-top3</guid>
    <pubDate>${new Date(h.date + 'T01:00:00Z').toUTCString()}</pubDate>
    <description>${esc(desc)}</description>
  </item>`;
    }
    // v1 旧条目兼容
    const r = h.repo;
    const desc = `${r.description || ''}（★ ${fmt(r.stars)} · ⑂ ${fmt(r.forks)}${r.language ? ' · ' + r.language : ''} · 终身评分 ${r.score}）`;
    return `  <item>
    <title>${esc(h.date)} · ${esc(r.fullName)}</title>
    <link>${esc(r.htmlUrl)}</link>
    <guid isPermaLink="false">rotd-${esc(h.date)}-${esc(r.fullName)}</guid>
    <pubDate>${new Date(h.date + 'T01:00:00Z').toUTCString()}</pubDate>
    <description>${esc(desc)}</description>
  </item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>${esc(config.site.title)}</title>
  <link>${config.site.url || 'https://github.com/'}</link>
  <description>${esc(config.site.subtitle)}</description>
  <language>${esc(config.site.language)}</language>
  <lastBuildDate>${now.toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}

// ---------- 输出 ----------
await mkdir(join(ROOT, 'dist'), { recursive: true });
await writeFile(join(ROOT, 'dist/index.html'), page(todayTop[0]?.fullName ?? '今日精选', indexBody));
await writeFile(join(ROOT, 'dist/archive.html'), page('往期归档', archiveBody));
await writeFile(join(ROOT, 'dist/feed.xml'), feedXml());
await writeFile(join(ROOT, 'dist/data.json'), JSON.stringify(
  { generatedAt: now.toISOString(), date: today, fallback, todaySource, todayTop, historicalBoard, crossCheck, historyCount: history.length }, null, 2) + '\n');
await writeFile(join(ROOT, 'dist/404.html'), page('404',
  '<p class="date">404</p><h1>页面不存在</h1><p><a href="index.html">回到今日精选 →</a></p>'));
console.log(`dist 生成完成：index / archive / feed.xml / data.json / 404（fallback=${fallback}，todaySource=${todaySource}，history=${history.length} 条）`);
