// Repository Of The Day — zero-dependency generator v2 (Node 20+, built-in fetch/fs only)
//
// Two standards, never impersonating each other:
// A) Today's picks, REPOSITORY OF THE DAY (top three) — real daily growth.
//    Source priority:
//    1. GitHub Trending daily board https://github.com/trending?since=daily
//       The page carries its own "N stars today", the real same-day growth; regex-parsed, degrades on failure.
//    2. Self-built snapshot diffs: daily stars/forks snapshots of the candidate pool + Trending repos
//       merge into data/history.json entry.snapshots (no new file;
//       the existing workflow only recommits history.json, zero user action);
//       from day two, diffs compute daily growth, cross-checking Trending / substituting when it fails.
//    3. Both failing -> fallback, explicitly labeled; no history written, no fabricated data.
//    Ranking: today's new stars first; quality bar = has a description, not on the exclusion list;
//    license is only a tie-break preference at equal growth, never a hard gate. Repos in the top three within the last historyExcludeDays days
//    are excluded (no same project topping consecutive days; relaxed automatically when fewer than 3 candidates).
// B) Historical hits board — lifetime score (full marks = sum of config.weights, default 100):
//    velocity 35  stars/repo age (days), i.e. lifetime average growth, log-scaled, capped at 2,000/day
//    stars 20 / forks 10  log-scaled, capped at 500k / 50k
//    recency 15 / license 5 / description 5 / topics 10
//    It means "blew up historically and stood the test of time", not today's heat; page copy says so explicitly.
//    Anomalous magnitude (stars >= 250k, only single-digit repos worldwide) is not deleted or down-weighted into invisibility,
//    but flagged as anomalous/needs manual verification: the log cap already bounds its score farming;
//    credibility is left to the reader (rationale in README).
// C) Skills board (standalone tab, daily top ten) — same lifetime-score ranking as the historical board;
//    its candidate pool queries agent-skills repos separately (topic:agent-skills /
//    claude-skills + keywords "agent skills" / "claude skills",
//    active within config.skills.activeDays days). Daily growth comes from self-built snapshot diffs
//    (entry.skillsSnapshots; numbers from day two, day one shows score only, no fabricated growth).
//    Repos in the Skills top ten within the last historyExcludeDays days are excluded (same as the main board;
//    relaxed when candidates run short), keeping the board rotating and surfacing new skills.
// D) Papers recommendations (standalone tab, daily top five) — see scripts/papers.mjs:
//    recent arXiv papers in four categories + Semantic Scholar citation signals (velocity from self-built
//    daily snapshot diffs, entry.papersSnapshots), topic hits on the public-attention surface,
//    author implementation code as bonus only; surveys/clickbait/duplicates excluded, anomalies flagged.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBlog, blogHomeSection } from './blog.mjs';
import { searchBoxHtml, centerActiveNavScript } from './search-box.mjs';
import { fetchPapersBoard, papersHomeSection, papersPageBody, papersFeedXml, papersRowHtml } from './papers.mjs';
import { fetchLinuxdoBoard, linuxdoHomeSection, linuxdoFeedItems } from './linuxdo.mjs';
import { fetchCatalogBoard, catalogHomeSection, catalogFeedItems } from './catalog-feed.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 86_400_000;
const now = new Date();
const today = now.toISOString().slice(0, 10); // UTC date
const TOP_N = 3;
const ANOMALY_STARS = 250_000;

const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
let history = [];
try { history = JSON.parse(await readFile(join(ROOT, 'data/history.json'), 'utf8')); } catch { history = []; }
if (!Array.isArray(history)) history = [];

const W = config.weights;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const logScale = (v, cap) => clamp01(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + cap));
const cleanText = (s) => String(s ?? '').replace(/<!\[CDATA\[/gi, '').replace(/\]\](?:>|&gt;|&#62;|&#x3e;)/gi, '').replace(/&lt;!\[CDATA\[/gi, '').replace(/\s+/g, ' ').trim();
const esc = (s) => cleanText(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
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

// ---------- historical hits board: lifetime score ----------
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

// ---------- today's picks: Trending daily-board parsing ----------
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
  if (out.length < TOP_N) throw new Error(`Trending parsing yielded only ${out.length} items; page structure may have changed`);
  return out;
}

// ---------- today's picks: snapshot diffs (cross-check / fallback substitute) ----------
// Historical snapshots merge into history entry.snapshots: { "owner/repo": {stars, forks} }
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

// ---------- Skills board: separate candidate pool + same lifetime score ----------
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
  // Manual inclusions: repos named in config.skills.manualInclude must enter the catalog data source;
  // queried precisely by repo: and merged into the candidate pool, bypassing the activity window and star bar; the reason travels with the item.
  const manual = new Map((cfg.manualInclude ?? []).map((m) => [m.repo.toLowerCase(), m.reason ?? '人工纳入']));
  for (const repo of manual.keys()) queries.push(`repo:${repo}`);
  const byName = new Map();
  let failures = 0;
  for (const q of queries) {
    try {
      for (const r of await search(q, cfg.perQuery ?? 30)) {
        if (!byName.has(r.full_name)) byName.set(r.full_name, r);
      }
    } catch (e) { failures++; console.warn('Skills query failed:', e.message); }
  }
  const ranked = [...byName.values()]
    .filter((r) => manual.has(r.full_name.toLowerCase())
      || (!r.fork && !r.archived && r.description
        && (r.stargazers_count ?? 0) >= (cfg.minStars ?? 10)
        && !isExcluded(r.full_name) && isSkillRepo(r)))
    .map((r) => {
      const s = snapshot(r, scoreRepo(r));
      const reason = manual.get(r.full_name.toLowerCase());
      return reason ? { ...s, manualInclude: true, manualReason: reason } : s;
    })
    .sort((a, b) => b.score - a.score);
  console.log(`Skills candidate pool: ${byName.size} repos, ${ranked.length} relevant and qualifying (${failures} query routes failed)`);
  if (!ranked.length) return { top: [], snapshots: {}, source: 'fallback' };

  const snapshots = {};
  for (const r of ranked.slice(0, 50)) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };

  // Daily growth: diff against the latest skillsSnapshots, normalized per day; null with no snapshot on day one
  const prev = [...history].filter((h) => h.date < today && h.skillsSnapshots)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const deltaOf = (r) => {
    const old = prev?.skillsSnapshots?.[r.fullName];
    if (!old || r.stars == null || old.stars == null) return null;
    const days = Math.max(1, Math.round((new Date(today) - new Date(prev.date)) / DAY));
    const d = Math.round((r.stars - old.stars) / days);
    return d > 0 ? d : null;
  };

  // No repeats of Skills top-ten entries from the last historyExcludeDays days (same as the main board); relaxed when short
  const topCount = cfg.topCount ?? 10;
  const recent = new Set(
    history.filter((h) => h.date < today && (now - new Date(h.date)) / DAY < config.historyExcludeDays)
      .flatMap((h) => (h.skillsTop ?? []).map((r) => r.fullName.toLowerCase())),
  );
  let picked = ranked.filter((r) => !recent.has(r.fullName.toLowerCase()));
  if (picked.length < topCount) picked = ranked;
  const top = picked.slice(0, topCount).map((r) => ({ ...r, todayStars: deltaOf(r) }));
  console.log(`Skills top ${top.length}: ` + top.map((r) => `${r.fullName} (score ${r.score})`).join(' / '));
  const catalog = ranked.slice(0, 100).map((r) => ({ ...r, todayStars: deltaOf(r) }));
  for (const r of ranked) {
    if (r.manualInclude && !catalog.some((c) => c.fullName === r.fullName)) {
      catalog.push({ ...r, todayStars: deltaOf(r) });
    }
  }
  return { top, catalog, snapshots, source: 'search-score' };
}

// ---------- main flow ----------
let fallback = false;
let todayTop = [];        // today's picks, top three
let todaySource = null;   // 'trending' | 'snapshot' | 'fallback'
let historicalBoard = []; // historical hits board (lifetime score)
let crossCheck = null;    // snapshot-diff vs Trending comparison note
let skillsTop = [];       // Skills board top ten
let skillsCatalog = [];   // Skills browse catalog (up to 100 candidates)
let skillsSource = null;  // 'search-score' | 'fallback' | 'disabled'
let skillsSnapshots = {};
let skillsComputed = false;
let papersTop = [];       // Papers recommendations top five
let papersCatalog = [];   // Papers browse catalog (up to 100 candidates)
let papersSource = null;  // 'arxiv+s2' | 'fallback' | 'disabled'
let papersSnapshots = {};
let papersNote = null;    // data-source degradation note (shown on page)
let papersComputed = false;

const existingToday = history.find((h) => h.date === today);

// Old entries keep only board snapshots; the bulky full candidate catalogs (skillsCatalog / papersCatalog) roll off to stop history.json bloating.
// Must live at module top level: the main flow and the three incremental write-backs below all call it.
function pruneOldCatalogs() {
  for (const h of history) if (h.date !== today) { delete h.skillsCatalog; delete h.papersCatalog; }
}

if (existingToday?.todayTop?.length) {
  // Same-day reruns reuse, so the picks do not change mid-day
  todayTop = existingToday.todayTop;
  todaySource = existingToday.todaySource ?? 'trending';
  historicalBoard = existingToday.historicalBoard ?? [existingToday.repo, ...(existingToday.candidates ?? [])].filter(Boolean);
  if (existingToday.skillsTop?.length) {
    skillsTop = existingToday.skillsTop;
    skillsCatalog = existingToday.skillsCatalog ?? [];
    skillsSource = existingToday.skillsSource ?? 'search-score';
    skillsSnapshots = existingToday.skillsSnapshots ?? {};
    // Generated today but a manually included Skill is not yet flagged in the catalog: do not reuse; refresh the catalog via the incremental path below
    // (same standard as Papers manual inclusions; the published top ten does not change people, only manual flags are added)
    const manualSkills = config.skills?.manualInclude ?? [];
    const manualMissing = manualSkills.some((m) =>
      !skillsCatalog.some((r) => r.fullName?.toLowerCase() === String(m.repo).toLowerCase() && r.manualInclude));
    skillsComputed = !manualMissing;
    if (manualMissing) console.log('manually included Skill not flagged in today\'s catalog; refreshing catalog via incremental recompute');
  }
  if (existingToday.papersTop?.length) {
    papersTop = existingToday.papersTop;
    papersCatalog = existingToday.papersCatalog ?? [];
    papersSource = existingToday.papersSource ?? 'arxiv+s2';
    papersSnapshots = existingToday.papersSnapshots ?? {};
    papersNote = existingToday.papersNote ?? null;
    // Generated today but a manually included paper is not yet on the board: do not reuse; refresh Papers via the incremental path below
    const activeManual = (config.papers?.manualInclude ?? []).filter((m) =>
      m?.arxivId && (!m.expiresOn || m.expiresOn >= today));
    const manualMissing = activeManual.some((m) =>
      !papersTop.some((p) => p.arxivId === String(m.arxivId)));
    papersComputed = !manualMissing;
    if (manualMissing) console.log('manually included paper not in today\'s Papers; refreshing via incremental recompute');
  }
  console.log(`reusing today's selected top three: ${todayTop.map((r) => r.fullName).join(', ')}`);
} else {
  // 1) Historical-board candidate pool (multi-route Search API queries)
  const byName = new Map();
  const errors = [];
  for (const q of buildQueries()) {
    try {
      for (const r of await search(q)) if (!byName.has(r.full_name)) byName.set(r.full_name, r);
    } catch (e) { errors.push(e.message); console.warn('query failed:', e.message); }
  }
  console.log(`historical-board candidate pool: ${byName.size} repos (${errors.length} query routes failed)`);

  const rankedAll = [...byName.values()]
    .filter((r) => !r.fork && !r.archived && !isExcluded(r.full_name))
    .map((r) => snapshot(r, scoreRepo(r)))
    .sort((a, b) => b.score - a.score);

  if (rankedAll.length) {
    historicalBoard = rankedAll.slice(0, 1 + config.candidateCount);
  } else if (existingToday) {
    // Legacy same-day entry (v1): its winner+candidates are the historical board
    historicalBoard = [existingToday.repo, ...(existingToday.candidates ?? [])].filter(Boolean);
    console.warn('Search API returned nothing; historical board reuses today\'s existing entry');
  }

  // 2) Today's picks: Trending first
  let trending = [];
  try {
    trending = await fetchTrending();
    console.log(`Trending daily board parsed: ${trending.length} items`);
  } catch (e) { console.warn('Trending fetch failed:', e.message); }

  // Today's snapshot (candidate-pool top 50 + all of Trending), merged into the history entry
  const snapshots = {};
  for (const r of rankedAll.slice(0, 50)) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };
  for (const r of trending) snapshots[r.fullName] = { stars: r.stars, forks: r.forks };

  // Snapshot diffs: cross-check Trending, or substitute when it fails
  const deltas = snapshotDeltas(snapshots);
  if (trending.length && deltas.length) {
    const dMap = new Map(deltas.map((d) => [d.fullName.toLowerCase(), d.todayStars]));
    const compared = trending.filter((r) => dMap.has(r.fullName.toLowerCase()));
    crossCheck = compared.length
      ? `快照差值对照 ${compared.length} 个仓库：` + compared.slice(0, 3)
        .map((r) => `${r.fullName} Trending +${fmtFull(r.todayStars)} / 快照 +${fmtFull(dMap.get(r.fullName.toLowerCase()))}`).join('；')
      : null;
  }

  // Exclude top-three entries from the last N days (no consecutive-day topping); relaxed when fewer than 3
  const recentTop = new Set(
    history.filter((h) => h.date < today && (now - new Date(h.date)) / DAY < config.historyExcludeDays)
      .flatMap((h) => (h.todayTop ?? []).map((r) => r.fullName.toLowerCase())),
  );
  const pickTop = (list) => {
    const eligible = list.filter((r) => r.description && !isExcluded(r.fullName));
    let picked = eligible.filter((r) => !recentTop.has(r.fullName.toLowerCase()));
    if (picked.length < TOP_N) picked = eligible; // relax the no-repeat rule to guarantee a top three
    return picked
      .sort((a, b) => (b.todayStars - a.todayStars)
        || ((b.license ? 1 : 0) - (a.license ? 1 : 0))
        || ((b.stars ?? 0) - (a.stars ?? 0)))
      .slice(0, TOP_N);
  };

  if (trending.length) {
    // Backfill license for leading candidates (tie-break preference + page display); failure does not block
    const sorted = [...trending].sort((a, b) => b.todayStars - a.todayStars);
    await Promise.all(sorted.slice(0, 8).map(async (r) => { r.license = await fetchLicense(r.fullName); }));
    todayTop = pickTop(trending);
    todaySource = 'trending';
  }
  if (todayTop.length < TOP_N && deltas.length) {
    // Trending failed/short: snapshot diffs substitute, metadata backfilled from the candidate pool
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

  // Skills board (separate candidate pool; failure does not take down the main board)
  try {
    const sk = await fetchSkillsBoard();
    skillsTop = sk.top; skillsCatalog = sk.catalog ?? sk.top; skillsSource = sk.source; skillsSnapshots = sk.snapshots;
  } catch (e) { skillsSource = 'fallback'; console.warn('Skills board generation failed:', e.message); }
  skillsComputed = true;

  // Papers recommendations (separate candidate pool; failure does not take down the main board)
  try {
    const citedByTexts = [...todayTop, ...skillsTop].map((r) => `${r.fullName ?? ''} ${r.description ?? ''}`);
    const pp = await fetchPapersBoard(config, history, today, citedByTexts);
    papersTop = pp.top; papersCatalog = pp.catalog ?? pp.top; papersSource = pp.source; papersSnapshots = pp.snapshots; papersNote = pp.note;
  } catch (e) { papersSource = 'fallback'; console.warn('Papers generation failed:', e.message); }
  papersComputed = true;

  if (todayTop.length === 0) {
    fallback = true;
    todaySource = 'fallback';
    console.warn('all today\'s-picks data sources failed; using fallback labeling (history not written)');
  } else {
    const entry = {
      date: today,
      todayTop, todaySource,
      // repo stays today's No. 1, compatible with legacy archive/reader logic
      repo: { ...todayTop[0], score: todayTop[0].todayStars },
      historicalBoard,
      candidates: historicalBoard.slice(1),
      snapshots,
      skillsTop, skillsCatalog, skillsSource, skillsSnapshots,
      papersTop, papersCatalog, papersSource, papersSnapshots, papersNote,
    };
    if (existingToday) Object.assign(existingToday, entry);
    else history.push(entry);
    history.sort((a, b) => a.date.localeCompare(b.date));
    pruneOldCatalogs(); await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`today's picks top three (${todaySource}): ` + todayTop.map((r) => `${r.fullName} +${fmtFull(r.todayStars)}`).join(' / '));
    if (crossCheck) console.log(crossCheck);
  }
}

// Today's entry exists but has no Skills data yet (feature launch day): compute and write back incrementally, main board untouched
if (!skillsComputed && config.skills?.enabled !== false) {
  try {
    const sk = await fetchSkillsBoard();
    skillsCatalog = sk.catalog ?? sk.top; skillsSource = sk.source; skillsSnapshots = sk.snapshots;
    if (existingToday?.skillsTop?.length) {
      // The published top ten does not change people: only add manual flags to included items in it; refresh the whole catalog
      const manual = new Map((config.skills?.manualInclude ?? []).map((m) => [String(m.repo).toLowerCase(), m.reason ?? '人工纳入']));
      skillsTop = existingToday.skillsTop.map((r) => {
        const reason = manual.get(r.fullName?.toLowerCase());
        return reason ? { ...r, manualInclude: true, manualReason: reason } : r;
      });
      existingToday.skillsTop = skillsTop;
    } else {
      skillsTop = sk.top;
    }
    if (existingToday) {
      if (!existingToday.skillsTop?.length) existingToday.skillsTop = skillsTop;
      existingToday.skillsCatalog = skillsCatalog;
      existingToday.skillsSource = skillsSource;
      existingToday.skillsSnapshots = skillsSnapshots;
      pruneOldCatalogs(); await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
      console.log('Skills data written incrementally into today\'s history entry');
    }
  } catch (e) { skillsSource = 'fallback'; console.warn('Skills board generation failed:', e.message); }
  skillsComputed = true;
}

// P1: when an old history entry lacks the full Skills catalog, refetch the candidate pool and write it back; the published top ten is unchanged
if (existingToday && config.skills?.enabled !== false && !skillsCatalog.length) {
  try {
    const sk = await fetchSkillsBoard();
    skillsCatalog = sk.catalog ?? sk.top ?? [];
    skillsSnapshots = existingToday.skillsSnapshots ?? sk.snapshots ?? {};
    if (!existingToday.skillsTop?.length) {
      skillsTop = sk.top;
      existingToday.skillsTop = skillsTop;
      existingToday.skillsSource = sk.source;
    }
    existingToday.skillsCatalog = skillsCatalog;
    existingToday.skillsSnapshots = skillsSnapshots;
    pruneOldCatalogs(); await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`Skills browse catalog backfilled: ${skillsCatalog.length} candidates`);
  } catch (e) { console.warn('Skills browse catalog backfill failed:', e.message); }
}

// Today's entry exists but has no Papers data yet (feature launch day): compute and write back incrementally, main board untouched
if (!papersComputed && config.papers?.enabled !== false) {
  try {
    const citedByTexts = [...todayTop, ...skillsTop].map((r) => `${r.fullName ?? ''} ${r.description ?? ''}`);
    const pp = await fetchPapersBoard(config, history, today, citedByTexts);
    if (pp.top.length || !papersTop.length) {
      papersTop = pp.top; papersCatalog = pp.catalog ?? pp.top; papersSource = pp.source; papersSnapshots = pp.snapshots; papersNote = pp.note;
    }
    if (existingToday) {
      if (!existingToday.papersTop?.length) existingToday.papersTop = papersTop;
      existingToday.papersCatalog = papersCatalog;
      existingToday.papersSource = papersSource;
      existingToday.papersSnapshots = papersSnapshots;
      existingToday.papersNote = papersNote;
      pruneOldCatalogs(); await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
      console.log('Papers data written incrementally into today\'s history entry');
    }
  } catch (e) { papersSource = 'fallback'; console.warn('Papers generation failed:', e.message); }
  papersComputed = true;
}

// P1: when an old history entry lacks the full Papers catalog, refetch the candidate pool and write it back; the published top five is unchanged
if (existingToday && config.papers?.enabled !== false && !papersCatalog.length) {
  try {
    const citedByTexts = [...todayTop, ...skillsTop].map((r) => `${r.fullName ?? ''} ${r.description ?? ''}`);
    const pp = await fetchPapersBoard(config, history, today, citedByTexts);
    papersCatalog = pp.catalog ?? pp.top ?? [];
    papersSnapshots = existingToday.papersSnapshots ?? pp.snapshots ?? {};
    papersNote = pp.note ?? papersNote;
    if (!existingToday.papersTop?.length) {
      papersTop = pp.top;
      existingToday.papersTop = papersTop;
      existingToday.papersSource = pp.source;
    }
    existingToday.papersCatalog = papersCatalog;
    existingToday.papersSnapshots = papersSnapshots;
    existingToday.papersNote = papersNote;
    pruneOldCatalogs(); await writeFile(join(ROOT, 'data/history.json'), JSON.stringify(history, null, 2) + '\n');
    console.log(`Papers browse catalog backfilled: ${papersCatalog.length} candidates`);
  } catch (e) { console.warn('Papers browse catalog backfill failed:', e.message); }
}

// ---------- HTML ----------
const CSS = `
:root{--ink:#141414;--paper:#f9f9f9;--block:#efefef;--accent:#ff2d55;--bg:#f9f9f9;--panel:#efefef;--panel2:#efefef;--line:transparent;--text:#141414;--muted:rgba(20,20,20,.65);--accent2:#141414;--radius:12px;--desc:rgba(20,20,20,.72);--active-bg:#141414}

*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:none}
.wrap{max-width:960px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:600;font-size:20px;letter-spacing:.2px}.brand span{color:var(--muted)}
nav a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:0;border-radius:8px;padding:6px 14px;color:var(--muted)!important}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:.5px}
/* Source line + content blocks: subject first, hierarchy by size/weight/lightness/position */
.masthead{margin:44px 0 30px}
.mast-title{font-size:clamp(36px,6vw,54px);font-weight:600;letter-spacing:-1px;line-height:1.08;margin:0}
.source-row{display:flex;gap:22px;flex-wrap:wrap;margin:28px 0 4px}
.source-item{display:flex;flex-direction:column;align-items:center;gap:8px;color:var(--muted);font-size:12px;min-width:56px}
.source-item:hover{color:var(--text);text-decoration:none}
.source-dot{width:46px;height:46px;border-radius:12px;background:var(--panel2);border:0;display:flex;align-items:center;justify-content:center;font-size:15px;font-weight:600;color:var(--text)}
.source-item:hover .source-dot{background:var(--active-bg)}
.src-line{color:var(--muted);font-size:12px;letter-spacing:.4px;margin:0}
.mag-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
@media(max-width:860px){.mag-grid{grid-template-columns:1fr 1fr}}
@media(max-width:560px){.mag-grid{grid-template-columns:1fr}.masthead{margin-top:32px}}
.mag-card{background:var(--panel);border:0;border-radius:var(--radius);padding:24px;display:flex;flex-direction:column;gap:12px}
.mag-card:hover{background:var(--panel2)}
.mag-title{font-size:20px;font-weight:600;line-height:1.35;margin:0;word-break:break-word}
.mag-title a{color:var(--text)}
.mag-title-en{color:var(--muted);font-size:13px;line-height:1.45;margin:-6px 0 0}
.mag-summary{color:var(--muted);font-size:14px;line-height:1.7;margin:0}
.mag-meta{color:var(--muted);font-size:12px;margin-top:auto;padding-top:4px}
.section-head{margin-bottom:16px}
.section-head h2{font-size:24px;margin:4px 0 8px;letter-spacing:-.3px}
.hero{background:var(--panel);border:0;border-radius:var(--radius);padding:40px}
.hero h1{margin:14px 0 8px;font-size:clamp(26px,4.5vw,36px);font-weight:600;line-height:1.18;letter-spacing:-.4px;word-break:break-word}
.hero h1 a{color:var(--text)}
.owner{display:flex;align-items:center;gap:10px;color:var(--muted)}
.owner img{width:28px;height:28px;border-radius:12px}
.desc{font-size:18px;color:var(--desc);margin:14px 0 20px}
.stats{display:flex;gap:22px;flex-wrap:wrap;color:var(--muted);font-size:15px}
.stats b{color:var(--text);font-size:16px;font-weight:600}
.today-stars{color:var(--text);font-weight:700}

.chips{margin:18px 0 4px}.chip{display:inline-block;color:var(--muted);margin:0 14px 6px 0;font-size:13px}
.top-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px}@media(max-width:720px){.top-grid{grid-template-columns:1fr}.hero{padding:24px}}
.mag-card,.source-item,.source-dot{transition:background-color .14s ease-out,color .14s ease-out}
.card{background:var(--panel);border:0;border-radius:var(--radius);padding:22px}
.card h3{margin:8px 0 6px;font-size:19px;font-weight:600;word-break:break-word}.card h3 a{color:var(--text)}
.card .desc{font-size:15px;margin:8px 0 14px}
.medal{font-size:13px;font-weight:600;letter-spacing:0;color:var(--muted)}
h2{font-size:17px;font-weight:600;margin:0 0 14px}
section{margin-top:44px}
.section-note{color:var(--muted);font-size:14px;margin:-6px 0 16px}
.row{display:flex;gap:16px;align-items:baseline;padding:15px 18px;background:var(--panel);border:0;border-radius:12px;margin-bottom:10px;flex-wrap:wrap}
.rank{color:var(--muted);font-weight:600;min-width:30px}
.row .name{font-weight:600}.row .meta{color:var(--muted);font-size:14px;margin-left:auto;white-space:nowrap}
.row .d{flex-basis:100%;color:var(--muted);font-size:14px}
footer{margin-top:56px;color:var(--muted);font-size:13px;border:0;padding-top:18px}
.badge{color:var(--muted);font-size:12px;margin-left:8px;white-space:nowrap}.hero .badge{display:block;margin:0 0 10px}
.warn{color:var(--muted);font-size:12px;margin-left:8px}
/* Restrained transitions: color properties only, 120-250ms ease-out, no translate/scale/bounce */
@view-transition{navigation:auto}
::view-transition-old(root){animation:rotd-vt-out .18s ease-out both}
::view-transition-new(root){animation:rotd-vt-in .18s ease-out both}
@keyframes rotd-vt-out{to{opacity:0}}
@keyframes rotd-vt-in{from{opacity:0}}
*,*::before,*::after{transition:background-color .22s ease-out,color .22s ease-out,border-color .22s ease-out}
nav a,.rss{transition:background-color .14s ease-out,color .14s ease-out,border-color .14s ease-out}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}@view-transition{navigation:none}}
`;


// Site-wide design layer: four base colors, zero solid lines, radius <= 12, glass only on the Dock, reading-rhythm motion.
const WS_CSS = `
body.ws-page{background:#f9f9f9;color:#141414}
.ws-page{--ink:#141414;--paper:#f9f9f9;--block:#efefef;--accent:#ff2d55;--bg:#f9f9f9;--panel:#efefef;--panel2:#efefef;--line:transparent;--text:#141414;--muted:rgba(20,20,20,.65);--accent2:#141414;--desc:rgba(20,20,20,.72);--active-bg:#141414}
.ws-page .wrap{max-width:1024px;padding:0 48px 96px}
.ws-page a{color:#141414;text-decoration:none}
.topbar{position:sticky;top:0;z-index:50;display:flex;align-items:center;justify-content:space-between;gap:24px;flex-wrap:wrap;margin:0 -16px;padding:14px 16px;border-radius:12px;background:rgba(249,249,249,.78);backdrop-filter:blur(18px) saturate(1.4);-webkit-backdrop-filter:blur(18px) saturate(1.4)}
.topbar .brand{font-size:15px;font-weight:700;letter-spacing:-.2px}
.topbar .brand span{color:rgba(20,20,20,.65);font-weight:400;margin-left:10px}
.topnav{display:flex;gap:2px;flex-wrap:wrap}
.topnav a{font-size:14px;color:rgba(20,20,20,.65);padding:6px 12px;border-radius:8px}
.topnav a:hover{background:rgba(20,20,20,.06);color:#141414}
.topnav a.active{background:#141414;color:#f9f9f9;font-weight:600}
.page-title{font-size:40px;font-weight:700;letter-spacing:-1.2px;line-height:1.15;margin:56px 0 8px}
.ws-page section{margin-top:72px}
.ws-page .section-head h2{font-size:24px;font-weight:700;letter-spacing:-.5px;margin:0 0 6px}
.ws-page .section-note{color:rgba(20,20,20,.65);font-size:13px;line-height:1.7}
.ws-page .date{color:rgba(20,20,20,.65);font-size:13px;margin:0}
.ws-page footer{border:0;color:rgba(20,20,20,.65);margin-top:88px;font-size:13px}
.ws-page footer a{color:#141414}
.ws-page a,.ws-page button{transition:transform .22s cubic-bezier(.2,.8,.25,1.12),background-color .18s ease-out,color .18s ease-out,opacity .18s ease-out}
.ws-page a:active,.ws-page button:active{transform:scale(.98)}
.ws-page a:focus-visible,.ws-page button:focus-visible{outline:none;background:#141414;color:#f9f9f9;border-radius:8px}
@media(prefers-reduced-transparency:reduce){.topbar{background:#f9f9f9;backdrop-filter:none;-webkit-backdrop-filter:none}}
@media(max-width:640px){.ws-page .wrap{padding:0 20px 72px}.page-title{font-size:32px;margin-top:40px}.topbar{margin:0 -8px;padding:12px 8px}}

.ws-page .hero{background:transparent;border:0;border-radius:12px;padding:8px 0 0}
.ws-page .hero .src-line{color:rgba(20,20,20,.65);font-size:13px}
.ws-page .hero .delta{background:#ff2d55;color:#141414;font-weight:700;border-radius:8px;padding:0 var(--sp2);white-space:nowrap}
.ws-page .hero h1{font-size:44px;font-weight:700;line-height:1.15;letter-spacing:-1px;margin:14px 0 0;word-break:break-word}
.ws-page .hero .desc{font-size:17px;color:rgba(20,20,20,.72);margin:16px 0 0;line-height:1.7;max-width:44em}
.ws-page .hero .stats{color:rgba(20,20,20,.65);font-size:13px;margin-top:22px;gap:20px}
.ws-page .hero .stats b{color:#141414}
.ws-page .mag-grid{gap:8px}
.ws-page .top-grid{gap:8px;margin-top:40px}
.ws-page .mag-card{background:transparent;border:0;border-radius:12px;padding:20px;gap:10px}
.ws-page .mag-card:hover{background:#efefef}
.ws-page .src-line{color:rgba(20,20,20,.65);font-size:12px}
.ws-page .mag-title{font-size:19px;font-weight:600;line-height:1.4}
.ws-page .mag-title-en{color:rgba(20,20,20,.65)}
.ws-page .mag-summary{color:rgba(20,20,20,.72);font-size:14px;line-height:1.75}
.ws-page .mag-meta{color:rgba(20,20,20,.65);font-size:12px}
.ws-page .card{background:#efefef;border:0;border-radius:12px;padding:28px}
.ws-page .row{background:transparent;border:0;border-radius:12px;padding:16px 20px;margin-bottom:4px}
.ws-page .row:hover{background:#efefef}
.ws-page .row .meta,.ws-page .row .d{color:rgba(20,20,20,.65)}
.ws-page .rank{color:rgba(20,20,20,.65)}
.ws-page .badge,.ws-page .warn{color:rgba(20,20,20,.65)}
.ws-page .blog-tab{background:#efefef;border:0;border-radius:8px;color:rgba(20,20,20,.65)}
.ws-page .blog-tab:hover{background:color-mix(in srgb,#efefef 92%,#141414);color:#141414}
.ws-page .blog-tab.active{background:#141414;color:#f9f9f9}
@media(max-width:560px){.ws-page .hero h1{font-size:32px}}

/* ===== Typography system (finalized from 2026-12-23 research; basis in .agents/docs/typography-research-20261223.md) =====
   Spacing scale (4px baseline, shared by M3/Apple): 4/8/12/16/24/32/48/64/96, only these nine steps.
   Type steps (size/line-height, line-heights all on the 4px baseline): 36/44 page title, 24/32 section title, 20/28 card title,
   16/28 body, 14/24 secondary, 13/20 meta, 12/20 annotation. Chinese line-height ratio 1.5-1.75
   (CLREQ line spacing is 50%-100% of font size, i.e. line-height 1.5-2x; scanning takes the lower end, long-form the upper).
   Proximity: title to its description 8-12, description to content 24, section to section 48, page title top margin 48.
   Line length: descriptions/long-form capped at 40em (about 40 Chinese characters; CLREQ horizontal max 48 chars, WCAG CJK 40 chars). */
.ws-page{--sp1:4px;--sp2:8px;--sp3:12px;--sp4:16px;--sp5:24px;--sp6:32px;--sp7:48px;--sp8:64px;--sp9:96px}
body.ws-page{font-size:16px;line-height:28px}
.ws-page .wrap{max-width:1024px;padding:0 var(--sp7) var(--sp9)}
.topbar{padding:var(--sp3) var(--sp4);gap:var(--sp5)}
.topbar .brand{font-size:16px;line-height:24px;letter-spacing:-.01em}
.topbar .brand span{margin-left:var(--sp3)}
.topnav{gap:var(--sp1)}
.topnav a{font-size:14px;line-height:20px;padding:var(--sp3)}
.page-title{font-size:36px;line-height:44px;letter-spacing:-.02em;margin:var(--sp7) 0 0}
.ws-page section{margin-top:var(--sp7)}
.ws-page .section-head{margin-bottom:var(--sp5)}
.ws-page .section-head h2{font-size:24px;line-height:32px;letter-spacing:-.01em;margin:0}
.ws-page .section-note{font-size:14px;line-height:24px;max-width:40em;margin:var(--sp3) 0 0}
.ws-page .section-head .section-note{margin-top:var(--sp2)}
.ws-page .date,.ws-page .meta{font-size:13px;line-height:20px}
.ws-page footer{margin-top:var(--sp8);padding-top:0;font-size:13px;line-height:20px}
.ws-page .hero{padding:0}
.ws-page .hero .src-line{font-size:12px;line-height:20px;letter-spacing:0}
.ws-page .hero h1{font-size:40px;line-height:48px;letter-spacing:-.02em;margin:var(--sp3) 0 0}
.ws-page .hero .desc{font-size:16px;line-height:28px;margin:var(--sp4) 0 0;max-width:40em}
.ws-page .hero .stats{font-size:13px;line-height:20px;margin-top:var(--sp5);gap:var(--sp5)}
.ws-page .chips{margin:var(--sp4) 0 0}
.ws-page .chip{font-size:13px;line-height:20px;margin:0 var(--sp3) var(--sp2) 0}
.ws-page .top-grid{gap:var(--sp4);margin-top:var(--sp6)}
.ws-page .mag-grid{gap:var(--sp4)}
.ws-page .mag-card{padding:var(--sp5);gap:var(--sp3)}
.ws-page .src-line{font-size:12px;line-height:20px}
.ws-page .mag-title{font-size:20px;line-height:28px}
.ws-page .mag-title-en{font-size:13px;line-height:20px;margin:0}
.ws-page .mag-summary{font-size:14px;line-height:24px}
.ws-page .mag-meta{font-size:12px;line-height:20px;padding-top:var(--sp2)}
.ws-page .card{padding:var(--sp5)}
.ws-page .card h3{font-size:20px;line-height:28px;margin:var(--sp2) 0}
.ws-page .card .desc{font-size:14px;line-height:24px;margin:var(--sp2) 0 var(--sp4)}
.ws-page .medal{font-size:13px;line-height:20px}
.ws-page .row{padding:var(--sp4);margin-bottom:var(--sp2);gap:var(--sp2) var(--sp4)}
.ws-page .row .name{font-size:16px;line-height:28px}
.ws-page .row .meta{font-size:13px;line-height:20px}
.ws-page .row .d{font-size:14px;line-height:24px}
.ws-page .badge,.ws-page .warn{font-size:12px;line-height:20px;margin-left:var(--sp2);white-space:nowrap}
.ws-page .blog-tab{font-size:14px;line-height:20px;padding:var(--sp2) var(--sp4)}
.ws-page .tabs{gap:var(--sp2)}
.ws-page .tab{font-size:14px;line-height:20px;padding:var(--sp2) var(--sp4)}
.ws-page .controls{margin:var(--sp5) 0 var(--sp3);gap:var(--sp2)}
.ws-page .ctl{padding:var(--sp1);gap:var(--sp1)}
.ws-page .ctl button{font-size:13px;line-height:20px;padding:var(--sp2) var(--sp3)}
.ws-page .lede{font-size:18px;line-height:32px;margin:var(--sp4) 0;max-width:40em}
.ws-page .note{font-size:14px;line-height:24px;padding:var(--sp4);margin:var(--sp5) 0}
@media(max-width:640px){
.ws-page .wrap{padding:0 var(--sp5) var(--sp8)}
.page-title{font-size:32px;line-height:40px;margin-top:var(--sp6)}
.ws-page section{margin-top:var(--sp6)}
.topbar{margin:0 calc(-1*var(--sp3));padding:var(--sp2) var(--sp3)}
.topnav a{padding:var(--sp2)}
.ws-page .hero h1{font-size:32px;line-height:40px}
.ws-page .mag-card,.ws-page .card{padding:var(--sp4)}
}

/* ===== P0/P1 (2026-12-23 diagnosis): hierarchy, cards, search, filters ===== */
.ws-page .overview{display:flex;flex-wrap:wrap;gap:var(--sp2);margin-top:var(--sp5)}
.ws-page .overview a{background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp4);font-size:14px;line-height:20px}
.ws-page .overview a b{font-weight:700}
.ws-page .section-head{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sp2) var(--sp4);flex-wrap:wrap}
.ws-page .section-head .section-note{flex-basis:100%;order:3}
.ws-page .topnav a{padding:var(--sp2) var(--sp3)}
@media(max-width:1100px){.topbar .brand span{display:none}}
.ws-page .section-head .browse{font-size:14px;line-height:20px;white-space:nowrap}
.ws-page .mag-card{background:#efefef;height:100%}
.ws-page .mag-summary{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ws-page .hero .desc{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ws-page .searchbox{position:relative}
.ws-page .searchbox input{border:0;background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp3);font:inherit;font-size:14px;line-height:20px;color:#141414;width:176px}
.ws-page .searchbox input:focus{outline:none;background:#141414;color:#f9f9f9}
.ws-page .search-results{position:absolute;right:0;top:calc(100% + var(--sp2));width:min(480px,90vw);max-height:70vh;overflow:auto;background:#f9f9f9;border-radius:12px;padding:var(--sp3);box-shadow:0 16px 48px rgba(20,20,20,.16);z-index:60}
.ws-page .search-results a{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:var(--sp2);row-gap:var(--sp1);padding:var(--sp3);border-radius:8px;color:#141414}
.ws-page .search-results a:hover{background:#efefef}
.ws-page .search-results a[aria-selected="true"]{background:#141414;color:#f9f9f9}
.ws-page .search-results .sr-type{font-size:12px;line-height:20px;color:rgba(20,20,20,.65);background:#efefef;border-radius:8px;padding:0 var(--sp2);white-space:nowrap;justify-self:start}
.ws-page .search-results .sr-title{font-weight:600;font-size:14px;line-height:24px;overflow-wrap:anywhere}
.ws-page .search-results .sr-desc{grid-column:1/-1;color:rgba(20,20,20,.65);font-size:12px;line-height:20px;overflow-wrap:anywhere}
.ws-page .search-results a[aria-selected="true"] .sr-type{background:rgba(249,249,249,.18);color:#f9f9f9}
.ws-page .search-results a[aria-selected="true"] .sr-desc{color:rgba(249,249,249,.78)}
.ws-page .search-empty{color:rgba(20,20,20,.65);font-size:13px;line-height:20px;padding:var(--sp2) var(--sp3)}
.ws-page .filterbar{display:flex;flex-wrap:wrap;gap:var(--sp2);align-items:center;margin:0 0 var(--sp5)}
.ws-page .filterbar input,.ws-page .filterbar select{border:0;background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp3);font:inherit;font-size:14px;line-height:20px;color:#141414}
.ws-page .filterbar button{border:0;background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp3);font:inherit;font-size:14px;line-height:20px;cursor:pointer}
.ws-page .filterbar button[aria-pressed="true"]{background:#141414;color:#f9f9f9;font-weight:600}
.ws-page .filter-count{color:rgba(20,20,20,.65);font-size:13px;line-height:20px}
.ws-page .item-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}
.ws-page .item-actions{opacity:0;visibility:hidden;transition:opacity .18s ease-out,visibility .18s}.ws-page .row:hover .item-actions,.ws-page .row:focus-within .item-actions,.ws-page .mag-card:hover .item-actions,.ws-page .mag-card:focus-within .item-actions{opacity:1;visibility:visible}@media(hover:none){.ws-page .item-actions{opacity:1;visibility:visible}}.ws-page .item-actions button{border:0;background:#efefef;border-radius:8px;padding:8px 12px;min-height:44px;font:inherit;font-size:12px;line-height:20px;cursor:pointer;color:rgba(20,20,20,.72)}
.ws-page .item-actions button[aria-pressed=true]{background:#141414;color:#f9f9f9}
.ws-page .item-actions .compare-action{background:transparent;color:rgba(20,20,20,.72)}
.ws-page .chart-wrap{background:#efefef;border-radius:12px;padding:16px;overflow-x:auto}
.ws-page .chart-wrap table{width:100%;border-collapse:collapse;font-size:14px;line-height:24px}
.ws-page .chart-wrap th,.ws-page .chart-wrap td{text-align:left;vertical-align:top;padding:8px 12px}
.ws-page .chart-wrap th{font-weight:600}
.ws-page .chart-wrap svg{display:block;width:100%;height:auto;min-width:640px;overflow:visible}
.ws-page .chart-label{font-size:12px;fill:rgba(20,20,20,.65)}
.ws-page .chart-legend{display:flex;flex-wrap:wrap;gap:var(--sp2) var(--sp4);margin-top:var(--sp3);font-size:13px;line-height:20px;color:rgba(20,20,20,.72)}
.ws-page .chart-legend span{display:inline-flex;align-items:center;gap:var(--sp2)}
.ws-page .chart-legend i{display:inline-block;width:var(--sp4);height:4px;border-radius:2px;background:#141414}
.ws-page .project-picker{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:var(--sp2);margin:var(--sp4) 0}
.ws-page .project-option{display:flex;align-items:center;justify-content:space-between;gap:var(--sp3);padding:var(--sp3) var(--sp4);background:#efefef;border-radius:8px;min-width:0;line-height:24px}
.ws-page .project-option>span{min-width:0;overflow-wrap:anywhere}
.ws-page .project-option small{color:rgba(20,20,20,.65);font-size:12px;line-height:20px}
.ws-page .project-option button{border:0;background:#141414;color:#f9f9f9;border-radius:8px;padding:var(--sp2) var(--sp3);min-height:44px;cursor:pointer;white-space:nowrap;flex:none;font:inherit;font-size:13px;line-height:20px}
.ws-page #compare-selected{display:flex;flex-wrap:wrap;gap:var(--sp2);margin:var(--sp4) 0}
.ws-page #compare-selected .project-option{padding:var(--sp2) var(--sp3);gap:var(--sp2);overflow-wrap:anywhere}
.ws-page #compare-selected .project-option button{min-height:32px;padding:var(--sp1) var(--sp3)}
.ws-page .metric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:var(--sp2);margin:var(--sp4) 0}
.ws-page .trend-warn{max-width:40em}
.ws-page .load-more{border:0;background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp4);font:inherit;font-size:14px;line-height:20px;cursor:pointer;margin-top:var(--sp3)}
.ws-page .metric{background:#efefef;border-radius:12px;padding:16px}
.ws-page .metric b{display:block;font-size:22px;line-height:28px}
.ws-page .metric span{color:rgba(20,20,20,.65);font-size:13px}
@media(max-width:640px){.ws-page .searchbox input{width:128px}}

/* ===== UI/UX fix (2026-12-23 per-page screenshot check; see .agents/docs/uiux-repair-20261223.md) =====
   What broke: three-row sticky top bar eating the screen, overview strip duplicating nav, equal-height card voids, hidden action buttons
   reserving space that stretched every row, filter-button wall, standards long-form pressing on the subject. The fix touches presentation only, not the standards. */
.ws-page .wrap{max-width:1120px}
.topbar{flex-wrap:nowrap;gap:var(--sp4);padding:var(--sp2) var(--sp4)}
.topbar .brand{white-space:nowrap;flex:none}
.topnav{flex-wrap:nowrap;gap:0;overflow-x:auto;scrollbar-width:none}
.topnav::-webkit-scrollbar{display:none}
.topnav a{white-space:nowrap;padding:var(--sp2) 6px;flex:none;font-size:13px}
.ws-page .searchbox{flex:none}
.ws-page .searchbox input{width:148px}
.ws-page .overview{display:none}
.ws-page section{margin-top:var(--sp7)}
#today{margin-top:var(--sp6)!important}
.ws-page .mag-grid,.ws-page .top-grid{align-items:start}
.ws-page .mag-card{height:auto;position:relative}
.ws-page .row{position:relative}
.ws-page .item-actions{position:absolute;right:var(--sp3);bottom:var(--sp3);margin:0;background:rgba(249,249,249,.92);border-radius:8px;padding:var(--sp1);z-index:2}
.ws-page .mag-card .item-actions{background:rgba(239,239,239,.94)}
.ws-page .item-actions button{min-height:36px;padding:var(--sp1) var(--sp3)}
@media(hover:none){.ws-page .item-actions{position:static;background:transparent;padding:0;margin-top:var(--sp2)}}
/* Round-two fix (2026-12-23): first pick's action bar always visible (hero has no hover zone); hover devices reserve action-bar space in rows/cards, hidden state leaves the Tab order */
.ws-page .hero .item-actions{position:static;opacity:1;visibility:visible;background:transparent;padding:0;margin-top:var(--sp4)}
@media(hover:hover) and (min-width:861px){
.ws-page .mag-card{padding-bottom:var(--sp8)}
.ws-page .row:not(.archive-row) .d,.ws-page .row:not(.archive-row)>.chips{flex-basis:calc(100% - 272px);max-width:calc(100% - 272px)}
}
.ws-page .section-head{display:grid;grid-template-columns:1fr auto;align-items:baseline}
.ws-page .section-head .section-note{grid-column:1/-1;width:100%}
.topbar .brand span{display:none}
.ws-page details.note-fold{margin:var(--sp3) 0 var(--sp5);max-width:40em}
.ws-page details.note-fold summary{cursor:pointer;color:rgba(20,20,20,.65);font-size:13px;line-height:20px;list-style:none}
.ws-page details.note-fold summary::-webkit-details-marker{display:none}
.ws-page details.note-fold .section-note{margin-top:var(--sp2)}
.ws-page .filterbar{margin-top:var(--sp4)}
.ws-page .filterbar input[type=search]{min-width:220px;flex:0 1 280px}
.ws-page .filterbar select{max-width:220px}
.ws-page .archive-row{display:grid;grid-template-columns:112px 1fr;align-items:baseline}
.ws-page .archive-row .rank{min-width:0}
.ws-page .archive-row .d{flex-basis:auto}
@media(max-width:860px){
.topbar{flex-wrap:wrap}
.topnav{order:3;flex-basis:100%}
.ws-page .searchbox{margin-left:auto}
.ws-page .searchbox input{width:132px}
.ws-page .archive-row{grid-template-columns:1fr;gap:var(--sp1)}
.ws-page .row .meta{white-space:normal;margin-left:0}
}
`;

// Top bar: this site is a desktop scanning morning paper, so nav uses real section names; glass lives only in this one high-frequency zone.
// No borrowing mobile apps' source-avatar rows/bottom tab bars — this site has no subscription or unread data; borrowing the form would fabricate state.
function topbarHtml(prefix, active) {
  const item = (key, label, href) =>
    `<a${key === active ? ' class="active" aria-current="page"' : ''} href="${href}">${label}</a>`;
  return `<header class="topbar"><a class="brand" href="${prefix}index.html">Repo of the Day<span>${today}</span></a>`
    + `<nav class="topnav" aria-label="主导航">${item('today', '今日精选', `${prefix}index.html#today`)}${item('blog', 'Blog', `${prefix}blog/index.html`)}${item('skills', 'Skills', `${prefix}skills/index.html`)}${item('papers', 'Papers', `${prefix}papers/index.html`)}${item('history', '历史爆款', `${prefix}history.html`)}${item('archive', '往期', `${prefix}archive.html`)}${item('collection', '我的收藏', `${prefix}collection.html`)}${item('compare', '项目对比', `${prefix}compare.html`)}${item('trends', '趋势', `${prefix}trends.html`)}</nav>`
    + searchBoxHtml(prefix) + `</header>` + centerActiveNavScript();
}
function page(title, body, prefix = '', opts = {}) {
  return `<!DOCTYPE html>
<html lang="${esc(config.site.language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(config.site.title)}</title>
<meta name="description" content="${esc(config.site.subtitle)}">
<link rel="alternate" type="application/rss+xml" title="${esc(config.site.title)} RSS" href="${prefix}feed.xml">
<style>${CSS}${WS_CSS}</style></head><body class="ws-page"><div class="wrap">
${topbarHtml(prefix, opts.nav ?? (opts.home ? 'today' : 'blog'))}
${opts.home ? '' : `<h1 class="page-title">${esc(opts.mast ?? 'Blog')}</h1>`}
${body}
<footer><a href="${prefix}index.html">今日精选</a> · <a href="${prefix}skills/index.html">Skills</a> · <a href="${prefix}papers/index.html">Papers</a> · <a href="${prefix}blog/index.html">Blog</a> · <a href="${prefix}archive.html">往期归档</a> · <a href="${prefix}collection.html">我的收藏</a> · <a href="${prefix}compare.html">项目对比</a> · <a href="${prefix}trends.html">趋势</a> · <a href="${prefix}feed.xml">RSS</a><br>生成于 ${now.toISOString()}</footer>
</div><script>(function(){var CK='rotd-collection-v1',PK='rotd-compare-v1';function read(k,f){try{return JSON.parse(localStorage.getItem(k)||'')}catch(e){return f}}function refresh(){var c=read(CK,{}),p=read(PK,[]);document.querySelectorAll('[data-collection-action]').forEach(function(b){var v=c[b.dataset.itemKey];b.setAttribute('aria-pressed',String(!!v&&v.status===b.dataset.collectionAction))});document.querySelectorAll('[data-compare-repo]').forEach(function(b){var yes=p.indexOf(b.dataset.compareRepo)>-1;b.setAttribute('aria-pressed',String(yes));b.textContent=yes?'已加入对比':'加入对比'})}function emit(){document.dispatchEvent(new Event('rotd:collection-change'))}document.addEventListener('click',function(e){var b=e.target.closest('[data-collection-action]');if(b){var c=read(CK,{}),k=b.dataset.itemKey,st=b.dataset.collectionAction;if(c[k]&&c[k].status===st)delete c[k];else c[k]={key:k,type:b.dataset.itemType,title:b.dataset.itemTitle,url:b.dataset.itemUrl,description:b.dataset.itemDescription,status:st,updatedAt:new Date().toISOString()};try{localStorage.setItem(CK,JSON.stringify(c))}catch(err){alert('浏览器存储不可用，请检查隐私设置或存储空间。')}refresh();emit();return}var rm=e.target.closest('[data-collection-remove]');if(rm){var c2=read(CK,{});delete c2[rm.dataset.collectionRemove];try{localStorage.setItem(CK,JSON.stringify(c2))}catch(err){}refresh();emit();return}var cmp=e.target.closest('[data-compare-repo]');if(cmp){var p2=read(PK,[]),name=cmp.dataset.compareRepo,at=p2.indexOf(name);if(at>-1)p2.splice(at,1);else if(p2.length>=4){alert('最多同时对比 4 个项目。');return}else p2.push(name);try{localStorage.setItem(PK,JSON.stringify(p2))}catch(err){alert('浏览器存储不可用，请检查隐私设置或存储空间。')}refresh();emit();return}var cmpr=e.target.closest('[data-compare-remove]');if(cmpr){var p3=read(PK,[]),n3=cmpr.dataset.compareRemove,ix=p3.indexOf(n3);if(ix>-1)p3.splice(ix,1);try{localStorage.setItem(PK,JSON.stringify(p3))}catch(err){}refresh();emit()}});window.addEventListener('storage',refresh);document.addEventListener('rotd:collection-change',refresh);refresh()})();</script></body></html>`;
}

function langHtml(r) {
  return r.language ? `<span>${esc(r.language)}</span>` : '';
}

function anomalyHtml(r) {
  return (r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS)
    ? '<span class="warn">异常量级 · 需人工核验</span>' : '';
}

function todayHeroHtml() {
  if (fallback || !todayTop.length) {
    return `<section id="today"><div class="section-head"><h2>今日精选</h2><a class="browse" href="archive.html">往期独立浏览 →</a></div>
<article class="hero"><div><p class="src-line">示例数据 · Trending 与快照均暂不可用</p>
<h1>今日精选暂不可用</h1>
<p class="desc">今日真实日增量数据源暂时不可用，未编造精选结果。请稍后刷新，或查看下方历史爆款榜。</p></div></article></section>`;
  }
  const [first, ...rest] = todayTop;
  const sourceNote = todaySource === 'snapshot'
    ? '数据源：自建快照差值（Trending 暂不可用时顶替）'
    : '数据源：GitHub Trending 日榜「stars today」真实当日增量';
  const card = (r, i) => `<article class="mag-card">
<p class="src-line">${esc(r.owner)} · #${i + 1} · 今日 +${fmtFull(r.todayStars)} stars</p>
<h3 class="mag-title"><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomalyHtml(r)}</h3>
<p class="mag-summary">${esc(r.description || '（该仓库未填写描述）')}</p>
<p class="mag-meta">总 stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license ? ` · ${esc(r.license)}` : ''}</p>
${itemActionsHtml('repo', r.fullName, r.fullName, r.htmlUrl, r.description, true)}
</article>`;
  return `
<section id="today" style="margin-top:48px" aria-label="今日精选 · 前三"><div class="section-head"><h2>今日精选</h2><a class="browse" href="archive.html">往期独立浏览 →</a></div>
<article class="hero">
<div>
<p class="src-line">${today} · ${esc(first.owner)} · #1 · <span class="delta">今日 +${fmtFull(first.todayStars)} stars</span></p>
<h1><a href="${esc(first.htmlUrl)}">${esc(first.fullName)}</a>${anomalyHtml(first)}</h1>
<p class="desc">${esc(first.description || '（该仓库未填写描述）')}</p>
<div class="stats">
<span>总 stars <b>${fmt(first.stars)}</b></span><span>forks <b>${fmt(first.forks)}</b></span>
${langHtml(first)}${first.license ? `<span>${esc(first.license)}</span>` : ''}
<span><a href="${esc(first.htmlUrl)}">在 GitHub 查看 →</a></span>
</div>
${itemActionsHtml('repo', first.fullName, first.fullName, first.htmlUrl, first.description, true)}
</div>
</article>
<div class="top-grid">${rest.map((r, i) => card(r, i + 1)).join('')}</div>
<p class="section-note" style="margin-top:24px">${sourceNote}；按今日新增 stars 排序，有描述为门槛，license 仅作优先项。近 ${config.historyExcludeDays} 天进过前三的不重复入选。</p></section>`;
}

function itemActionsHtml(type, id, title, url, description, compare = false) {
  const key = `${type}:${id}`;
  const attrs = `data-item-key="${esc(key)}" data-item-type="${esc(type)}" data-item-title="${esc(title)}" data-item-url="${esc(url)}" data-item-description="${esc(description || '')}"`;
  return `<div class="item-actions" aria-label="个人阅读状态">
<button type="button" data-collection-action="saved" ${attrs} aria-pressed="false">收藏</button>
<button type="button" data-collection-action="later" ${attrs} aria-pressed="false">稍后读</button>
<button type="button" data-collection-action="read" ${attrs} aria-pressed="false">已读</button>
${compare && type === 'repo' ? `<button type="button" class="compare-action" data-compare-repo="${esc(id)}" aria-pressed="false">加入对比</button>` : ''}
</div>`;
}

function historicalRowHtml(r, i) {
  const anomaly = r.anomaly || (r.stars ?? 0) >= ANOMALY_STARS;
  return `<div class="row"><span class="rank">#${i}</span>
<a class="name" href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomaly ? '<span class="warn">异常量级 · 需人工核验</span>' : ''}
<span class="meta">stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license && r.license !== 'NOASSERTION' ? ` · ${esc(r.license)}` : ''} · 终身评分 ${r.score}${r.todayStars ? ` · 今日 +${fmtFull(r.todayStars)}` : ''}</span>
<span class="d">${esc(r.description || '')}${r.velocity != null ? `（终身平均增速约 ${r.velocity} stars/天）` : ''}</span>${itemActionsHtml('repo', r.fullName, r.fullName, r.htmlUrl, r.description, true)}</div>`;
}

function skillsRowHtml(r, i) {
  const allTopics = r.topics ?? [];
  const topics = allTopics.slice(0, 5);
  const rowId = `skill-${String(r.fullName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const attrs = ` id="${esc(rowId)}" data-search="${esc((r.fullName + ' ' + (r.description || '') + ' ' + allTopics.join(' ')).toLowerCase())}" data-lang="${esc(r.language || '')}" data-topics="${esc(allTopics.join(' '))}" data-score="${r.score ?? 0}" data-stars="${r.stars ?? 0}" data-today="${r.todayStars ?? 0}"`;
  return historicalRowHtml(r, i).replace('<div class="row">', `<div class="row skill-row"${attrs}>`).replace('</span><div class="item-actions"',
    `</span>${r.manualInclude ? `<span class="d manual-reason">${esc(r.manualReason ?? '人工纳入')}</span>` : ''}${topics.length ? `<span class="chips" style="display:block;margin:8px 0 0">${topics.map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</span>` : ''}<div class="item-actions"`);
}

const SKILLS_NOTE = `口径：候选池单独查询 agent skills 相关仓库（topic:agent-skills / claude-skills + 关键词 "agent skills" / "claude skills"，近 ${config.skills?.activeDays ?? 90} 天活跃、有描述、stars ≥ ${config.skills?.minStars ?? 10}），按与历史爆款榜相同的终身评分排序（满分 100）。日增量来自自建快照差值，积累一天后显示；近 ${config.historyExcludeDays} 天进过前十的不重复入选，榜单每日轮换。stars ≥ 25 万打异常量级标记，请人工核验。`;

function skillsHomeSection() {
  if (!skillsTop.length) return '';
  const card = (r, i) => `<article class="mag-card">
<p class="src-line">${esc(r.owner)} · #${i + 1}${r.todayStars ? ` · 今日 +${fmtFull(r.todayStars)} stars` : ''}</p>
<h3 class="mag-title"><a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>${anomalyHtml(r)}</h3>
<p class="mag-summary">${esc(r.description || '')}</p>
<p class="mag-meta">stars ${fmt(r.stars)} · forks ${fmt(r.forks)}${r.language ? ` · ${esc(r.language)}` : ''}${r.license && r.license !== 'NOASSERTION' ? ` · ${esc(r.license)}` : ''} · 终身评分 ${r.score}</p>
${itemActionsHtml('repo', r.fullName, r.fullName, r.htmlUrl, r.description, true)}
</article>`;
  return `
<section id="skills"><div class="section-head"><h2>Skills · 今日前三</h2><a class="browse" href="skills/index.html">Skills 独立浏览 →</a>
<p class="section-note">正在流行的 agent skills，每日前十见 <a href="skills/index.html">Skills 页</a>（RSS：<a href="skills.xml">skills.xml</a>）。</p></div>
<div class="mag-grid">${skillsTop.slice(0, 3).map(card).join('')}</div>
</section>`;
}

function skillsPageBody() {
  const head = `<details class="note-fold"><summary>口径说明</summary><p class="section-note">${SKILLS_NOTE}</p></details>`;
  const catalog = skillsCatalog.length ? skillsCatalog : skillsTop;
  if (!catalog.length) {
    return head + '<p style="color:var(--muted)">今日 Skills 数据暂时不可用，未编造榜单。请稍后刷新。</p>';
  }
  const langs = [...new Set(catalog.map((r) => r.language).filter(Boolean))].sort();
  const topics = [...new Set(catalog.flatMap((r) => (r.topics ?? []).slice(0, 5)))].sort().slice(0, 16);
  const bar = `<div class="filterbar" role="search">
<input type="search" id="skill-q" placeholder="筛选 Skills" aria-label="筛选 Skills">
<select id="skill-lang" aria-label="按语言筛选"><option value="">全部语言</option>${langs.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('')}</select>
<select id="skill-topic" aria-label="按 topic 筛选"><option value="">全部 topic</option>${topics.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select>
<select id="skill-sort" aria-label="排序"><option value="score">终身评分</option><option value="stars">总 stars</option><option value="today">今日增量</option></select>
<span class="filter-count" id="skill-count"></span></div>`;
  const script = `<script>(function(){var PAGE=20,rows=[].slice.call(document.querySelectorAll('.skill-row')),q=document.getElementById('skill-q'),sort=document.getElementById('skill-sort'),count=document.getElementById('skill-count'),empty=document.getElementById('skill-empty'),more=document.getElementById('skill-more'),lang='',topic='',limit=PAGE;
function apply(reset){if(reset)limit=PAGE;var needle=q.value.trim().toLowerCase(),shown=0;rows.forEach(function(r){var ok=(!needle||r.dataset.search.indexOf(needle)>-1)&&(!lang||r.dataset.lang===lang)&&(!topic||(' '+r.dataset.topics+' ').indexOf(' '+topic+' ')>-1);if(ok){shown++;r.hidden=shown>limit}else r.hidden=true});count.textContent=shown+' / '+rows.length+' 条';empty.hidden=shown>0;more.hidden=shown<=limit;if(shown>limit)more.textContent='显示更多（已显示 '+Math.min(shown,limit)+' / '+shown+' 条）'}
document.getElementById('skill-lang').onchange=function(){lang=this.value;apply(true)};
document.getElementById('skill-topic').onchange=function(){topic=this.value;apply(true)};
q.addEventListener('input',function(){apply(true)});
more.addEventListener('click',function(){limit+=PAGE;apply(false)});
sort.onchange=function(){var key=sort.value,parent=rows[0].parentNode;rows.sort(function(a,b){return (+b.dataset[key])-(+a.dataset[key])}).forEach(function(r){parent.appendChild(r)});apply(true)};
apply(true);})();</script>`;
  return head + bar + `<div id="skill-list">${catalog.map((r, i) => skillsRowHtml(r, i + 1)).join('')}</div>`
    + '<p class="section-note" id="skill-empty" data-empty="skill" role="status" hidden>没有匹配的 Skills 条目。清空搜索词或把语言 / topic 切回「全部」即可恢复。</p>'
    + '<button type="button" class="load-more" id="skill-more" hidden></button>' + script
    + `<p class="section-note" style="margin-top:24px">当前目录展示评分靠前的 ${catalog.length} 个候选，默认每次显示 20 条；首页与 RSS 仍按每日前十发布。订阅：<a href="../skills.xml">Skills RSS</a>。</p>`;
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

// Blog bilingual side-by-side (multi-vendor; failure does not take down the main site)
let blogArticles = { vendors: [], articles: [] };
try { blogArticles = await runBlog(config); }
catch (e) { console.warn('blog generation failed, main site continues:', e.message); }

// linux.do treasure posts (latest+top RSS; unreachable sources degrade by name, main site unaffected)
let linuxdoBoard = { top: [], statuses: [], note: 'linux.do 宝藏帖未运行。' };
try { linuxdoBoard = await fetchLinuxdoBoard(config); }
catch (e) { linuxdoBoard.note = `linux.do 宝藏帖生成失败（${e.message}），已跳过，不编造。`; console.warn(linuxdoBoard.note); }

// Catalog picks (liushu-plugin registry top200 article sources aggregated; failures degrade by name, main site unaffected)
let catalogBoard = { top: [], failed: [], blocked: 0, sourceCount: 0, okCount: 0, note: '源目录精选未运行。' };
try { catalogBoard = await fetchCatalogBoard(config); }
catch (e) { catalogBoard.note = `源目录精选生成失败（${e.message}），已跳过，不编造。`; console.warn(catalogBoard.note); }

const overviewHtml = `<nav class="overview" aria-label="今日总览">
<a href="#today">今日精选 <b>${todayTop.length}</b></a><a href="#skills">Skills <b>${Math.min(3, skillsTop.length)}</b></a><a href="#papers">Papers <b>${Math.min(3, papersTop.length)}</b></a><a href="#blog">Blog <b>${blogArticles.articles?.length ?? 0}</b></a><a href="#linuxdo">宝藏帖 <b>${linuxdoBoard.top.length}</b></a><a href="#catalog">源目录精选 <b>${catalogBoard.top.length}</b></a><a href="#history">历史爆款 <b>${historicalBoard.length}</b></a></nav>`;
const indexBody = overviewHtml + todayHeroHtml() + skillsHomeSection() + papersHomeSection(papersTop, esc, fmtFull) + blogHomeSection(blogArticles, esc) + linuxdoHomeSection(linuxdoBoard, esc) + catalogHomeSection(catalogBoard, esc) + `
<section id="history"><div class="section-head"><h2>历史爆款榜</h2><a class="browse" href="history.html">历史爆款独立浏览 →</a>
<p class="section-note">终身评分口径：增长速度（stars ÷ 仓库年龄，即终身平均增速）35 + star 总量 20 + 近期活跃 15 + fork 10 + topics 10 + license 5 + 描述 5，满分 100。它代表「历史上爆过、经社区长期验证」的项目，<b>不是今日热度</b>；今日正在涨的看上方今日精选。stars ≥ 25 万的异常量级仓库会打标记，请人工核验。</p></div>
${historicalBoard.length ? historicalBoard.map((c, i) => historicalRowHtml(c, i + 1)).join('') : '<p style="color:var(--muted)">今日无历史榜数据。</p>'}
</section>`;

const archiveBody = '' +
  ([...history].reverse().map((h) => {
    if (h.todayTop?.length) {
      const lines = h.todayTop.map((r, i) =>
        `#${i + 1} <a href="${esc(r.htmlUrl)}">${esc(r.fullName)}</a>（今日 +${fmtFull(r.todayStars)}）`).join(' · ');
      return `<div class="row archive-row" id="archive-${esc(h.date)}"><span class="rank">${esc(h.date)}</span><span class="d">${lines}</span></div>`;
    }
    return `<div class="row archive-row" id="archive-${esc(h.date)}"><span class="rank">${esc(h.date)}</span><span><a class="name" href="${esc(h.repo.htmlUrl)}">${esc(h.repo.fullName)}</a>
<span class="meta">stars ${fmt(h.repo.stars)} · 终身评分 ${h.repo.score}</span><span class="d">${esc(h.repo.description || '')}</span></div>`;
  }).join('') || '<p style="color:var(--muted)">暂无归档。</p>');

// ---------- RSS 2.0: one item per day = today's top-three summary ----------
function feedXml() {
  const linuxdoItems = linuxdoFeedItems(linuxdoBoard, today, esc);
  const catalogItems = catalogFeedItems(catalogBoard, today, esc);
  const items = catalogItems + '\n' + linuxdoItems + '\n' + [...history].reverse().map((h) => {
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
    // v1 legacy-entry compatibility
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


function collectionPageBody() {
  return `<p class="section-note">个人阅读状态仅保存在当前浏览器的 localStorage，不会上传或同步到其他设备。清除浏览器站点数据会一并清除这些记录。</p>
<div class="filterbar"><select id="collection-filter" aria-label="筛选阅读状态"><option value="all">全部状态</option><option value="saved">收藏</option><option value="later">稍后阅读</option><option value="read">已读</option></select><button type="button" id="collection-clear">清空全部记录</button><span class="filter-count" id="collection-count"></span></div>
<div id="collection-list"><p class="section-note">正在读取本地记录…</p></div>
<script>(function(){var KEY='rotd-collection-v1',list=document.getElementById('collection-list'),filter=document.getElementById('collection-filter'),count=document.getElementById('collection-count');function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}function read(){try{return JSON.parse(localStorage.getItem(KEY)||'{}')}catch(e){return{}}}function render(){var obj=read(),all=Object.keys(obj).map(function(k){return obj[k]}).filter(Boolean),items=all.filter(function(x){return filter.value==='all'||x.status===filter.value}).sort(function(a,b){return String(b.updatedAt||'').localeCompare(String(a.updatedAt||''))});count.textContent=items.length+' / '+all.length+' 条';list.innerHTML=items.length?items.map(function(x){var label=x.status==='saved'?'收藏':x.status==='later'?'稍后阅读':'已读';return '<article class="row"><span class="rank">'+label+'</span><a class="name" href="'+esc(x.url)+'">'+esc(x.title)+'</a><span class="d">'+esc(x.description)+'</span><div class="item-actions"><button type="button" data-collection-remove="'+esc(x.key)+'">移除记录</button></div></article>'}).join(''):'<p class="section-note">这里还没有记录。浏览项目或论文时，可以使用「收藏」「稍后读」「已读」标记。</p>'}filter.addEventListener('change',render);document.getElementById('collection-clear').addEventListener('click',function(){if(!Object.keys(read()).length)return;if(!confirm('清空当前浏览器中的全部个人阅读记录？'))return;try{localStorage.removeItem(KEY)}catch(e){}render()});document.addEventListener('rotd:collection-change',render);window.addEventListener('storage',render);render()})();</script>`;
}

function comparePageBody() {
  return `<p class="section-note">从站内已采集的仓库中选择 2–4 个项目。对比数据来自每日快照；不同项目的采样日期可能不同，缺失日期不会插值。</p>
<div class="filterbar"><input id="compare-search" type="search" placeholder="搜索仓库名称或描述" aria-label="搜索待对比项目"><span class="filter-count" id="compare-count"></span></div>
<div id="compare-results" class="project-picker"></div>
<section><div class="section-head"><h2>已选项目</h2><a href="trends.html">查看单项目趋势 →</a></div><div id="compare-selected"></div><div id="compare-metrics"></div><div id="compare-chart"></div></section>
<script>(function(){var STORE='rotd-compare-v1',data=[],search=document.getElementById('compare-search'),results=document.getElementById('compare-results'),selected=document.getElementById('compare-selected'),metrics=document.getElementById('compare-metrics'),chart=document.getElementById('compare-chart'),count=document.getElementById('compare-count');function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}function fmt(n){return n==null?'—':Number(n).toLocaleString('en-US')}function keys(){try{return JSON.parse(localStorage.getItem(STORE)||'[]')}catch(e){return[]}}function project(k){return data.find(function(x){return x.fullName===k})}function lineSvg(items){var pts=items.map(function(x){return x.points||[]}),all=pts.reduce(function(a,b){return a.concat(b.map(function(p){return p.stars}))},[]);if(!all.length)return '<p class="section-note">所选项目暂无可绘制的 stars 快照。</p>';var min=Math.min.apply(null,all),max=Math.max.apply(null,all),range=Math.max(1,max-min),dates=[].concat.apply([],pts.map(function(a){return a.map(function(p){return p.date})})).filter(function(v,i,a){return a.indexOf(v)===i}).sort(),startTime=new Date(dates[0]+'T00:00:00Z').getTime(),endTime=new Date(dates[dates.length-1]+'T00:00:00Z').getTime(),span=Math.max(1,endTime-startTime),palette=['.95','.72','.5','.3'];var lines=items.map(function(x,i){var a=x.points||[];if(a.length<2)return '';var points=a.map(function(p){var xx=40+((new Date(p.date+'T00:00:00Z').getTime()-startTime)/span)*640,yy=180-((p.stars-min)/range)*145;return xx.toFixed(1)+','+yy.toFixed(1)}).join(' ');return '<polyline points="'+points+'" fill="none" stroke="currentColor" stroke-width="2.5" opacity="'+palette[i]+'" stroke-linecap="round" stroke-linejoin="round"/>'}).join('');var legend=items.map(function(x,i){return{x:x,i:i}}).filter(function(o){return (o.x.points||[]).length>1}).map(function(o){return '<span><i style="opacity:'+palette[o.i]+'"></i>'+esc(o.x.fullName)+'</span>'}).join('');return '<div class="chart-wrap"><svg viewBox="0 0 720 220" role="img" aria-label="所选项目累计 stars 快照对比"><line x1="40" y1="180" x2="680" y2="180" stroke="currentColor" opacity=".16"/>'+lines+'<text x="40" y="205" class="chart-label">'+esc(dates[0]||'')+'</text><text x="680" y="205" text-anchor="end" class="chart-label">'+esc(dates[dates.length-1]||'')+'</text><text x="40" y="18" class="chart-label">'+fmt(max)+' stars</text><text x="40" y="174" class="chart-label">'+fmt(min)+'</text></svg></div>'+(legend?'<div class="chart-legend" aria-label="图例">'+legend+'</div>':'')+'<p class="section-note">累计 stars；曲线仅连接该项目真实存在的采样点，线条由深到浅对应上方已选项目的顺序（不足 2 个快照的项目不画线）。</p>'}function render(){var ks=keys().slice(0,4),items=ks.map(project).filter(Boolean);selected.innerHTML=items.length?items.map(function(x){return '<span class="project-option">'+esc(x.fullName)+' <button type="button" data-compare-remove="'+esc(x.fullName)+'">移出</button></span>'}).join(''):'<p class="section-note">尚未选择项目。可从上方搜索结果加入。</p>';count.textContent=ks.length+' / 4 已选';if(!items.length){metrics.innerHTML='';chart.innerHTML='';return}metrics.innerHTML='<div class="chart-wrap"><table><thead><tr><th>项目</th><th>Stars</th><th>Forks</th><th>采样区间净增 Stars</th><th>快照数</th></tr></thead><tbody>'+items.map(function(x){var p=x.points||[],delta=p.length>1?p[p.length-1].stars-p[0].stars:null;return '<tr><td>'+esc(x.fullName)+((x.anomaly||x.stars>=250000)?' <span class="warn">异常量级 · 需人工核验</span>':'')+'</td><td>'+fmt(x.stars)+'</td><td>'+fmt(x.forks)+'</td><td>'+(delta==null?'—':(delta>=0?'+':'')+fmt(delta))+'</td><td>'+p.length+'</td></tr>'}).join('')+'</tbody></table></div>';chart.innerHTML=lineSvg(items)}function renderResults(){var ks=keys(),q=search.value.trim().toLowerCase(),matches=data.filter(function(x){return !q||(x.fullName+' '+(x.description||'')).toLowerCase().indexOf(q)>-1}).slice(0,12);results.innerHTML=matches.map(function(x){var on=ks.indexOf(x.fullName)>-1;return '<div class="project-option"><span>'+esc(x.fullName)+((x.anomaly||x.stars>=250000)?' <span class="warn">异常量级 · 需人工核验</span>':'')+'<br><small>'+fmt(x.stars)+' stars · '+x.points.length+' 次快照</small></span><button type="button" data-compare-repo="'+esc(x.fullName)+'" aria-pressed="'+on+'">'+(on?'已加入对比':'加入对比')+'</button></div>'}).join('');if(!matches.length)results.innerHTML='<p class="section-note">没有匹配的仓库。</p>'}fetch('project-data.json').then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(function(d){data=d.projects||[];renderResults();render()}).catch(function(){results.textContent='项目数据暂时不可用。'});search.addEventListener('input',renderResults);document.addEventListener('rotd:collection-change',function(){renderResults();render()});window.addEventListener('storage',function(){renderResults();render()})})();</script>`;
}

function trendsPageBody() {
  return `<p class="section-note">项目成长曲线基于站点每日保存的 GitHub stars/forks 快照。当前历史覆盖 ${history.length} 个日期；只展示实际采样点，不外推快照之前的走势。</p>
<div class="filterbar"><input id="trend-search" type="search" placeholder="搜索仓库" aria-label="搜索仓库"><select id="trend-project" aria-label="选择项目"></select><span class="filter-count" id="trend-count"></span></div>
<div class="trend-warn" id="trend-warn" hidden></div><div id="trend-summary" class="metric-grid"></div><div id="trend-chart"></div><div id="trend-points"></div>
<script>(function(){var data=[],search=document.getElementById('trend-search'),select=document.getElementById('trend-project'),warn=document.getElementById('trend-warn'),summary=document.getElementById('trend-summary'),chart=document.getElementById('trend-chart'),table=document.getElementById('trend-points'),count=document.getElementById('trend-count');function esc(s){return String(s||'').replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}function fmt(n){return n==null?'—':Number(n).toLocaleString('en-US')}function clearAll(msg){select.innerHTML='';warn.innerHTML='';warn.hidden=true;summary.innerHTML='';chart.innerHTML=msg?'<p class="section-note">'+msg+'</p>':'';table.innerHTML='';count.textContent='0 个项目'}function fillOptions(){var q=search.value.trim().toLowerCase(),items=data.filter(function(x){return !q||x.fullName.toLowerCase().indexOf(q)>-1}).slice(0,100),old=select.value;if(!items.length){clearAll('没有匹配的仓库。清空搜索词可恢复。');return false}select.innerHTML=items.map(function(x){return '<option value="'+esc(x.fullName)+'">'+esc(x.fullName)+'</option>'}).join('');if(items.some(function(x){return x.fullName===old}))select.value=old;count.textContent=items.length+' 个项目';return true}function render(){var x=data.find(function(p){return p.fullName===select.value});if(!x){clearAll('');return}var pts=x.points||[],first=pts[0],last=pts[pts.length-1],delta=pts.length>1?last.stars-first.stars:null,days=pts.length>1?Math.max(1,Math.round((new Date(last.date)-new Date(first.date))/86400000)):0,anom=!!(x.anomaly||x.stars>=250000);warn.innerHTML=anom?'<p class="section-note">异常量级 · 需人工核验：stars 超过 25 万，数据请人工核验。</p>':'';warn.hidden=!anom;summary.innerHTML='<div class="metric"><span>当前 Stars</span><b>'+fmt(x.stars)+'</b></div><div class="metric"><span>采样区间净增 Stars</span><b>'+(delta==null?'—':(delta>=0?'+':'')+fmt(delta))+'</b></div><div class="metric"><span>区间日均增量</span><b>'+(delta==null?'—':fmt(Math.round(delta/days)))+'</b></div><div class="metric"><span>快照数量</span><b>'+pts.length+'</b></div>';if(pts.length<2){chart.innerHTML='<p class="section-note">该项目目前只有 '+pts.length+' 个真实快照，至少需要两个日期才能绘制趋势。后续每日采样积累后会自动形成曲线。</p>'}else{var vals=pts.map(function(p){return p.stars}),min=Math.min.apply(null,vals),max=Math.max.apply(null,vals),range=Math.max(1,max-min),coords=pts.map(function(p){var startTime=new Date(first.date+'T00:00:00Z').getTime(),endTime=new Date(last.date+'T00:00:00Z').getTime(),span=Math.max(1,endTime-startTime),xx=40+((new Date(p.date+'T00:00:00Z').getTime()-startTime)/span)*640,yy=180-((p.stars-min)/range)*145;return xx.toFixed(1)+','+yy.toFixed(1)}).join(' ');chart.innerHTML='<div class="chart-wrap"><svg viewBox="0 0 720 220" role="img" aria-label="'+esc(x.fullName)+' 累计 stars 趋势"><line x1="40" y1="180" x2="680" y2="180" stroke="currentColor" opacity=".16"/><polyline points="'+coords+'" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>'+pts.map(function(p){var startTime=new Date(first.date+'T00:00:00Z').getTime(),endTime=new Date(last.date+'T00:00:00Z').getTime(),span=Math.max(1,endTime-startTime),xx=40+((new Date(p.date+'T00:00:00Z').getTime()-startTime)/span)*640,yy=180-((p.stars-min)/range)*145;return '<circle cx="'+xx.toFixed(1)+'" cy="'+yy.toFixed(1)+'" r="3" fill="currentColor"/>'}).join('')+'<text x="40" y="205" class="chart-label">'+esc(first.date)+'</text><text x="680" y="205" text-anchor="end" class="chart-label">'+esc(last.date)+'</text><text x="40" y="18" class="chart-label">'+fmt(max)+' stars</text><text x="40" y="174" class="chart-label">'+fmt(min)+'</text></svg></div><p class="section-note">累计 stars · '+esc(first.date)+' 至 '+esc(last.date)+' · '+pts.length+' 个真实采样点</p>'}table.innerHTML='<section><div class="section-head"><h2>每日快照</h2></div><div class="chart-wrap"><table><thead><tr><th>UTC 日期</th><th>Stars</th><th>较上一采样点净变化</th><th>间隔天数</th><th>Forks</th></tr></thead><tbody>'+pts.map(function(p,i){var d=i?p.stars-pts[i-1].stars:null,gap=i?Math.round((new Date(p.date)-new Date(pts[i-1].date))/86400000):null;return '<tr><td>'+esc(p.date)+'</td><td>'+fmt(p.stars)+'</td><td>'+(d==null?'—':(d>=0?'+':'')+fmt(d))+'</td><td>'+(gap==null?'—':gap+' 天')+'</td><td>'+fmt(p.forks)+'</td></tr>'}).join('')+'</tbody></table></div></section>'}fetch('project-data.json').then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}).then(function(d){data=d.projects||[];fillOptions();render()}).catch(function(){chart.textContent='项目快照数据暂时不可用。'});search.addEventListener('input',function(){if(fillOptions())render()});select.addEventListener('change',render)})();</script>`;
}

// ---------- output ----------
await mkdir(join(ROOT, 'dist/skills'), { recursive: true });
await mkdir(join(ROOT, 'dist/papers'), { recursive: true });
// P2: merge historical snapshots with project metadata into static analysis data; no missing dates generated, no personal state written.
const projectMap = new Map();
for (const day of history) {
  const records = [
    ...(day.todayTop ?? []), ...(day.historicalBoard ?? []), ...(day.candidates ?? []),
    ...(day.skillsTop ?? []), ...(day.skillsCatalog ?? []),
  ];
  for (const r of records) {
    if (!r?.fullName) continue;
    const key = r.fullName.toLowerCase();
    const prev = projectMap.get(key) ?? { fullName: r.fullName, points: [] };
    Object.assign(prev, {
      fullName: r.fullName, url: r.htmlUrl ?? `https://github.com/${r.fullName}`,
      description: cleanText(r.description ?? prev.description ?? ''),
      language: r.language ?? prev.language ?? null,
      stars: r.stars ?? prev.stars ?? null, forks: r.forks ?? prev.forks ?? null,
      score: r.score ?? prev.score ?? null, todayStars: r.todayStars ?? prev.todayStars ?? null,
    });
    projectMap.set(key, prev);
  }
  for (const [name, snap] of Object.entries(day.snapshots ?? {})) {
    const key = name.toLowerCase();
    const prev = projectMap.get(key) ?? { fullName: name, url: `https://github.com/${name}`, description: '', language: null, score: null, points: [] };
    prev.points.push({ date: day.date, stars: snap.stars ?? null, forks: snap.forks ?? null });
    if (snap.stars != null) prev.stars = snap.stars;
    if (snap.forks != null) prev.forks = snap.forks;
    projectMap.set(key, prev);
  }
}
for (const r of [...todayTop, ...historicalBoard, ...skillsCatalog, ...skillsTop]) {
  if (!r?.fullName) continue;
  const key = r.fullName.toLowerCase();
  const prev = projectMap.get(key) ?? { fullName: r.fullName, points: [] };
  Object.assign(prev, { fullName: r.fullName, url: r.htmlUrl ?? `https://github.com/${r.fullName}`, description: cleanText(r.description ?? prev.description ?? ''), language: r.language ?? prev.language ?? null, stars: r.stars ?? prev.stars ?? null, forks: r.forks ?? prev.forks ?? null, score: r.score ?? prev.score ?? null, todayStars: r.todayStars ?? prev.todayStars ?? null });
  projectMap.set(key, prev);
}
const projectData = [...projectMap.values()].map((p) => ({
  ...p, anomaly: (p.stars ?? 0) >= ANOMALY_STARS, points: p.points.sort((a, b) => a.date.localeCompare(b.date)),
})).sort((a, b) => (b.points.length - a.points.length) || (b.stars ?? 0) - (a.stars ?? 0));
await writeFile(join(ROOT, 'dist/index.html'), page(todayTop[0]?.fullName ?? '今日精选', indexBody, '', { home: true }));
await writeFile(join(ROOT, 'dist/archive.html'), page('往期归档', archiveBody, '', { mast: '往期精选', nav: 'archive' }));
const historicalEntries = [...history].filter((h) => h.date !== today && (h.historicalBoard?.length || h.skillsTop?.length || h.papersTop?.length)).reverse();
const historyBody = `<details class="note-fold"><summary>口径说明</summary><p class="section-note">终身评分口径，代表历史上爆过、经社区长期验证，不是今日热度。今日正在涨的看 <a href="index.html#today">今日精选</a>。上方为最新榜单，下方可展开任一日期，查看当日历史榜、Skills 与 Papers 快照。</p></details>`
  + (historicalBoard.length ? `<section id="history-${today}">${historicalBoard.map((c, i) => historicalRowHtml(c, i + 1)).join('')}</section>` : '<p>今日无历史榜数据。</p>')
  + (historicalEntries.length ? `<section class="history-snapshots"><div class="section-head"><h2>历史快照</h2></div>${historicalEntries.map((h) => `<details class="history-day" id="history-${esc(h.date)}"><summary>${esc(h.date)} · 历史榜 ${h.historicalBoard?.length ?? 0} · Skills ${h.skillsTop?.length ?? 0} · Papers ${h.papersTop?.length ?? 0}</summary>${h.historicalBoard?.length ? `<h3>历史爆款</h3>${h.historicalBoard.map((r, j) => historicalRowHtml(r, j + 1)).join('')}` : ''}${h.skillsTop?.length ? `<h3>Skills</h3>${h.skillsTop.map((r, j) => skillsRowHtml(r, j + 1)).join('')}` : ''}${h.papersTop?.length ? `<h3>Papers</h3>${h.papersTop.map((p, j) => papersRowHtml(p, j + 1, esc, fmtFull)).join('')}` : ''}</details>`).join('')}</section>` : '');
await writeFile(join(ROOT, 'dist/history.html'), page('历史爆款榜', historyBody, '', { mast: '历史爆款', nav: 'history' }));
await writeFile(join(ROOT, 'dist/collection.html'), page('我的收藏', collectionPageBody(), '', { mast: '我的收藏', nav: 'collection' }));
await writeFile(join(ROOT, 'dist/compare.html'), page('项目对比', comparePageBody(), '', { mast: '项目对比', nav: 'compare' }));
await writeFile(join(ROOT, 'dist/trends.html'), page('项目趋势', trendsPageBody(), '', { mast: '项目趋势', nav: 'trends' }));
await writeFile(join(ROOT, 'dist/project-data.json'), JSON.stringify({ generatedAt: now.toISOString(), historyDays: history.map((h) => h.date), projects: projectData }, null, 2) + '\n');
const searchIndex = [
  ...todayTop.map((r) => ({ type: '今日精选', title: r.fullName, desc: cleanText(r.description || ''), url: r.htmlUrl })),
  ...(skillsCatalog.length ? skillsCatalog : skillsTop).map((r) => ({ type: 'Skills', title: r.fullName, desc: cleanText(r.description || ''), url: `skills/index.html#skill-${String(r.fullName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}` })),
  ...(papersCatalog.length ? papersCatalog : papersTop).map((p) => ({ type: 'Papers', title: p.title, desc: cleanText(p.reason || ''), url: `papers/index.html#paper-${String(p.arxivId || '').replace(/[^a-zA-Z0-9-]/g, '-')}` })),
  ...historicalBoard.map((r) => ({ type: '历史爆款', title: r.fullName, desc: cleanText(r.description || ''), url: `history.html#history-${today}` })),
  ...(blogArticles.articles ?? []).map((a) => ({ type: 'Blog', title: cleanText(a.titleZh || a.title), desc: cleanText(a.summaryZh || a.summary || ''), url: `blog/${a.vendor}/${a.slug}.html` })),
  ...history.flatMap((h) => [
    ...(h.todayTop ?? []).map((r) => ({ type: '往期精选 ' + h.date, title: r.fullName, desc: cleanText(r.description || ''), url: `archive.html#archive-${h.date}` })),
    ...(h.historicalBoard ?? []).map((r) => ({ type: '历史爆款 ' + h.date, title: r.fullName, desc: cleanText(r.description || ''), url: `history.html#history-${h.date}` })),
    ...(h.skillsTop ?? []).map((r) => ({ type: 'Skills ' + h.date, title: r.fullName, desc: cleanText(r.description || ''), url: `history.html#history-${h.date}` })),
    ...(h.papersTop ?? []).map((p) => ({ type: 'Papers ' + h.date, title: p.title, desc: cleanText(p.reason || ''), url: `history.html#history-${h.date}` })),
  ]),
];
await writeFile(join(ROOT, 'dist/search-index.json'), JSON.stringify(searchIndex) + '\n');
await writeFile(join(ROOT, 'dist/skills/index.html'), page('Skills 榜', skillsPageBody(), '../', { mast: 'Skills', nav: 'skills' }));
await writeFile(join(ROOT, 'dist/skills.xml'), skillsFeedXml());
await writeFile(join(ROOT, 'dist/papers/index.html'), page('Papers 文献推荐', papersPageBody(papersTop, papersNote, today, esc, fmtFull, papersCatalog), '../', { mast: 'Papers', nav: 'papers' }));
await writeFile(join(ROOT, 'dist/papers.xml'), papersFeedXml(history, papersTop, today, config, esc, fmtFull, now));
await writeFile(join(ROOT, 'dist/feed.xml'), feedXml());
await writeFile(join(ROOT, 'dist/data.json'), JSON.stringify(
  { generatedAt: now.toISOString(), date: today, fallback, todaySource, todayTop, historicalBoard, skillsTop, skillsCatalog, skillsSource, papersTop, papersCatalog, papersSource, papersNote, linuxdoBoard, catalogBoard: { top: catalogBoard.top, failed: catalogBoard.failed, blocked: catalogBoard.blocked, sourceCount: catalogBoard.sourceCount, okCount: catalogBoard.okCount, note: catalogBoard.note }, crossCheck, historyCount: history.length }, null, 2) + '\n');
await writeFile(join(ROOT, 'dist/404.html'), page('404',
  '<p><a href="index.html">回到今日精选 →</a></p>', '', { mast: '页面不存在', nav: '' }));
console.log(`dist generated: index / archive / history / collection / compare / trends / project-data.json / skills / papers / RSS / data.json / 404 (fallback=${fallback}, todaySource=${todaySource}, skills=${skillsTop.length} items/${skillsSource}, papers=${papersTop.length} items/${papersSource}, linuxdo=${linuxdoBoard.top.length} items, catalog=${catalogBoard.top.length} items/${catalogBoard.okCount}/${catalogBoard.sourceCount} sources, projects=${projectData.length}, history=${history.length} entries)`);
