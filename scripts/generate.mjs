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
// C) Skills 榜（独立 Tab，每日前十）——与历史爆款榜同一终身评分排序，
//    候选池单独查询 agent skills 相关仓库（topic:agent-skills /
//    claude-skills + 关键词 "agent skills" / "claude skills"，
//    近 config.skills.activeDays 天活跃）。日增量来自自建快照差值
//    （entry.skillsSnapshots，次日起有数，首日只显示评分不编造增量）。
//    近 historyExcludeDays 天进过 Skills 前十的排除（与主榜一致，
//    候选不足时放宽），保证榜单轮换、持续发现新 skills。
// D) Papers 文献推荐（独立 Tab，每日前五）——见 scripts/papers.mjs：
//    arXiv 四类近期新论文 + Semantic Scholar 引用信号（增速靠自建
//    每日快照差值 entry.papersSnapshots），主题命中公共关注面，
//    作者实现代码只作加分；综述/标题党/重复排除，异常打标记。

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBlog, blogHomeSection } from './blog.mjs';
import { fetchPapersBoard, papersHomeSection, papersPageBody, papersFeedXml } from './papers.mjs';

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
async function search(q, perPage = config.queries.perQuery) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${perPage}`;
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

// ---------- Skills 榜：单独候选池 + 同一终身评分 ----------
const SKILL_TOPICS = new Set(['agent-skills', 'claude-skills', 'ai-skills', 'agent-skill', 'claude-skill']);
function isSkillRepo(r) {
  if ((r.topics ?? []).some((t) => SKILL_TOPICS.has(t))) return true;
  return /skill/i.test(`${r.name} ${r.description ?? ''}`);
}
async function fetchSkillsBoard() {
  const cfg = config.skills ?? {};
  if (cfg.enabled === false) return { top: [], snapshots: {}, source: 'disabled' };
  const activeDays = cfg.activeDays ?? 90;
  const since = isoDaysAgo(activeDays);
  const queries = [
    `topic:agent-skills pushed:>${since} fork:false archived:false`,
    `topic:claude-skills pushed:>${since} fork:false archived:false`,
    `"agent skills" in:name,description stars:>${cfg.minStars ?? 10} pushed:>${since} fork:false archived:false`,
    `"claude skills" in:name,description stars:>${cfg.minStars ?? 10} pushed:>${since} fork:false archived:false`,
  ];
  const byName = new Map();
  let failures = 0;
  for (const q of queries) {
    try {
      for (const r of await search(q, cfg.perQuery ?? 30)) {
        if (!byName.has(r.full_name)) byName.set(r.full_name, r);
      }
    } catch (e) { failures++; console.warn('Skills 查询失败：', e.message); }
  }
  const ranked = [...byName.values()]
    .filter((r) => !r.fork && !r.archived && r.description
      && (r.stargazers_count ?? 0) >= (cfg.minStars ?? 10)
      && !isExcluded(r.full_name) && isSkillRepo(r))
    .map((r) => snapshot(r, scoreRepo(r)))
    .sort((a, b) => b.score - a.score);
  console.log(`Skills 候选池：${byName.size} 个仓库，相关且达标 ${ranked.length} 个（${failures} 路查询失败）`);
  if (!ranked.length) return { top: [], snapshots: {}, source: 'fallback' };

  const snapshots = {};
  for (const r of ranked.slice(0, 50)) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };

  // 日增量：与最近一次 skillsSnapshots 差值归一到天；首日无快照则为 null
  const prev = [...history].filter((h) => h.date < today && h.skillsSnapshots)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const deltaOf = (r) => {
    const old = prev?.skillsSnapshots?.[r.fullName];
    if (!old || r.stars == null || old.stars == null) return null;
    const days = Math.max(1, Math.round((new Date(today) - new Date(prev.date)) / DAY));
    const d = Math.round((r.stars - old.stars) / days);
    return d > 0 ? d : null;
  };

  // 近 historyExcludeDays 天进过 Skills 前十的排除（与主榜一致）；不足时放宽
  const topCount = cfg.topCount ?? 10;
  const recent = new Set(
    history.filter((h) => h.date < today && (now - new Date(h.date)) / DAY < config.historyExcludeDays)
      .flatMap((h) => (h.skillsTop ?? []).map((r) => r.fullName.toLowerCase())),
  );
  let picked = ranked.filter((r) => !recent.has(r.fullName.toLowerCase()));
  if (picked.length < topCount) picked = ranked;
  const top = picked.slice(0, topCount).map((r) => ({ ...r, todayStars: deltaOf(r) }));
  console.log(`Skills 前 ${top.length}：` + top.map((r) => `${r.fullName}（评分 ${r.score}）`).join(' / '));
  return { top, snapshots, source: 'search-score' };
}

// ---------- 主流程 ----------
let fallback = false;
let todayTop = [];        // 今日精选前三
let todaySource = null;   // 'trending' | 'snapshot' | 'fallback'
let historicalBoard = []; // 历史爆款榜（终身评分）
let crossCheck = null;    // 快照差值与 Trending 的对照说明
let skillsTop = [];       // Skills 榜前十
let skillsSource = null;  // 'search-score' | 'fallback' | 'disabled'
let skillsSnapshots = {};
let skillsComputed = false;
let papersTop = [];       // Papers 文献推荐前五
let papersSource = null;  // 'arxiv+s2' | 'fallback' | 'disabled'
let papersSnapshots = {};
let papersNote = null;    // 数据源降级说明（页面明示）
let papersComputed = false;

const existingToday = history.find((h) => h.date === today);

if (existingToday?.todayTop?.length) {
  // 同日重跑复用，避免一天内换人
  todayTop = existingToday.todayTop;
  todaySource = existingToday.todaySource ?? 'trending';
  historicalBoard = existingToday.historicalBoard ?? [existingToday.repo, ...(existingToday.candidates ?? [])].filter(Boolean);
  if (existingToday.skillsTop?.length) {
    skillsTop = existingToday.skillsTop;
    skillsSource = existingToday.skillsSource ?? 'search-score';
    skillsSnapshots = existingToday.skillsSnapshots ?? {};
    skillsComputed = true;
  }
  if (existingToday.papersTop?.length) {
    papersTop = existingToday.papersTop;
    papersSource = existingToday.papersSource ?? 'arxiv+s2';
    papersSnapshots = existingToday.papersSnapshots ?? {};
    papersNote = existingToday.papersNote ?? null;
    // 当日已生成但人工纳入论文尚未进榜：不复用，走下方增量补算刷新 Papers
    const activeManual = (config.papers?.manualInclude ?? []).filter((m) =>
      m?.arxivId && (!m.expiresOn || m.expiresOn >= today));
    const manualMissing = activeManual.some((m) =>
      !papersTop.some((p) => p.arxivId === String(m.arxivId)));
    papersComputed = !manualMissing;
    if (manualMissing) console.log('人工纳入论文未在今日 Papers 中，增量补算刷新');
  }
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

  // Skills 榜（独立候选池；失败不拖垮主榜）
  try {
    const sk = await fetchSkillsBoard();
    skillsTop = sk.top; skillsSource = sk.source; skillsSnapshots = sk.snapshots;
  } catch (e) { skillsSource = 'fallback'; console.warn('Skills 榜生成失败：', e.message); }
  skillsComputed = true;

  // Papers 文献推荐（独立候选池；失败不拖垮主榜）
  try {
    const citedByTexts = [...todayTop, ...skillsTop].map((r) => `${r.fullName ?? ''} ${r.description ?? ''}`);
    const pp = await fetchPapersBoard(config, history, today, citedByTexts);
    papersTop = pp.top; papersSource = pp.source; papersSnapshots = pp.snapshots; papersNote = pp.note;
  } catch (e) { papersSource = 'fallback'; console.warn('Papers 生成失败：', e.message); }
  papersComputed = true;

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
      skillsTop, skillsSource, skillsSnapshots,
      papersTop, papersSource, papersSnapshots, papersNote,
    };
    if (existingToday) Object.assign(existingToday, entry);
    else history.push(entry);
    history.sort((a, b) => a.date.localeCompare(b.date));
    await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`今日精选前三（${todaySource}）：` + todayTop.map((r) => `${r.fullName} +${fmtFull(r.todayStars)}`).join(' / '));
    if (crossCheck) console.log(crossCheck);
  }
}

// 当日条目已存在但尚无 Skills 数据（功能上线首日）：补算并增量写回，不动主榜
if (!skillsComputed && config.skills?.enabled !== false) {
  try {
    const sk = await fetchSkillsBoard();
    skillsTop = sk.top; skillsSource = sk.source; skillsSnapshots = sk.snapshots;
    if (skillsTop.length && existingToday) {
      existingToday.skillsTop = skillsTop;
      existingToday.skillsSource = skillsSource;
      existingToday.skillsSnapshots = skillsSnapshots;
      await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
      console.log('Skills 数据已增量写入今日 history 条目');
    }
  } catch (e) { skillsSource = 'fallback'; console.warn('Skills 榜生成失败：', e.message); }
  skillsComputed = true;
}

// 当日条目已存在但尚无 Papers 数据（功能上线首日）：补算并增量写回，不动主榜
if (!papersComputed && config.papers?.enabled !== false) {
  try {
    const citedByTexts = [...todayTop, ...skillsTop].map((r) => `${r.fullName ?? ''} ${r.description ?? ''}`);
    const pp = await fetchPapersBoard(config, history, today, citedByTexts);
    if (pp.top.length || !papersTop.length) {
      papersTop = pp.top; papersSource = pp.source; papersSnapshots = pp.snapshots; papersNote = pp.note;
    }
    if (papersTop.length && existingToday) {
      existingToday.papersTop = papersTop;
      existingToday.papersSource = papersSource;
      existingToday.papersSnapshots = papersSnapshots;
      existingToday.papersNote = papersNote;
      await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
      console.log('Papers 数据已增量写入今日 history 条目');
    }
  } catch (e) { papersSource = 'fallback'; console.warn('Papers 生成失败：', e.message); }
  papersComputed = true;
}

// ---------- HTML ----------
const CSS = `
:root{--bg:#0b0e14;--panel:#12161f;--panel2:#171c28;--line:rgba(255,255,255,.06);--text:#e6eaf2;--muted:#94a0b4;--accent:#7d9fc4;--accent2:#7d9fc4;--radius:12px;--desc:#c9d2e0;--active-bg:#262c38}
html[data-theme="light"]{--bg:#f4f6fa;--panel:#ffffff;--panel2:#eef2f8;--line:rgba(0,0,0,.06);--text:#17202e;--muted:#5b6a7f;--accent:#3d6396;--accent2:#3d6396;--desc:#33415c;--active-bg:#dde3ec}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:960px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:600;font-size:20px;letter-spacing:.2px}.brand span{color:var(--muted)}
nav a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:1px solid var(--line);border-radius:999px;padding:6px 14px;color:var(--muted)!important}
.theme-ctl{display:inline-flex;gap:4px;background:var(--panel);padding:3px;border-radius:999px;border:1px solid var(--line);margin-left:18px;vertical-align:middle}
.theme-ctl button{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;padding:4px 13px;border-radius:999px;cursor:pointer}
.theme-ctl button[aria-pressed="true"]{background:var(--active-bg);color:var(--text);font-weight:600}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:.5px}
/* 杂志式信息流（吸收 WepSeed 的来源行+大卡片标题，quiet 化：灰阶/字重≤600/圆角12/无渐变无阴影） */
.masthead{margin:44px 0 30px}
.kicker{color:var(--muted);font-size:13px;letter-spacing:1.5px;margin:0 0 10px}
.mast-title{font-size:clamp(36px,6vw,54px);font-weight:600;letter-spacing:-1px;line-height:1.08;margin:0}
.mast-sub{color:var(--muted);font-size:15px;margin:14px 0 0;max-width:640px}
.source-row{display:flex;gap:22px;flex-wrap:wrap;margin:28px 0 4px}
.source-item{display:flex;flex-direction:column;align-items:center;gap:8px;color:var(--muted);font-size:12px;min-width:56px}
.source-item:hover{color:var(--text);text-decoration:none}
.source-dot{width:46px;height:46px;border-radius:50%;background:var(--panel2);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:600;color:var(--text)}
.source-item:hover .source-dot{background:var(--active-bg)}
.src-line{color:var(--muted);font-size:12px;letter-spacing:.4px;margin:0}
.mag-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
@media(max-width:860px){.mag-grid{grid-template-columns:1fr 1fr}}
@media(max-width:560px){.mag-grid{grid-template-columns:1fr}.masthead{margin-top:32px}}
.mag-card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:24px;display:flex;flex-direction:column;gap:12px}
.mag-card:hover{background:var(--panel2)}
.mag-title{font-size:20px;font-weight:600;line-height:1.35;margin:0;word-break:break-word}
.mag-title a{color:var(--text)}
.mag-title-en{color:var(--muted);font-size:13px;line-height:1.45;margin:-6px 0 0}
.mag-summary{color:var(--muted);font-size:14px;line-height:1.7;margin:0}
.mag-meta{color:var(--muted);font-size:12px;margin-top:auto;padding-top:4px}
.section-head{margin-bottom:16px}
.section-head h2{font-size:24px;margin:4px 0 8px;letter-spacing:-.3px}
.hero{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:40px}
.hero h1{margin:14px 0 8px;font-size:clamp(26px,4.5vw,36px);font-weight:600;line-height:1.18;letter-spacing:-.4px;word-break:break-word}
.hero h1 a{color:var(--text)}
.owner{display:flex;align-items:center;gap:10px;color:var(--muted)}
.owner img{width:28px;height:28px;border-radius:50%}
.desc{font-size:18px;color:var(--desc);margin:14px 0 20px}
.stats{display:flex;gap:22px;flex-wrap:wrap;color:var(--muted);font-size:15px}
.stats b{color:var(--text);font-size:16px;font-weight:600}
.today-stars{color:var(--accent);font-weight:600}

.chips{margin:18px 0 4px}.chip{display:inline-block;color:var(--muted);margin:0 14px 6px 0;font-size:13px}
.top-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}@media(max-width:720px){.top-grid{grid-template-columns:1fr}.hero{padding:24px}}
.mag-card,.source-item,.source-dot{transition:background-color .14s ease-out,color .14s ease-out}
.card{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:22px}
.card h3{margin:8px 0 6px;font-size:19px;font-weight:600;word-break:break-word}.card h3 a{color:var(--text)}
.card .desc{font-size:15px;margin:8px 0 14px}
.medal{font-size:13px;font-weight:600;letter-spacing:0;color:var(--muted)}
h2{font-size:17px;font-weight:600;margin:0 0 14px}
section{margin-top:44px}
.section-note{color:var(--muted);font-size:14px;margin:-6px 0 16px}
.row{display:flex;gap:16px;align-items:baseline;padding:15px 18px;background:var(--panel);border:1px solid var(--line);border-radius:14px;margin-bottom:10px;flex-wrap:wrap}
.rank{color:var(--muted);font-weight:600;min-width:30px}
.row .name{font-weight:600}.row .meta{color:var(--muted);font-size:14px;margin-left:auto;white-space:nowrap}
.row .d{flex-basis:100%;color:var(--muted);font-size:14px}
footer{margin-top:56px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
.badge{color:var(--muted);font-size:12px;margin-left:8px;white-space:nowrap}.hero .badge{display:block;margin:0 0 10px}
.warn{color:var(--muted);font-size:12px;margin-left:8px}
/* 克制过渡：仅颜色类属性，120-250ms ease-out，无位移/缩放/弹跳 */
@view-transition{navigation:auto}
::view-transition-old(root){animation:rotd-vt-out .18s ease-out both}
::view-transition-new(root){animation:rotd-vt-in .18s ease-out both}
@keyframes rotd-vt-out{to{opacity:0}}
@keyframes rotd-vt-in{from{opacity:0}}
*,*::before,*::after{transition:background-color .22s ease-out,color .22s ease-out,border-color .22s ease-out}
nav a,.rss{transition:background-color .14s ease-out,color .14s ease-out,border-color .14s ease-out}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}@view-transition{navigation:none}}
`;


// 全站 WepSeed 复刻层（maintainer 2026-12-23 裁定：首页先行、同日扩至全部内页，不再 quiet 化；
// 参数取自 WepSeed Views.swift Home/Dock：浅底 0.975、New 68 heavy、头像 56+环+粉点、
// 黑 hero 323 高右图 432 渐变、三列卡 0.945 底圆角 16、毛玻璃 Dock。每页大标题+来源行+Dock。）
const WS_CSS = `
body.ws-page{background:#f9f9f9;color:#141414}
.ws-page{--bg:#f9f9f9;--panel:#f1f1f1;--panel2:#ececec;--line:rgba(0,0,0,.06);--text:#141414;--muted:#8a8a8a;--accent:#141414;--accent2:#141414;--desc:#555555;--active-bg:rgba(0,0,0,.07)}
.ws-page .wrap>h1{font-size:30px;font-weight:700;letter-spacing:-.5px}
.ws-page .date{color:#8a8a8a;margin:0 0 8px}
.ws-page .card{background:#f1f1f1;border:0;border-radius:16px;padding:25px}
.ws-page .rank{color:#8a8a8a}
.ws-page .row .meta,.ws-page .row .d{color:#8a8a8a}
.ws-page .badge,.ws-page .warn{color:#8a8a8a}
.ws-page .wrap{max-width:1056px;padding:0 54px 110px}
.ws-page a{color:#141414}
.ws-page .masthead{margin:0}
.ws-page .ws-new{font-size:68px;font-weight:800;letter-spacing:-2px;line-height:1.05;margin:62px 0 26px}
.ws-page .ws-feeds{display:grid;grid-template-columns:repeat(8,84px);gap:24px 28px;margin:0 0 44px -8px}
.ws-page .ws-feed{display:flex;flex-direction:column;align-items:center;gap:10px;font-size:12px;color:#141414;text-align:center}
.ws-page .ws-feed:hover{text-decoration:none}
.ws-page .ws-ring{position:relative;padding:5px;border:1.5px solid rgba(0,0,0,.8);border-radius:50%;line-height:0}
.ws-page .ws-feed.read{color:#8a8a8a}
.ws-page .ws-feed.read .ws-ring{border-color:rgba(0,0,0,.1)}
.ws-page .ws-avatar{width:56px;height:56px;border-radius:50%;background:#2b2b2b;color:#fff;display:flex;align-items:center;justify-content:center;font-size:22px;font-weight:700}
.ws-page .ws-dot{position:absolute;top:2px;right:2px;width:9px;height:9px;border-radius:50%;background:#ff2d55}
.ws-page section{margin-top:52px}
.ws-page .section-head h2{font-size:26px;font-weight:700;letter-spacing:-.5px}
.ws-page .kicker{color:#8a8a8a;letter-spacing:.5px}
.ws-page .section-note{color:#8a8a8a}
.ws-page .section-note a{color:#141414;text-decoration:underline}
.ws-page .hero{position:relative;background:#000;color:#fff;border:0;border-radius:20px;padding:0;height:323px;overflow:hidden}
.ws-page .ws-hero-img{position:absolute;top:0;right:0;width:432px;height:100%;object-fit:contain;padding:36px 36px 36px 0}
.ws-page .ws-hero-shade{position:absolute;inset:0;background:linear-gradient(90deg,#000 50%,rgba(0,0,0,0) 100%)}
.ws-page .ws-hero-body{position:relative;z-index:1;height:100%;display:flex;flex-direction:column;padding:40px;max-width:600px}
.ws-page .hero .src-line{color:#fff;opacity:.8;font-size:13px}
.ws-page .hero h1{font-size:34px;font-weight:700;line-height:1.25;letter-spacing:0;margin:auto 0 0}
.ws-page .hero h1 a{color:#fff}
.ws-page .hero .desc{font-size:14px;color:#fff;opacity:.65;margin:24px 0 0;line-height:1.6}
.ws-page .hero .stats{color:#fff;opacity:.8;font-size:13px;margin-top:16px;gap:16px}
.ws-page .hero .stats b{color:#fff}
.ws-page .hero .today-stars{color:#fff}
.ws-page .hero .warn{color:#fff;opacity:.7}
.ws-page .mag-grid{gap:26px}
.ws-page .top-grid{gap:26px;margin-top:26px}
.ws-page .mag-card{background:#f1f1f1;border:0;border-radius:16px;padding:25px;gap:12px;overflow:hidden}
.ws-page .mag-card:hover{background:#ececec}
.ws-page .mag-card.ws-img-card{padding:0}
.ws-page .ws-card-img{width:100%;height:198px;object-fit:contain;background:#e9e9e9;padding:28px;display:block}
.ws-page .ws-card-body{padding:25px;display:flex;flex-direction:column;gap:12px;flex:1}
.ws-page .src-line{color:#8a8a8a;font-size:12px}
.ws-page .mag-title{font-size:20px;font-weight:600;line-height:1.4}
.ws-page .mag-title a{color:#141414}
.ws-page .mag-title-en{color:#8a8a8a}
.ws-page .mag-summary{color:#8a8a8a;font-size:14px;line-height:1.75}
.ws-page .mag-meta{color:#8a8a8a;font-size:12px}
.ws-page .mag-meta a{color:#141414;text-decoration:underline}
.ws-page .row{background:#f1f1f1;border:0;border-radius:16px;padding:20px 25px}
.ws-page .row .name{color:#141414}
.ws-page .blog-tab{background:#f1f1f1;border-color:transparent;color:#8a8a8a}
.ws-page .blog-tab:hover{background:#ececec;color:#141414}
.ws-page .blog-tab.active{background:rgba(0,0,0,.07);color:#141414}
.ws-page footer{border-top:0;color:#8a8a8a}
.ws-page footer a{color:#141414;text-decoration:underline}
.ws-dock{position:fixed;left:50%;transform:translateX(-50%);bottom:24px;z-index:50;display:flex;gap:2px;padding:5px;border-radius:999px;background:rgba(249,249,249,.72);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4);box-shadow:0 5px 14px rgba(0,0,0,.12)}
.ws-dock a{font-size:13px;color:#141414;padding:0 17px;height:36px;display:flex;align-items:center;border-radius:999px}
.ws-dock a:hover{text-decoration:none;background:rgba(0,0,0,.05)}
.ws-dock a.active{font-weight:600;background:rgba(0,0,0,.07)}
@media(max-width:900px){.ws-page .wrap{padding:0 20px 110px}.ws-page .ws-feeds{grid-template-columns:repeat(5,1fr);margin-left:0}.ws-page .ws-hero-img{width:60%;opacity:.45}.ws-page .hero h1{font-size:28px}}
@media(max-width:560px){.ws-page .ws-new{font-size:52px;margin-top:40px}.ws-page .ws-feeds{grid-template-columns:repeat(4,1fr)}.ws-page .hero{height:auto;min-height:323px}.ws-page .ws-hero-body{padding:28px}}
`;

// WepSeed 来源头像行 + 毛玻璃 Dock：全站每页同一入口层（prefix 回站点根）
function feedsHtml(prefix) {
  const feeds = [
    ['T', 'Trending', `${prefix}index.html#today`, true], ['C', 'Claude', `${prefix}blog/claude/index.html`, true],
    ['C', 'ChatGPT', `${prefix}blog/chatgpt/index.html`, true], ['D', 'DeepSeek', `${prefix}blog/deepseek/index.html`, true],
    ['D', 'DeepMind', `${prefix}blog/deepmind/index.html`, true], ['Q', 'Qwen', `${prefix}blog/qwen/index.html`, true],
    ['S', 'Skills', `${prefix}skills/index.html`, true], ['P', 'Papers', `${prefix}papers/index.html`, true],
    ['历', '历史爆款', `${prefix}index.html#history`, false], ['往', '往期归档', `${prefix}archive.html`, false],
  ];
  return `<nav class="ws-feeds" aria-label="本期来源">${feeds.map(([initial, label, href, unread]) =>
    `<a class="ws-feed${unread ? '' : ' read'}" href="${href}"><span class="ws-ring"><span class="ws-avatar" aria-hidden="true">${initial}</span>${unread ? '<span class="ws-dot" aria-hidden="true"></span>' : ''}</span><span>${label}</span></a>`).join('')}</nav>`;
}
function dockHtml(prefix, active) {
  const item = (key, label, href, title) =>
    `<a${key === active ? ' class="active"' : ''} href="${href}" title="${title}">${label}</a>`;
  return `<nav class="ws-dock" aria-label="主导航">${item('new', 'New', `${prefix}index.html#today`, '今日精选')}${item('me', 'ME', `${prefix}archive.html`, '往期归档')}${item('explore', 'Explore', `${prefix}blog/index.html`, 'Blog 双语对照')}${item('set', 'Set', `${prefix}index.html#history`, '历史爆款榜')}</nav>`;
}
function page(title, body, prefix = '', opts = {}) {
  return `<!DOCTYPE html>
<html lang="${esc(config.site.language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.site.title)}</title>
<meta name="description" content="${esc(config.site.subtitle)}">
<link rel="alternate" type="application/rss+xml" title="${esc(config.site.title)} RSS" href="${prefix}feed.xml">
<script>try{var t=localStorage.getItem('rotd-theme')||localStorage.getItem('deliverable-theme');if(t)document.documentElement.setAttribute('data-theme',t==='light'?'light':'dark')}catch(e){}</script>
<style>${CSS}${WS_CSS}</style></head><body class="ws-page"><div class="wrap">
${opts.home ? '' : `<div class="masthead"><h1 class="ws-new">${esc(opts.mast ?? 'Explore')}</h1>${feedsHtml(prefix)}</div>`}
${body}
<footer>由 GitHub Actions 自动生成（workflow v3 启用后每小时查 Blog 新文章，今日精选同日复用）· 今日精选来自 GitHub Trending 日榜真实日增量，历史爆款榜为终身评分 · 算法见仓库 README · 生成于 ${now.toISOString()}<br><a href="${prefix}index.html">今日精选</a> · <a href="${prefix}skills/index.html">Skills</a> · <a href="${prefix}papers/index.html">Papers</a> · <a href="${prefix}blog/index.html">Blog 双语对照</a> · <a href="${prefix}archive.html">往期归档</a> · <a href="${prefix}feed.xml">RSS 订阅</a></footer>
</div>${dockHtml(prefix, opts.dock ?? (opts.home ? 'new' : 'explore'))}<script>(function(){var r=document.documentElement;function set(t){r.setAttribute('data-theme',t);
var bd=document.getElementById('th-dark'),bl=document.getElementById('th-light');if(bd)bd.setAttribute('aria-pressed',t==='dark');
if(bl)bl.setAttribute('aria-pressed',t==='light');
try{localStorage.setItem('rotd-theme',t)}catch(e){}}
if(bd)bd.onclick=function(){set('dark')};
if(bl)bl.onclick=function(){set('light')};
var t='dark';try{t=localStorage.getItem('rotd-theme')||localStorage.getItem('deliverable-theme')||'dark'}catch(e){}
set(t==='light'?'light':'dark');})();</script></body></html>`;
}

function langHtml(r) {
  return r.language ? `<span>${esc(r.language)}</span>` : '';
}

function anomalyHtml(r) {
  return (r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS)
    ? '<span class="warn">异常量级 · 需人工核验</span>' : '';
}

// 刊头 + 来源行：杂志节奏的入口层，只做导航与层级，不承载数据口径
function mastheadHtml() {
  // WepSeed Home 复刻：68 heavy「New」+ 来源头像行（56 圆头像+环+粉色未读点，8 列网格）
  return `<div class="masthead">
<h1 class="ws-new">New</h1>
${feedsHtml('')}
</div>`;
}

function todayHeroHtml() {
  if (fallback || !todayTop.length) {
    return `<section id="today"><div class="section-head"><p class="kicker">GITHUB TRENDING · ${today}</p><h2>今日精选</h2></div>
<article class="hero"><div class="ws-hero-shade"></div><div class="ws-hero-body"><p class="src-line">示例数据 · Trending 与快照均暂不可用</p>
<h1>今日精选暂不可用</h1>
<p class="desc">今日真实日增量数据源暂时不可用，未编造精选结果。请稍后刷新，或查看下方历史爆款榜。</p></div></article></section>`;
  }
  const [first, ...rest] = todayTop;
  const sourceNote = todaySource === 'snapshot'
    ? '数据源：自建快照差值（Trending 暂不可用时顶替）'
    : '数据源：GitHub Trending 日榜「stars today」真实当日增量';
  const card = (r, i) => `<article class="mag-card ws-img-card">
<img class="ws-card-img" src="https://github.com/${esc(r.owner)}.png?size=600" alt="" loading="lazy">
<div class="ws-card-body">
<p class="src-line">${esc(r.owner)} · #${i + 1} · 今日 +${fmtFull(r.todayStars)} stars</p>
<h3 class="mag-title"><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomalyHtml(r)}</h3>
<p class="mag-summary">${esc(r.description || '（该仓库未填写描述）')}</p>
<p class="mag-meta">总 stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license ? ` · ${esc(r.license)}` : ''}</p>
</div>
</article>`;
  return `
<section id="today" style="margin-top:18px" aria-label="今日精选 · 前三">
<article class="hero">
<img class="ws-hero-img" src="https://github.com/${esc(first.owner)}.png?size=864" alt="">
<div class="ws-hero-shade"></div>
<div class="ws-hero-body">
<p class="src-line">${esc(first.owner)}&nbsp;&nbsp;&nbsp;&nbsp;今日 +${fmtFull(first.todayStars)} stars · #1</p>
<h1><a href="${esc(first.htmlUrl)}">${esc(first.fullName)}</a>${anomalyHtml(first)}</h1>
<p class="desc">${esc(first.description || '（该仓库未填写描述）')}</p>
<div class="stats">
<span>总 stars <b>${fmt(first.stars)}</b></span><span>forks <b>${fmt(first.forks)}</b></span>
${langHtml(first)}${first.license ? `<span>${esc(first.license)}</span>` : ''}
<span><a href="${esc(first.htmlUrl)}" style="color:#fff;text-decoration:underline">在 GitHub 查看 →</a></span>
</div>
</div>
</article>
<div class="top-grid">${rest.map((r, i) => card(r, i + 1)).join('')}</div>
<p class="section-note" style="margin-top:14px">${sourceNote}；按今日新增 stars 排序，有描述为门槛，license 仅作优先项。近 ${config.historyExcludeDays} 天进过前三的不重复入选。</p></section>`;
}

function historicalRowHtml(r, i) {
  const anomaly = r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS;
  return `<div class="row"><span class="rank">#${i}</span>
<a class="name" href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomaly ? '<span class="warn">异常量级 · 需人工核验</span>' : ''}
<span class="meta">stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license && r.license !== 'NOASSERTION' ? ` · ${esc(r.license)}` : ''} · 终身评分 ${r.score}${r.todayStars ? ` · 今日 +${fmtFull(r.todayStars)}` : ''}</span>
<span class="d">${esc(r.description || '')}${r.velocity != null ? `（终身平均增速约 ${r.velocity} stars/天）` : ''}</span></div>`;
}

function skillsRowHtml(r, i) {
  const topics = (r.topics ?? []).slice(0, 5);
  return historicalRowHtml(r, i).replace('</span></div>',
    `${topics.length ? `<span class="chips" style="display:block;margin:6px 0 0">${topics.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</span>` : ''}</span></div>`);
}

const SKILLS_NOTE = `口径：候选池单独查询 agent skills 相关仓库（topic:agent-skills / claude-skills + 关键词 "agent skills" / "claude skills"，近 ${config.skills?.activeDays ?? 90} 天活跃、有描述、stars ≥ ${config.skills?.minStars ?? 10}），按与历史爆款榜相同的终身评分排序（满分 100）。日增量来自自建快照差值，积累一天后显示；近 ${config.historyExcludeDays} 天进过前十的不重复入选，榜单每日轮换。stars ≥ 25 万打异常量级标记，请人工核验。`;

function skillsHomeSection() {
  if (!skillsTop.length) return '';
  const card = (r, i) => `<article class="mag-card ws-img-card">
<img class="ws-card-img" src="https://github.com/${esc(r.owner)}.png?size=600" alt="" loading="lazy">
<div class="ws-card-body">
<p class="src-line">${esc(r.owner)} · #${i + 1}${r.todayStars ? ` · 今日 +${fmtFull(r.todayStars)} stars` : ''}</p>
<h3 class="mag-title"><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomalyHtml(r)}</h3>
<p class="mag-summary">${esc(r.description || '')}</p>
<p class="mag-meta">stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license && r.license !== 'NOASSERTION' ? ` · ${esc(r.license)}` : ''} · 终身评分 ${r.score}</p>
</div>
</article>`;
  return `
<section id="skills"><div class="section-head"><p class="kicker">AGENT SKILLS</p><h2>Skills · 今日前三</h2>
<p class="section-note">正在流行的 agent skills，每日前十见 <a href="skills/index.html">Skills 页</a>（RSS：<a href="skills.xml">skills.xml</a>）。</p></div>
<div class="mag-grid">${skillsTop.slice(0, 3).map(card).join('')}</div>
</section>`;
}

function skillsPageBody() {
  const head = `<p class="date">${today} · SKILLS</p><h1 style="margin:0 0 14px">Skills 榜</h1>
<p class="section-note">${SKILLS_NOTE}</p>`;
  if (!skillsTop.length) {
    return head + '<p style="color:var(--muted)">今日 Skills 数据暂时不可用，未编造榜单。请稍后刷新。</p>';
  }
  return head + skillsTop.map((r, i) => skillsRowHtml(r, i + 1)).join('')
    + `<p class="section-note" style="margin-top:14px">订阅：<a href="../skills.xml">Skills RSS</a>，每日一条前十汇总。</p>`;
}

function skillsFeedXml() {
  const entries = [...history].filter((h) => h.skillsTop?.length).reverse();
  if (skillsTop.length && !entries.some((h) => h.date === today)) {
    entries.unshift({ date: today, skillsTop });
  }
  const items = entries.map((h) => {
    const first = h.skillsTop[0];
    const lines = h.skillsTop.map((r, i) =>
      `#${i + 1} ${r.fullName}（终身评分 ${r.score} · stars ${fmt(r.stars)}${r.todayStars ? ` · 今日 +${fmtFull(r.todayStars)}` : ''}${r.language ? ' · ' + r.language : ''}${r.license && r.license !== 'NOASSERTION' ? ' · ' + r.license : ''}）${r.description || ''} ${r.htmlUrl}`);
    return `  <item>
    <title>${esc(h.date)} Skills 前十 · ${esc(first.fullName)} 等</title>
    <link>${esc((config.site.url || '') + 'skills/')}</link>
    <guid isPermaLink="false">rotd-${esc(h.date)}-skills</guid>
    <pubDate>${new Date(h.date + 'T01:00:00Z').toUTCString()}</pubDate>
    <description>${esc(lines.join('\n'))}</description>
  </item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Skills · ${esc(config.site.title)}</title>
  <link>${esc((config.site.url || 'https://github.com/') + 'skills/')}</link>
  <description>每日流行的 agent skills 前十（终身评分口径）</description>
  <language>${esc(config.site.language)}</language>
  <lastBuildDate>${now.toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}

// Blog 双语对照（多厂商，失败不拖垮主站）
let blogArticles = { vendors: [], articles: [] };
try { blogArticles = await runBlog(config); }
catch (e) { console.warn('blog 生成失败，主站继续：', e.message); }

const indexBody = mastheadHtml() + todayHeroHtml() + blogHomeSection(blogArticles, esc) + skillsHomeSection() + papersHomeSection(papersTop, esc, fmtFull) + `
<section id="history"><div class="section-head"><p class="kicker">ALL-TIME · 行式对照表</p><h2>历史爆款榜</h2>
<p class="section-note">终身评分口径：增长速度（stars ÷ 仓库年龄，即终身平均增速）35 + star 总量 20 + 近期活跃 15 + fork 10 + topics 10 + license 5 + 描述 5，满分 100。它代表「历史上爆过、经社区长期验证」的项目，<b>不是今日热度</b>；今日正在涨的看上方今日精选。stars ≥ 25 万的异常量级仓库会打标记，请人工核验。</p></div>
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
<span class="meta">stars ${fmt(h.repo.stars)} · 终身评分 ${h.repo.score}</span><span class="d">${esc(h.repo.description || '')}</span></div>`;
  }).join('') || '<p style="color:var(--muted)">暂无归档。</p>');

// ---------- RSS 2.0：每日一条 = 今日精选前三汇总 ----------
function feedXml() {
  const items = [...history].reverse().map((h) => {
    if (h.todayTop?.length) {
      const first = h.todayTop[0];
      const lines = h.todayTop.map((r, i) =>
        `#${i + 1} ${r.fullName}${(r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS) ? '【异常量级 · 需人工核验】' : ''}（今日 +${fmtFull(r.todayStars)} stars · 总 ★ ${fmt(r.stars)}${r.language ? ' · ' + r.language : ''}${r.license ? ' · ' + r.license : ''}）${r.description || ''} ${r.htmlUrl}`);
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
await mkdir(join(ROOT, 'dist/skills'), { recursive: true });
await mkdir(join(ROOT, 'dist/papers'), { recursive: true });
await writeFile(join(ROOT, 'dist/index.html'), page(todayTop[0]?.fullName ?? '今日精选', indexBody, '', { home: true }));
await writeFile(join(ROOT, 'dist/archive.html'), page('往期归档', archiveBody, '', { mast: 'ME', dock: 'me' }));
await writeFile(join(ROOT, 'dist/skills/index.html'), page('Skills 榜', skillsPageBody(), '../', { mast: 'Skills', dock: 'explore' }));
await writeFile(join(ROOT, 'dist/skills.xml'), skillsFeedXml());
await writeFile(join(ROOT, 'dist/papers/index.html'), page('Papers 文献推荐', papersPageBody(papersTop, papersNote, today, esc, fmtFull), '../', { mast: 'Papers', dock: 'explore' }));
await writeFile(join(ROOT, 'dist/papers.xml'), papersFeedXml(history, papersTop, today, config, esc, fmtFull, now));
await writeFile(join(ROOT, 'dist/feed.xml'), feedXml());
await writeFile(join(ROOT, 'dist/data.json'), JSON.stringify(
  { generatedAt: now.toISOString(), date: today, fallback, todaySource, todayTop, historicalBoard, skillsTop, skillsSource, papersTop, papersSource, papersNote, crossCheck, historyCount: history.length }, null, 2) + '\n');
await writeFile(join(ROOT, 'dist/404.html'), page('404',
  '<p class="date">404</p><h1>页面不存在</h1><p><a href="index.html">回到今日精选 →</a></p>', '', { mast: 'Set', dock: 'set' }));
console.log(`dist 生成完成：index / archive / skills / skills.xml / papers / papers.xml / feed.xml / data.json / 404（fallback=${fallback}，todaySource=${todaySource}，skills=${skillsTop.length} 条/${skillsSource}，papers=${papersTop.length} 条/${papersSource}，history=${history.length} 条）`);
