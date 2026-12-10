// Repository Of The Day — 零依赖生成器（Node 20+，仅内置 fetch/fs）
//
// 评分模型（满分 = config.weights 之和，默认 100）：
//   velocity    35  star 增速 = stars / 仓库年龄(天)，log 缩放，2,000 stars/天封顶
//   stars       20  总 star，log 缩放，500,000 封顶
//   forks       10  fork 数，log 缩放，50,000 封顶
//   recency     15  最近 push 距今天数，0 天满分，30 天归零（线性衰减）
//   license      5  有开源 license 满分，否则 0
//   description  5  有描述且长度 >= 30 满分，有描述 3 分，无 0
//   topics      10  topics 数量，5 个及以上满分
// 硬过滤：fork / archived / 排除名单 / 近 historyExcludeDays 天已入选。
// API 全部失败时使用明确标注的 fallback 示例数据，且不写入 history。

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86_400_000;
const now = new Date();
const today = now.toISOString().slice(0, 10); // UTC 日期

const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
let history = [];
try { history = JSON.parse(await readFile(join(ROOT, 'data/history.json'), 'utf8')); } catch { history = []; }
if (!Array.isArray(history)) history = [];

const W = config.weights;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const logScale = (v, cap) => clamp01(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + cap));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '—' : Intl.NumberFormat('en', { notation: n >= 10000 ? 'compact' : 'standard' }).format(n));
const isoDaysAgo = (d) => new Date(now - d * DAY).toISOString().slice(0, 10);

const LANG_COLORS = { JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', Go: '#00ADD8', Rust: '#dea584', Java: '#b07219', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600', Ruby: '#701516', PHP: '#4F5D95', Swift: '#F05138', Kotlin: '#A97BFF', Shell: '#89e051', HTML: '#e34c26', CSS: '#663399', Vue: '#41b883', Dart: '#00B4AB', Lua: '#000080', Zig: '#ec915c', Elixir: '#6e4a7e', Haskell: '#5e5086', Scala: '#c22d40', Jupyter: '#DA5B0B' };

// ---------- GitHub Search API ----------
async function search(q) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${config.queries.perQuery}`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'repository-of-the-day', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for query: ${q}`);
  const data = await res.json();
  return data.items ?? [];
}

function buildQueries() {
  const { newRepoDays, newRepoMinStars, activeDays, topicMinStars } = config.queries;
  const qs = [
    // 近 30 天新建、高星：抓爆发式新项目
    `created:>${isoDaysAgo(newRepoDays)} stars:>${newRepoMinStars} fork:false archived:false`,
    // 近 90 天新建且近期仍活跃：抓持续增长
    `created:>${isoDaysAgo(90)} pushed:>${isoDaysAgo(activeDays)} stars:>${newRepoMinStars * 2} fork:false archived:false`,
  ];
  // 近期活跃的重点 topics
  for (const t of config.topics) {
    qs.push(`topic:${t} pushed:>${isoDaysAgo(activeDays)} stars:>${topicMinStars} fork:false archived:false`);
  }
  return qs;
}

// ---------- 评分 ----------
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
  if (s.velocity >= 10) out.push(`star 增速约 ${s.velocity}/天，增长势头强劲`);
  else if (s.velocity >= 2) out.push(`star 增速约 ${s.velocity}/天，持续受关注`);
  if ((r.stargazers_count ?? 0) >= 10000) out.push(`已积累 ${fmt(r.stargazers_count)} stars，社区验证充分`);
  if (s.pushAgeDays <= 2) out.push('最近两天仍有提交，项目活跃');
  else if (s.pushAgeDays <= 7) out.push('本周内有更新，维护积极');
  if (r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION') out.push(`采用 ${r.license.spdx_id} 开源协议，可放心使用`);
  if ((r.topics?.length ?? 0) >= 3) out.push(`覆盖 ${r.topics.slice(0, 3).join(' / ')} 等方向`);
  if ((r.forks_count ?? 0) >= 500) out.push(`${fmt(r.forks_count)} 个 fork，二次开发活跃`);
  return out.length ? out : ['综合评分在今日候选中最高'];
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
    reasons: reasonsFor(r, s),
  };
}

const FALLBACK = {
  fullName: 'example/repository-of-the-day', name: 'repository-of-the-day', owner: 'example',
  avatarUrl: '', htmlUrl: 'https://github.com/', language: null,
  description: '示例数据：GitHub API 暂时不可用（可能触发未认证限流）。配置 GITHUB_TOKEN 或等待限流恢复后重新运行即可生成真实精选。此条目不写入历史归档。',
  stars: null, forks: null, openIssues: null, license: null, topics: ['fallback'],
  createdAt: null, pushedAt: null, score: 0,
  breakdown: { velocity: 0, stars: 0, forks: 0, recency: 0, license: 0, description: 0, topics: 0 },
  velocity: 0, reasons: ['API 不可用时的占位示例，非真实仓库数据'],
};

// ---------- 选出当日精选 ----------
let fallback = false;
let winner; let candidates = [];

const existingToday = history.find((h) => h.date === today);
if (existingToday) {
  // 同日重跑复用已选结果，避免一天内换人
  winner = existingToday.repo;
  candidates = existingToday.candidates ?? [];
  console.log(`复用今日已选：${winner.fullName}`);
} else {
  const recentNames = new Set(
    history.filter((h) => (now - new Date(h.date)) / DAY < config.historyExcludeDays)
      .map((h) => h.repo.fullName.toLowerCase()),
  );
  const excludeRepos = new Set((config.exclude.repos ?? []).map((s) => s.toLowerCase()));
  const excludeOwners = new Set((config.exclude.owners ?? []).map((s) => s.toLowerCase()));

  const byName = new Map();
  const errors = [];
  for (const q of buildQueries()) {
    try {
      for (const r of await search(q)) if (!byName.has(r.full_name)) byName.set(r.full_name, r);
    } catch (e) { errors.push(e.message); console.warn('查询失败：', e.message); }
  }
  console.log(`候选池：${byName.size} 个仓库（${errors.length} 路查询失败）`);

  const ranked = [...byName.values()]
    .filter((r) => !r.fork && !r.archived)
    .filter((r) => !recentNames.has(r.full_name.toLowerCase()))
    .filter((r) => !excludeRepos.has(r.full_name.toLowerCase()) && !excludeOwners.has(r.owner.login.toLowerCase()))
    .map((r) => snapshot(r, scoreRepo(r)))
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 0) {
    fallback = true;
    winner = FALLBACK;
    console.warn('无可用候选，使用 fallback 示例数据（不写 history）');
  } else {
    winner = ranked[0];
    candidates = ranked.slice(1, 1 + config.candidateCount);
    history.push({ date: today, repo: winner, candidates });
    history.sort((a, b) => a.date.localeCompare(b.date));
    await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`今日精选：${winner.fullName}（${winner.score} 分），候选 ${candidates.length} 个`);
  }
}

// ---------- HTML ----------
const CSS = `
:root{--bg:#0b0e14;--panel:#12161f;--panel2:#171c28;--line:#232a3a;--text:#e6eaf2;--muted:#94a0b4;--accent:#f5c542;--accent2:#58a6ff;--radius:18px}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 500px at 80% -10%,#1c2a4a 0,transparent 60%),var(--bg);color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:960px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px;letter-spacing:.2px}.brand span{color:var(--accent)}
nav a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:1px solid var(--line);border-radius:999px;padding:6px 14px;color:var(--accent)!important}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:2px}
.hero{background:linear-gradient(160deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:var(--radius);padding:34px}
.hero h1{margin:10px 0 6px;font-size:clamp(26px,4.5vw,40px);line-height:1.2;word-break:break-word}
.hero h1 a{color:var(--text)}
.owner{display:flex;align-items:center;gap:10px;color:var(--muted)}
.owner img{width:34px;height:34px;border-radius:50%}
.desc{font-size:18px;color:#c9d2e0;margin:14px 0 20px}
.stats{display:flex;gap:22px;flex-wrap:wrap;color:var(--muted);font-size:15px}
.stats b{color:var(--text);font-size:18px}
.dot{display:inline-block;width:11px;height:11px;border-radius:50%;margin-right:6px;vertical-align:-1px}
.chips{margin:18px 0 4px}.chip{display:inline-block;background:#1d2740;color:#9db8e8;border-radius:999px;padding:3px 12px;margin:0 6px 8px 0;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:26px;margin-top:26px}@media(max-width:720px){.grid{grid-template-columns:1fr}.hero{padding:24px}}
h2{font-size:17px;margin:0 0 14px}
.bar{display:grid;grid-template-columns:86px 1fr 44px;align-items:center;gap:10px;font-size:13px;color:var(--muted);margin:7px 0}
.track{height:8px;background:#202737;border-radius:99px;overflow:hidden}.fill{height:100%;background:linear-gradient(90deg,var(--accent2),var(--accent));border-radius:99px}
.score-big{font-size:44px;font-weight:800;color:var(--accent)}
ul.reasons{margin:0;padding-left:20px;color:#c9d2e0}
section{margin-top:44px}
.row{display:flex;gap:16px;align-items:baseline;padding:15px 18px;background:var(--panel);border:1px solid var(--line);border-radius:14px;margin-bottom:10px;flex-wrap:wrap}
.rank{color:var(--accent);font-weight:800;min-width:30px}
.row .name{font-weight:700}.row .meta{color:var(--muted);font-size:14px;margin-left:auto;white-space:nowrap}
.row .d{flex-basis:100%;color:var(--muted);font-size:14px}
footer{margin-top:56px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
.badge{display:inline-block;background:#4a3410;color:var(--accent);border-radius:6px;padding:2px 10px;font-size:13px;margin-bottom:10px}
`;

const LABELS = { velocity: '增长速度', stars: 'Star 总量', forks: 'Fork 热度', recency: '近期活跃', license: '开源协议', description: '描述完整', topics: '主题标签' };

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="${esc(config.site.language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.site.title)}</title>
<meta name="description" content="${esc(config.site.subtitle)}">
<link rel="alternate" type="application/rss+xml" title="${esc(config.site.title)} RSS" href="feed.xml">
<style>${CSS}</style></head><body><div class="wrap">
<header><div class="brand">★ Repository <span>Of The Day</span></div>
<nav><a href="index.html">今日精选</a><a href="archive.html">往期归档</a><a class="rss" href="feed.xml">RSS 订阅</a></nav></header>
${body}
<footer>由 GitHub Actions 每日自动生成 · 数据来自 GitHub Search API · 评分模型见仓库 README · 生成于 ${now.toISOString()}</footer>
</div></body></html>`;
}

function heroHtml(r) {
  const bars = Object.entries(r.breakdown).map(([k, v]) => {
    const pct = W[k] ? Math.round((v / W[k]) * 100) : 0;
    return `<div class="bar"><span>${LABELS[k] ?? k}</span><div class="track"><div class="fill" style="width:${pct}%"></div></div><span>${v}/${W[k]}</span></div>`;
  }).join('');
  return `
<p class="date">${today} · 今日精选 REPOSITORY OF THE DAY</p>
<article class="hero">
${fallback ? '<span class="badge">示例数据 · API 暂不可用</span>' : ''}
<div class="owner">${r.avatarUrl ? `<img src="${esc(r.avatarUrl)}" alt="${esc(r.owner)}">` : ''}<span>${esc(r.owner)}</span></div>
<h1><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a></h1>
<p class="desc">${esc(r.description || '（该仓库未填写描述）')}</p>
<div class="stats">
<span>★ <b>${fmt(r.stars)}</b> stars</span><span>⑂ <b>${fmt(r.forks)}</b> forks</span>
<span>◉ <b>${fmt(r.openIssues)}</b> open issues</span>
${r.language ? `<span><i class="dot" style="background:${LANG_COLORS[r.language] ?? '#8b949e'}"></i>${esc(r.language)}</span>` : ''}
${r.license ? `<span>⚖ ${esc(r.license)}</span>` : ''}
<span>↗ <b>${r.velocity ?? '—'}</b> stars/天</span>
</div>
<div class="chips">${(r.topics ?? []).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>
<div class="grid">
<div><h2>综合评分</h2><div class="score-big">${r.score}</div>${bars}</div>
<div><h2>为什么入选</h2><ul class="reasons">${(r.reasons ?? []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
<p style="margin-top:18px"><a href="${esc(r.htmlUrl)}">在 GitHub 查看 →</a></p></div>
</div></article>`;
}

function rowHtml(r, i) {
  return `<div class="row"><span class="rank">#${i}</span>
<a class="name" href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>
<span class="meta">★ ${fmt(r.stars)} · ⑂ ${fmt(r.forks)}${r.language ? ` · <i class="dot" style="background:${LANG_COLORS[r.language] ?? '#8b949e'}"></i>${esc(r.language)}` : ''} · ${r.score} 分</span>
<span class="d">${esc(r.description || '')}</span></div>`;
}

const indexBody = heroHtml(winner) + `
<section><h2>今日候选榜单</h2>
${candidates.length ? candidates.map((c, i) => rowHtml(c, i + 2)).join('') : '<p style="color:var(--muted)">今日无候选数据。</p>'}
</section>`;

const archiveBody = `<p class="date">ARCHIVE</p><h1 style="margin:0 0 22px">往期精选</h1>` +
  ([...history].reverse().map((h) =>
    `<div class="row"><span class="rank">${esc(h.date)}</span><a class="name" href="${esc(h.repo.htmlUrl)}">${esc(h.repo.fullName)}</a>
<span class="meta">★ ${fmt(h.repo.stars)} · ${h.repo.score} 分</span><span class="d">${esc(h.repo.description || '')}</span></div>`).join('')
    || '<p style="color:var(--muted)">暂无归档。</p>');

// ---------- RSS 2.0 ----------
function feedXml() {
  const items = [...history].reverse().map((h) => {
    const r = h.repo;
    const desc = `${r.description || ''}（★ ${fmt(r.stars)} · ⑂ ${fmt(r.forks)}${r.language ? ' · ' + r.language : ''}${r.license ? ' · ' + r.license : ''} · 评分 ${r.score}）入选理由：${(r.reasons ?? []).join('；')}`;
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
  <link>${config.site.url || "https://github.com/"}</link>
  <description>${esc(config.site.subtitle)}</description>
  <language>${esc(config.site.language)}</language>
  <lastBuildDate>${now.toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}

// ---------- 输出 ----------
await mkdir(join(ROOT, 'dist'), { recursive: true });
await writeFile(join(ROOT, 'dist/index.html'), page(winner.fullName, indexBody));
await writeFile(join(ROOT, 'dist/archive.html'), page('往期归档', archiveBody));
await writeFile(join(ROOT, 'dist/feed.xml'), feedXml());
await writeFile(join(ROOT, 'dist/data.json'), JSON.stringify(
  { generatedAt: now.toISOString(), date: today, fallback, today: winner, candidates, historyCount: history.length }, null, 2) + '\n');
await writeFile(join(ROOT, 'dist/404.html'), page('404',
  '<p class="date">404</p><h1>页面不存在</h1><p><a href="index.html">回到今日精选 →</a></p>'));
console.log(`dist 生成完成：index / archive / feed.xml / data.json / 404（fallback=${fallback}，history=${history.length} 条）`);
