// Papers recommendations — zero dependencies (Node 20+ built-in fetch)
//
// Selection criteria (public-site standard; signals come mainly from the paper itself, code repos only add bonus):
// Candidate pool: recent arXiv cs.AI / cs.CL / cs.LG / cs.SE papers (main pool)
// + citation-growth candidates from Semantic Scholar topic search (optional pool; the unauthenticated
// API rate-limits often, so failures degrade with an on-page note, never fabricated)
// + config papers.manualInclude manual inclusions (fetched by arXiv ID,
// exempt from the freshness window and topic-hit requirement, signal line explicitly marked as manually included; expiresOn
// is an inclusive cutoff date, and papers already selected within the last historyExcludeDays days are not pinned again,
// so each appears in exactly one issue and never tops the list on consecutive days).
// Signals (by strength):
// 1. Citation velocity — day-over-day diff of self-built Semantic Scholar citationCount snapshots
// (history entry.papersSnapshots; numbers exist from day two, day one explicitly says no snapshot);
// 2. Cited-by relations — influentialCitationCount, plus direct citation
// in the day's selected-repo / Skills-board descriptions (only an arXiv ID hit counts);
// 3. Topic hits on the public-attention surface: agent runtime / tool governance / memory / sandbox /
// evaluation / multi-agent (title+abstract keywords, scored by number of topics hit);
// 4. Bonus: author-published implementation code (GitHub link in abstract/comments, labeled as
// author implementation rather than the paper itself) earns a fixed bonus; repo stars are shown only as evidence strength, not scored.
// Excluded: pure surveys (survey/review/overview etc. in the title), clickbait (exclamation/all-caps
// stacking), duplicates (arXiv ID/title dedupe; selected within the last historyExcludeDays days
// does not repeat, relaxed when candidates run short).
// Anomalies: citation velocity or totals at an anomalous magnitude get an anomaly flag for manual verification, not deletion.
// Display trio: paper link (arXiv/DOI), hit signals with values, one-line recommendation reason
// (public-value statement: topic + extracted first abstract sentence; not tied to private projects, no fabricated method conclusions).

const DAY = 86_400_000;
const UA = { 'User-Agent': 'repository-of-the-day/1.0 (papers board; daily static generation)'};
const S2_HEADERS = process.env.S2_API_KEY ? { 'x-api-key': process.env.S2_API_KEY } : {};

export const PAPER_THEMES = [
{ id: 'agent-runtime', weight: 8, label: 'agent 运行时', terms: ['agent runtime', 'agent harness', 'llm agent', 'language agent', 'autonomous agent', 'agent framework', 'agentic', 'tool use', 'tool calling', 'function calling']},
{ id: 'tool-governance', weight: 14, label: '工具治理', terms: ['tool governance', 'mcp', 'model context protocol', 'tool permission', 'sandboxed tool', 'agent safety', 'tool security', 'guardrail', 'human approval', 'least privilege']},
{ id: 'memory', weight: 12, label: '记忆', terms: ['agent memory', 'long-term memory', 'episodic memory', 'memory system', 'retrieval-augmented', 'rag ', 'context management', 'context compression']},
{ id: 'sandbox', weight: 14, label: '沙箱', terms: ['sandbox', 'code execution environment', 'isolated execution', 'container isolation', 'execution environment']},
{ id: 'evaluation', weight: 7, label: '评测', terms: ['benchmark', 'evaluation', 'evaluating', 'eval harness', 'agent benchmark', 'verifier', 'reward model']},
{ id: 'multi-agent', weight: 12, label: '多智能体', terms: ['multi-agent', 'multiagent', 'agent collaboration', 'agent communication', 'agent-to-agent', 'a2a ']},
];

const SURVEY_RE = /\b(survey|review|overview|taxonomy|meta-analysis|systematic literature)\b/i;
const ANOMALY_VELOCITY_WEEK = 300; // weekly citation-velocity anomaly line
const ANOMALY_CITATIONS_YOUNG = 50_000; // citation anomaly line within one year of publication

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const logScale = (v, cap) => clamp01(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + cap));
const clean = (s) => String(s?? '').replace(/\s+/g, ' ').trim();
const unesc = (s) => String(s?? '')
.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
.replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
.replace(/&amp;/g, '&');

async function fetchTimeout(url, opts = {}, ms = 30_000) {
const ctl = new AbortController();
const t = setTimeout(() => ctl.abort(), ms);
try { return await fetch(url, {...opts, signal: ctl.signal, headers: {...UA,...(opts.headers?? {})}});}
finally { clearTimeout(t);}
}

// ---------- arXiv main pool ----------
function parseArxivAtom(xml) {
const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g)?? [];
const out = [];
for (const e of entries) {
const idM = e.match(/<id>https?:\/\/arxiv\.org\/abs\/([^<]+)<\/id>/);
const titleM = e.match(/<title>([\s\S]*?)<\/title>/);
if (!idM ||!titleM) continue;
const arxivId = idM[1].replace(/v\d+$/, '');
const summary = clean(unesc(e.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?? ''));
const comment = clean(unesc(e.match(/<arxiv:comment[^>]*>([\s\S]*?)<\/arxiv:comment>/)?.[1]?? ''));
const authors = [...e.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)].map((m) => clean(unesc(m[1])));
const categories = [...e.matchAll(/<category term="([^"]+)"/g)].map((m) => m[1]);
const doi = e.match(/<arxiv:doi[^>]*>([^<]+)<\/arxiv:doi>/)?.[1]?.trim() || null;
out.push({
arxivId, title: clean(unesc(titleM[1])), abstract: summary, comment,
authors, categories, doi,
publishedAt: e.match(/<published>([^<]+)<\/published>/)?.[1]?? null,
url: `https://arxiv.org/abs/${arxivId}`,
source: 'arxiv',
});
}
return out;
}

async function fetchArxivByIds(ids) {
const url = 'https://export.arxiv.org/api/query?id_list=' + ids.map(encodeURIComponent).join(',');
const res = await fetchTimeout(url);
if (!res.ok) throw new Error(`arXiv id_list HTTP ${res.status}`);
return parseArxivAtom(await res.text());
}

async function fetchArxivPool(cfg) {
const cats = cfg.arxivCategories?? ['cs.AI', 'cs.CL', 'cs.LG', 'cs.SE'];
const q = cats.map((c) => `cat:${c}`).join(' OR ');
const max = cfg.arxivMaxResults?? 200;
const url = 'https://export.arxiv.org/api/query?search_query=' + encodeURIComponent(q)
+ `&sortBy=submittedDate&sortOrder=descending&start=0&max_results=${max}`;
const res = await fetchTimeout(url);
if (!res.ok) throw new Error(`arXiv HTTP ${res.status}`);
return parseArxivAtom(await res.text());
}

// ---------- Semantic Scholar: batch citation fill (reliable) + search optional pool ----------
const S2_FIELDS = 'title,abstract,citationCount,influentialCitationCount,externalIds,publicationDate,venue,url,authors';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function s2Batch(arxivIds) {
// Unauthenticated shared rate-limit pool: small shards + spacing + 429 backoff retries; still failing, the caller degrades
const map = new Map();
for (let i = 0; i < arxivIds.length; i += 20) {
const chunk = arxivIds.slice(i, i + 20);
let res = null;
for (let attempt = 0; attempt < 3; attempt++) {
res = await fetchTimeout(
`https://api.semanticscholar.org/graph/v1/paper/batch?fields=${S2_FIELDS}`,
{ method: 'POST', headers: { 'Content-Type': 'application/json', ...S2_HEADERS },
body: JSON.stringify({ ids: chunk.map((id) => `ARXIV:${id}`) }) });
if (res.status !== 429) break;
if (attempt < 2) await sleep(attempt === 0 ? 5000 : 15000);
}
if (res.status === 400) {
// No ID in the batch is indexed by Semantic Scholar yet (common for new papers): record as no data, not a fault
continue;
}
if (!res.ok) throw new Error(`Semantic Scholar batch HTTP ${res.status}`);
const data = await res.json();
data.forEach((p, j) => { if (p) map.set(chunk[j], p); });
if (i + 20 < arxivIds.length) await sleep(1100);
}
return map;
}

async function s2SearchPool(cfg) {
// The unauthenticated search API shares a rate-limit pool and often returns 429; failures degrade via the caller with a label.
const queries = cfg.s2Queries?? ['LLM agent tool use', 'multi-agent systems benchmark'];
const out = [];
for (const query of queries) {
const url = 'https://api.semanticscholar.org/graph/v1/paper/search?query=' + encodeURIComponent(query)
+ `&limit=20&fields=${S2_FIELDS}&sort=citationCount:desc`;
const res = await fetchTimeout(url, { headers: S2_HEADERS });
if (!res.ok) throw new Error(`Semantic Scholar search HTTP ${res.status}`);
for (const p of (await res.json()).data?? []) {
const arxivId = p.externalIds?.ArXiv?? null;
if (!arxivId ||!p.title) continue;
out.push({
arxivId, title: clean(p.title), abstract: clean(p.abstract?? ''), comment: '',
authors: (p.authors?? []).map((a) => a.name).filter(Boolean),
categories: [], doi: p.externalIds?.DOI?? null,
publishedAt: p.publicationDate?? null,
url: `https://arxiv.org/abs/${arxivId}`, source: 'semantic-scholar',
venue: p.venue || null,
citations: p.citationCount?? null,
influentialCitations: p.influentialCitationCount?? null,
});
}
}
return out;
}

// ---------- signals and scoring ----------
function themeHits(p) {
const text = ` ${p.title} ${p.abstract} `.toLowerCase();
const title = ` ${p.title} `.toLowerCase();
const hits = [];
for (const th of PAPER_THEMES) {
const terms = th.terms.filter((t) => text.includes(t));
if (terms.length) {
hits.push({ id: th.id, label: th.label, terms, weight: th.weight,
inTitle: th.terms.some((t) => title.includes(t)) });
}
}
return hits;
}

function themeScoreOf(p) {
// Scarce topics (tool governance/sandbox) weigh more than broad ones (evaluation/agent runtime); title hits add bonus
const raw = p.themes.reduce((a, h) =>
a + h.weight + (h.inTitle ? 4 : 0) + Math.min(2, h.terms.length - 1), 0);
return Math.min(30, raw);
}

function isClickbait(title) {
if (/[!！]{2,}|\?{2,}/.test(title)) return true;
const letters = title.replace(/[^A-Za-z]/g, '');
return letters.length > 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7;
}

function codeRepoOf(p) {
const m = `${p.abstract} ${p.comment}`.match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/);
if (!m) return null;
const fullName = m[1].replace(/\.git$/, '').replace(/[).,]+$/, '');
return fullName.includes('/')? { fullName, url: `https://github.com/${fullName}`}: null;
}

async function fetchCodeStars(fullName) {
try {
const headers = { Accept: 'application/vnd.github+json'};
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
const res = await fetchTimeout(`https://api.github.com/repos/${fullName}`, { headers}, 15_000);
if (!res.ok) return null;
const d = await res.json();
return typeof d.stargazers_count === 'number'? d.stargazers_count: null;
} catch { return null;}
}

function reasonFor(p, hits) {
// One-line public-value statement: topic + extracted first abstract sentence (original wording, truncation marked with ellipsis)
const theme = hits.map((h) => h.label).join(' / ') || '相关方向';
const first = clean(p.abstract).split(/(?<=[.!?])\s+/)[0]?? '';
const clause = first.length > 140? first.slice(0, 140).replace(/\s+\S*$/, '') + '…': first;
return clause? `聚焦${theme}：${clause}`: `聚焦${theme}，详见论文摘要。`;
}

// Main entry: returns { top, snapshots, source, note }
// history/today are passed in by generate.mjs; citedByTexts is the day's selected + Skills description text
export async function fetchPapersBoard(config, history, today, citedByTexts = []) {
const cfg = config.papers?? {};
if (cfg.enabled === false) return { top: [], snapshots: {}, source: 'disabled', note: null};
const now = new Date(today + 'T00:00:00Z');
const lookbackDays = cfg.lookbackDays?? 14;

let pool = [];
const sourceNotes = [];
// Manual inclusions: targeted fetch and marking; fetch failure degrades explicitly, no fabricated items
const manualEntries = (cfg.manualInclude ?? []).filter((m) =>
m?.arxivId && (!m.expiresOn || m.expiresOn >= today));
const manualById = new Map(manualEntries.map((m) => [String(m.arxivId), m]));
if (manualEntries.length) {
try {
const manual = await fetchArxivByIds([...manualById.keys()]);
for (const p of manual) {
p.source = 'manual';
p.manualReason = manualById.get(p.arxivId)?.reason ?? null;
pool.push(p);
}
const missing = [...manualById.keys()].filter((id) => !manual.some((p) => p.arxivId === id));
if (missing.length) sourceNotes.push(`人工纳入论文 arXiv:${missing.join('、')} 未能从 arXiv 取得，本期未纳入`);
console.log(`Papers manual inclusions: ${manual.length}/${manualEntries.length}`);
} catch (e) {
sourceNotes.push(`人工纳入论文抓取暂不可用（${e.message}），本期未纳入`);
console.warn('Papers manual inclusion failed:', e.message);
}
}
try {
const arxivPool = await fetchArxivPool(cfg);
const seenIds = new Set(pool.map((p) => p.arxivId));
pool.push(...arxivPool.filter((p) => !seenIds.has(p.arxivId)));
console.log(`Papers arXiv main pool: ${arxivPool.length}`);
} catch (e) { sourceNotes.push(`arXiv 主池暂不可用（${e.message}）`); console.warn('Papers arXiv failed:', e.message);}

try {
const extra = await s2SearchPool(cfg);
const seen = new Set(pool.map((p) => p.arxivId));
pool.push(...extra.filter((p) =>!seen.has(p.arxivId)));
console.log(`Papers Semantic Scholar optional pool: ${extra.length} new candidates`);
} catch (e) {
sourceNotes.push('Semantic Scholar 主题检索暂不可用（未认证接口限流），本期以 arXiv 主池 + 引用补全为准');
console.warn('Papers S2 search degraded:', e.message);
}
if (!pool.length) return { top: [], snapshots: {}, source: 'fallback', note: sourceNotes.join('；') || null};

// Filter: surveys / clickbait / duplicates / too old. The S2 pool is searched by citationCount and returns
// old highly-cited classics whose citation totals would crush the day's new papers and turn the daily
// recommendation into a classics carousel, contradicting the recent-7-day citation-growth standard, so S2 candidates get an age cap
// (default 180 days, configurable via papers.s2MaxAgeDays); the growth signal relies on self-built
// snapshot diffs, not on totals, for selection.
const seenTitle = new Set();
const candidates = [];
for (const p of pool) {
const key = p.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
if (seenTitle.has(key)) continue;
seenTitle.add(key);
if (p.source !== 'manual' && (SURVEY_RE.test(p.title) || isClickbait(p.title))) continue;
const ageDays = p.publishedAt? (now - new Date(p.publishedAt)) / DAY: null;
if (p.source === 'arxiv' && ageDays!= null && ageDays > lookbackDays) continue;
if (p.source === 'semantic-scholar' && ageDays!= null && ageDays > (cfg.s2MaxAgeDays?? 180)) continue;
p.ageDays = ageDays == null? null: Math.max(0, Math.round(ageDays));
p.themes = themeHits(p);
candidates.push(p);
}

// Citation fill: pre-rank by topic/freshness/code and query only the top 40, to bound requests against the rate-limit pool
for (const p of candidates) {
p.codeRepo = codeRepoOf(p);
p.preScore = themeScoreOf(p)
+ (p.ageDays == null ? 0 : 10 * clamp01(1 - p.ageDays / 30))
+ (p.codeRepo ? 5 : 0);
}
const toEnrich = candidates
.filter((p) => p.themes.length || p.source === 'semantic-scholar' || p.source === 'manual')
.sort((a, b) => (b.source === 'manual') - (a.source === 'manual') || b.preScore - a.preScore).slice(0, 40);
let s2 = new Map();
try {
s2 = await s2Batch([...new Set(toEnrich.map((p) => p.arxivId))]);
if (!s2.size) sourceNotes.push('Semantic Scholar 尚未收录本期新论文，引用信号积累中，本期按主题与时效排序');
} catch (e) {
sourceNotes.push('Semantic Scholar 引用补全暂不可用，本期引用信号缺失、仅按主题与时效排序');
console.warn('Papers S2 batch degraded:', e.message);
}
for (const p of candidates) {
const hit = s2.get(p.arxivId);
if (hit) {
p.citations = hit.citationCount?? p.citations?? null;
p.influentialCitations = hit.influentialCitationCount?? p.influentialCitations?? null;
p.venue = p.venue?? (hit.venue || null);
if (!p.abstract && hit.abstract) p.abstract = clean(hit.abstract);
}
p.citations??= null;
p.influentialCitations??= null;
}

// Citation velocity: diff against the latest papersSnapshots, normalized to per-week; null on day one
const prev = [...history].filter((h) => h.date < today && h.papersSnapshots)
.sort((a, b) => b.date.localeCompare(a.date))[0];
const velocityOf = (p) => {
const old = prev?.papersSnapshots?.[p.arxivId];
if (!old || p.citations == null || old.citations == null) return null;
const days = Math.max(1, Math.round((new Date(today) - new Date(prev.date)) / DAY));
return Math.round(((p.citations - old.citations) / days) * 7);
};

const citedText = citedByTexts.join('\n');
for (const p of candidates) {
p.citationVelocityWeek = velocityOf(p);
p.citedByBoard = citedText.includes(p.arxivId);
const themeScore = themeScoreOf(p);
const citationScore = p.citations == null? 0: 25 * logScale(p.citations, 5000);
const velocityScore = p.citationVelocityWeek == null? 0: 25 * logScale(Math.max(0, p.citationVelocityWeek), 200);
const influentialScore = p.influentialCitations == null? 0: 10 * logScale(p.influentialCitations, 500);
const recencyScore = p.ageDays == null? 0: 10 * clamp01(1 - p.ageDays / 30);
p.scoreBreakdown = {
theme: +themeScore.toFixed(1), citations: +citationScore.toFixed(1),
velocity: +velocityScore.toFixed(1), influential: +influentialScore.toFixed(1),
recency: +recencyScore.toFixed(1), code: p.codeRepo? 5: 0,
};
p.score = +Object.values(p.scoreBreakdown).reduce((a, b) => a + b, 0).toFixed(1);
p.anomaly = (p.citationVelocityWeek?? 0) > ANOMALY_VELOCITY_WEEK
|| (p.ageDays!= null && p.ageDays < 365 && (p.citations?? 0) > ANOMALY_CITATIONS_YOUNG);
}

const ranked = candidates
.filter((p) => p.source === 'manual' || p.themes.length > 0 || (p.citationVelocityWeek?? 0) > 0 || p.citedByBoard)
.sort((a, b) => b.score - a.score
|| (b.citations ?? 0) - (a.citations ?? 0)
|| String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')));
console.log(`Papers candidates: ${candidates.length} after filtering, ${ranked.length} with topic/signal hits`);
if (!ranked.length) return { top: [], snapshots: {}, source: 'fallback', note: sourceNotes.join('；') || null};

// Snapshot: citation counts for the top 100 candidates, for next-day velocity (values and IDs only)
const snapshots = {};
for (const p of ranked.slice(0, 100)) {
if (p.citations!= null) snapshots[p.arxivId] = { citations: p.citations};
}

// No repeats of papers selected within the last historyExcludeDays days; relaxed when short
const topCount = cfg.topCount?? 5;
const recent = new Set(
history.filter((h) => h.date < today && (now - new Date(h.date)) / DAY < (config.historyExcludeDays?? 60))
.flatMap((h) => (h.papersTop?? []).map((p) => p.arxivId)),
);
let picked = ranked.filter((p) =>!recent.has(p.arxivId));
if (picked.length < topCount) picked = ranked;
// Manual inclusions pin for one issue: those already selected recently are not pinned again; remaining slots fill by score
const pinned = ranked.filter((p) => p.source === 'manual' && !recent.has(p.arxivId));
const top = [...pinned, ...picked.filter((p) => !pinned.includes(p))].slice(0, topCount);

// Author-implementation repo stars (bonus evidence; queried only for selected papers, failure does not block)
await Promise.all(top.map(async (p) => {
if (p.codeRepo) p.codeRepo.stars = await fetchCodeStars(p.codeRepo.fullName);
}));

const shapePaper = (p) => ({
arxivId: p.arxivId, title: p.title, url: p.url,
doi: p.doi?? null, doiUrl: p.doi? `https://doi.org/${p.doi}`: null,
authors: p.authors.slice(0, 6), authorCount: p.authors.length,
categories: p.categories, venue: p.venue?? null,
publishedAt: p.publishedAt, ageDays: p.ageDays,
themes: p.themes.map((h) => h.label),
citations: p.citations, influentialCitations: p.influentialCitations,
citationVelocityWeek: p.citationVelocityWeek,
citedByBoard: p.citedByBoard,
codeRepo: p.codeRepo? {...p.codeRepo, stars: p.codeRepo.stars?? null}: null,
score: p.score, scoreBreakdown: p.scoreBreakdown, anomaly: p.anomaly,
manual: p.source === 'manual',
reason: p.manualReason || reasonFor(p, p.themes),
source: p.source,
});
const shaped = top.map(shapePaper);
const catalog = ranked.slice(0, 100).map(shapePaper);
console.log(`Papers top ${shaped.length}: ` + shaped.map((p) => `${p.arxivId} (score ${p.score})`).join(' / '));
return { top: shaped, catalog, snapshots, source: 'arxiv+s2', note: sourceNotes.join('；') || null};
}

// ---------- rendering (same design language as the main site: grey-scale row list, no decoration) ----------
export function papersSignalText(p, fmtFull) {
const parts = [];
if (p.manual) parts.push('人工纳入');
if (p.citationVelocityWeek!= null) parts.push(`引用增速 约 +${fmtFull(p.citationVelocityWeek)}/周`);
if (p.citations!= null) parts.push(`引用 ${fmtFull(p.citations)}`);
if (p.influentialCitations) parts.push(`有影响力引用 ${fmtFull(p.influentialCitations)}`);
if (p.citedByBoard) parts.push('被当日精选/Skills 榜引用');
if (p.themes?.length) parts.push(`主题 ${p.themes.join(' / ')}`);
return parts.join(' · ') || '信号数据暂缺';
}

export function papersRowHtml(p, i, esc, fmtFull) {
const authors = p.authors?.length
? p.authors.join(', ') + (p.authorCount > p.authors.length? ' 等': ''): '';
const themes = p.themes ?? [];
const rowId = `paper-${String(p.arxivId || '').replace(/[^a-zA-Z0-9-]/g, '-')}`;
const searchText = `${p.title} ${authors} ${themes.join(' ')} ${(p.categories ?? []).join(' ')} ${p.arxivId}`.toLowerCase();
const attrs = ` id="${esc(rowId)}" data-search="${esc(searchText)}" data-themes="${esc(themes.join(' '))}" data-score="${p.score ?? 0}" data-citations="${p.citations ?? 0}" data-date="${esc(String(p.publishedAt ?? '').slice(0, 10))}"`;
const meta = [
p.publishedAt? String(p.publishedAt).slice(0, 10): null,
p.venue, (p.categories?? []).join(' '),
`评分 ${p.score}`,
].filter(Boolean).join(' · ');
const code = p.codeRepo
? ` · 作者实现 <a href="${esc(p.codeRepo.url)}">${esc(p.codeRepo.fullName)}</a>${p.codeRepo.stars!= null? `（stars ${fmtFull(p.codeRepo.stars)}，加分项）`: '（加分项）'}`
: '';
const actions = `<div class="item-actions" aria-label="个人阅读状态">${['saved','later','read'].map((status) => `<button type="button" data-collection-action="${status}" data-item-key="paper:${esc(p.arxivId)}" data-item-type="paper" data-item-title="${esc(p.title)}" data-item-url="${esc(p.url)}" data-item-description="${esc(p.reason || '')}" aria-pressed="false">${status === 'saved' ? '收藏' : status === 'later' ? '稍后读' : '已读'}</button>`).join('')}</div>`;
return `<div class="row paper-row"${attrs}><span class="rank">#${i}</span>
<a class="name" href="${esc(p.url)}">${esc(p.title)}</a>${p.anomaly? '<span class="warn">异常量级 · 需人工核验</span>': ''}
<span class="meta">${esc(meta)}</span>
<span class="d">${authors? esc(authors) + ' · ': ''}arXiv:${esc(p.arxivId)}${p.doiUrl? ` · <a href="${esc(p.doiUrl)}">DOI</a>`: ''}${code}</span>
<span class="d">信号：${esc(papersSignalText(p, fmtFull))}</span>
<span class="d">推荐原因：${esc(p.reason)}</span>${actions}</div>`;
}

export const PAPERS_NOTE = '口径：候选池为 arXiv cs.AI / cs.CL / cs.LG / cs.SE 近期新论文，加 Semantic Scholar 主题检索的引用候选（该接口未认证常限流，失败时页面标注降级），以及配置中人工纳入的指定论文（信号行明示「人工纳入」，只进一期）。信号以文献自身为主：引用增速（Semantic Scholar 引用数的每日快照差值，积累一天后显示）与引用总量、有影响力引用、被当日精选/Skills 榜直接引用、主题命中公共关注面（agent 运行时 / 工具治理 / 记忆 / 沙箱 / 评测 / 多智能体）；作者公开实现代码只作加分并标注为作者实现。纯综述、标题党、重复篇目排除；引用异常量级打标记请人工核验。每篇展示论文链接、命中信号数值与一句话推荐原因，评分构成透明可核。';

export function papersHomeSection(papersTop, esc, fmtFull) {
if (!papersTop?.length) return '';
// Home magazine card: source line (arXiv, date, score) + large title + recommendation reason; the Papers page keeps the row table
const card = (p, i) => `<article class="mag-card">
<p class="src-line">arXiv:${esc(p.arxivId)}${p.publishedAt ? ` · ${esc(String(p.publishedAt).slice(0, 10))}` : ''} · #${i + 1} · 评分 ${p.score}${p.manual ? ' · 人工纳入' : ''}</p>
<h3 class="mag-title"><a href="${esc(p.url)}">${esc(p.title)}</a>${p.anomaly ? '<span class="warn">异常量级 · 需人工核验</span>' : ''}</h3>
<p class="mag-summary">${esc(p.reason)}</p>
<p class="mag-meta">信号：${esc(papersSignalText(p, fmtFull))}</p>
<div class="item-actions" aria-label="个人阅读状态">${['saved','later','read'].map((status) => `<button type="button" data-collection-action="${status}" data-item-key="paper:${esc(p.arxivId)}" data-item-type="paper" data-item-title="${esc(p.title)}" data-item-url="${esc(p.url)}" data-item-description="${esc(p.reason || '')}" aria-pressed="false">${status === 'saved' ? '收藏' : status === 'later' ? '稍后读' : '已读'}</button>`).join('')}</div>
</article>`;
return `
<section id="papers"><div class="section-head"><h2>Papers · 文献推荐前三</h2><a class="browse" href="papers/index.html">Papers 独立浏览 →</a>
<p class="section-note">每日文献推荐，每日前五见 <a href="papers/index.html">Papers 页</a>（RSS：<a href="papers.xml">papers.xml</a>）。</p></div>
<div class="mag-grid">${papersTop.slice(0, 3).map(card).join('')}</div>
</section>`;
}

export function papersPageBody(papersTop, papersNote, today, esc, fmtFull, papersCatalog = []) {
const head = `<details class="note-fold"><summary>口径说明</summary><p class="section-note">${esc(PAPERS_NOTE)}</p>`
+ (papersNote? `<p class="section-note">本期数据源说明：${esc(papersNote)}。</p>`: '') + '</details>';
const catalog = papersCatalog?.length ? papersCatalog : (papersTop ?? []);
if (!catalog.length) {
return head + '<p style="color:var(--muted)">今日文献数据暂时不可用，未编造推荐。请稍后刷新。</p>';
}
const themes = [...new Set(catalog.flatMap((p) => p.themes ?? []))].sort().slice(0, 12);
const bar = `<div class="filterbar" role="search"><input type="search" id="paper-q" placeholder="搜索论文、作者或 arXiv ID" aria-label="筛选论文">
${themes.map((t) => `<button type="button" data-paper-theme="${esc(t)}" aria-pressed="false">${esc(t)}</button>`).join('')}
<select id="paper-sort" aria-label="论文排序"><option value="score">综合评分</option><option value="citations">引用数</option><option value="date">发表日期</option></select><span class="filter-count" id="paper-count"></span></div>`;
const script = `<script>(function(){var PAGE=20,rows=[].slice.call(document.querySelectorAll('.paper-row')),q=document.getElementById('paper-q'),sort=document.getElementById('paper-sort'),count=document.getElementById('paper-count'),empty=document.getElementById('paper-empty'),more=document.getElementById('paper-more'),theme='',limit=PAGE;
function apply(reset){if(reset)limit=PAGE;var needle=q.value.trim().toLowerCase(),shown=0;rows.forEach(function(r){var ok=(!needle||r.dataset.search.indexOf(needle)>-1)&&(!theme||(' '+r.dataset.themes+' ').indexOf(' '+theme+' ')>-1);if(ok){shown++;r.hidden=shown>limit}else r.hidden=true});count.textContent=shown+' / '+rows.length+' 篇';empty.hidden=shown>0;more.hidden=shown<=limit;if(shown>limit)more.textContent='显示更多（已显示 '+Math.min(shown,limit)+' / '+shown+' 篇）'}
document.querySelectorAll('[data-paper-theme]').forEach(function(b){b.onclick=function(){theme=theme===b.dataset.paperTheme?'':b.dataset.paperTheme;document.querySelectorAll('[data-paper-theme]').forEach(function(x){x.setAttribute('aria-pressed',String(x.dataset.paperTheme===theme))});apply(true)}});
q.addEventListener('input',function(){apply(true)});
more.addEventListener('click',function(){limit+=PAGE;apply(false)});
sort.onchange=function(){var key=sort.value,parent=rows[0]&&rows[0].parentNode;if(!parent)return;rows.sort(function(a,b){if(key==='date')return b.dataset.date.localeCompare(a.dataset.date);return (+b.dataset[key])-(+a.dataset[key])}).forEach(function(r){parent.appendChild(r)});apply(true)};apply(true);})();</script>`;
return head + bar + `<div id="paper-list">${catalog.map((p, i) => papersRowHtml(p, i + 1, esc, fmtFull)).join('')}</div>`
+ '<p class="section-note" id="paper-empty" data-empty="paper" role="status" hidden>没有匹配的论文。清空搜索词或取消主题筛选即可恢复。</p>'
+ '<button type="button" class="load-more" id="paper-more" hidden></button>' + script
+ `<p class="section-note" style="margin-top:24px">当前目录展示评分靠前的 ${catalog.length} 篇候选，默认每次显示 20 篇；首页与 RSS 仍按每日前五发布。订阅：<a href="../papers.xml">Papers RSS</a>。</p>`;
}

export function papersFeedXml(history, papersTop, today, config, esc, fmtFull, now) {
const entries = [...history].filter((h) => h.papersTop?.length).reverse();
if (papersTop?.length &&!entries.some((h) => h.date === today)) {
entries.unshift({ date: today, papersTop});
}
const items = entries.map((h) => {
const lines = h.papersTop.map((p, i) =>
`#${i + 1} ${p.title}${p.anomaly? '': ''}（arXiv:${p.arxivId} · 评分 ${p.score}）\n信号：${papersSignalText(p, fmtFull)}\n推荐原因：${p.reason}\n${p.url}${p.codeRepo? `\n作者实现：${p.codeRepo.url}`: ''}`);
return ` <item>
<title>${esc(h.date)} 文献推荐前${h.papersTop.length} · ${esc(h.papersTop[0].title)}</title>
<link>${esc((config.site.url || '') + 'papers/')}</link>
<guid isPermaLink="false">rotd-${esc(h.date)}-papers</guid>
<pubDate>${new Date(h.date + 'T01:00:00Z').toUTCString()}</pubDate>
<description>${esc(lines.join('\n\n'))}</description>
</item>`;
}).join('\n');
return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>Papers 文献推荐 · ${esc(config.site.title)}</title>
<link>${esc((config.site.url || 'https://github.com/') + 'papers/')}</link>
<description>每日文献推荐：引用增速、被引用关系与主题命中信号，附一句话推荐原因</description>
<language>${esc(config.site.language)}</language>
<lastBuildDate>${now.toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}
