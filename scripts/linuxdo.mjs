// linux.do treasure posts — zero dependencies (Node 20+ built-in fetch)
//
// Sources: the two feeds https://linux.do/latest.rss and https://linux.do/top.rss
// RSS (structured: title / category / publish time / reply count / first-post summary / link).
// Cloud datacenter IPs may be blocked by Cloudflare (403) or fail to connect: when either source is unreachable,
// degrade with a named status (the status line goes into the page section and the generation log); never silently disappear, never fabricate posts,
// no retries, no bypassing. When the other source is reachable, posts still ship with the missing source named.
// Selection: only keyword hits in five categories — AI tools and models / open-source projects / dev efficiency /
// free resources and perks / pitfalls and safety — are eligible; every item must carry a value reason (matched categories + reply count);
// per-source quota cap, total cap 10, quality over quantity; filler/chat/help-seeking titles are excluded;
// latest/top overlaps are deduplicated by normalized link, keeping the one with more replies.

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; repository-of-the-day; daily static generation)', Accept: 'application/rss+xml, application/xml, text/xml' };

export const LINUXDO_SOURCES = [
  { id: 'latest', label: 'latest', url: 'https://linux.do/latest.rss' },
  { id: 'top', label: 'top', url: 'https://linux.do/top.rss' },
];

const THEMES = [
  { id: 'ai', label: 'AI 工具与模型', terms: ['ai', 'gpt', 'claude', 'gemini', 'llm', '大模型', '模型', '智能体', 'agent', 'cursor', 'codex', 'copilot', '提示词', 'prompt', 'mcp', 'rag', 'embedding', '推理', '微调'] },
  { id: 'oss', label: '开源项目', terms: ['开源', 'github', '自托管', 'self-host', 'docker', '部署', '源码'] },
  { id: 'dev', label: '开发效率', terms: ['开发', '编程', '代码', '效率', '工具', '插件', '扩展', '脚本', '自动化', '工作流', 'ide', '编辑器', '终端', 'cli'] },
  { id: 'free', label: '免费资源与福利', terms: ['免费', '福利', '白嫖', '优惠', '额度', '公益', '赠送', '领取', '资源'] },
  { id: 'safety', label: '避坑与安全', terms: ['避坑', '安全', '漏洞', '封号', '风控', '隐私', '诈骗', '警告', '注意', '翻车'] },
];
const NOISE_RE = /(灌水|闲聊|签到|打卡|求助|求教|有没有人|水贴|日常|吐槽|相亲|交友)/;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const unesc = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&amp;/g, '&');
const stripTags = (s) => clean(unesc(String(s ?? '').replace(/<[^>]+>/g, ' ')));

export function normalizeLink(link) {
  try {
    const u = new URL(link);
    u.search = ''; u.hash = '';
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch { return clean(link).toLowerCase(); }
}

// Discourse RSS item: title/link/pubDate/category/description (first-post summary,
// often containing meta text such as the reply count). Reply count is extracted from the summary text on a best-effort basis; null when not found, never fabricated.
export function parseLinuxdoRss(xml, sourceId) {
  const items = String(xml ?? '').match(/<item>[\s\S]*?<\/item>/g) ?? [];
  const out = [];
  for (const it of items) {
    const title = stripTags(it.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '');
    const link = clean(unesc(it.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? ''));
    if (!title || !link) continue;
    const category = stripTags(it.match(/<category[^>]*>([\s\S]*?)<\/category>/)?.[1] ?? '') || null;
    const pubDate = clean(it.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '') || null;
    const summary = stripTags(it.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? '').slice(0, 280);
    const repliesM = summary.match(/(\d+)\s*(?:个)?回复/) || summary.match(/replies?\s*[:：]?\s*(\d+)/i);
    out.push({
      title, link, category, pubDate, summary,
      replies: repliesM ? parseInt(repliesM[1], 10) : null,
      source: sourceId,
    });
  }
  return out;
}

export function scorePost(p) {
  const text = `${p.title} ${p.category ?? ''} ${p.summary}`.toLowerCase();
  if (NOISE_RE.test(p.title)) return null;
  const hits = THEMES.filter((t) => t.terms.some((term) => text.includes(term)));
  if (!hits.length) return null;
  const reason = `命中「${hits.map((h) => h.label).join('、')}」`
    + (p.replies != null ? `，${p.replies} 回复` : '')
    + (p.category ? `，分类 ${p.category}` : '');
  return { ...p, themes: hits.map((h) => h.label), reason, score: hits.length * 10 + Math.min(20, p.replies ?? 0) };
}

export function selectPosts(bySource, { topCount = 10, perSourceQuota = 6 } = {}) {
  const picked = new Map(); // normalizeLink -> post (keep the one with more replies)
  for (const posts of Object.values(bySource)) {
    const scored = posts.map(scorePost).filter(Boolean)
      .sort((a, b) => b.score - a.score).slice(0, perSourceQuota);
    for (const p of scored) {
      const key = normalizeLink(p.link);
      const prev = picked.get(key);
      if (!prev || (p.replies ?? 0) > (prev.replies ?? 0)) picked.set(key, p);
    }
  }
  return [...picked.values()].sort((a, b) => b.score - a.score).slice(0, topCount);
}

async function fetchSource(src, fetchFn) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetchFn(src.url, { headers: UA, signal: ctl.signal });
    if (!res.ok) return { id: src.id, ok: false, status: res.status, note: `源不可达（HTTP ${res.status}）已跳过` };
    const xml = await res.text();
    const posts = parseLinuxdoRss(xml, src.id);
    if (!posts.length) return { id: src.id, ok: false, status: res.status, note: '源已响应但 RSS 无条目，已跳过' };
    return { id: src.id, ok: true, status: res.status, posts };
  } catch (e) {
    return { id: src.id, ok: false, status: null, note: `源不可达（${e.name === 'AbortError' ? '超时' : '连接失败'}）已跳过` };
  } finally { clearTimeout(t); }
}

// Returns { top, statuses, note }; statuses name each source, note is the page status line.
export async function fetchLinuxdoBoard(config, fetchFn = fetch) {
  const cfg = config.linuxdo ?? {};
  if (cfg.enabled === false) return { top: [], statuses: [], note: 'linux.do 宝藏帖已在配置中关闭。' };
  const results = [];
  for (const src of LINUXDO_SOURCES) results.push(await fetchSource(src, fetchFn));
  const bySource = {};
  for (const r of results) if (r.ok) bySource[r.id] = r.posts;
  const top = selectPosts(bySource, { topCount: cfg.topCount ?? 10, perSourceQuota: cfg.perSourceQuota ?? 6 });
  const statuses = results.map((r) => ({ id: r.id, ok: r.ok, status: r.status, note: r.ok ? `已拉取 ${r.posts.length} 条` : r.note }));
  const failed = statuses.filter((s) => !s.ok);
  const note = failed.length
    ? `linux.do ${failed.map((s) => `${s.id} ${s.note}`).join('；')}。`
      + (top.length ? '其余源照常筛选。' : '当日无宝藏帖数据，不编造。')
    : `linux.do latest + top 两源已拉取，筛选入选 ${top.length} 条。`;
  for (const s of statuses) console.log(`linux.do ${s.id}：${s.note}`);
  console.log(`linux.do treasure posts selected: ${top.length}`);
  return { top, statuses, note };
}

export function linuxdoHomeSection(board, esc) {
  const rows = board.top.map((p, i) => `<div class="row"><span class="rank">#${i + 1}</span><a class="name" href="${esc(p.link)}">${esc(p.title)}</a><span class="meta">linux.do · ${esc(p.source)}${p.category ? ' · ' + esc(p.category) : ''}${p.replies != null ? ' · ' + p.replies + ' 回复' : ''}</span><span class="d">${esc(p.reason)}${p.summary ? '。' + esc(p.summary.slice(0, 120)) : ''}</span></div>`).join('');
  return `
<section id="linuxdo"><div class="section-head"><h2>宝藏帖 · linux.do</h2>
<p class="section-note">每日从 linux.do latest 与 top 两条 RSS 筛选：AI 工具与模型、开源项目、开发效率、免费资源、避坑安全，每条标注入选理由，宁缺毋滥上限 10 条，并入本站 RSS 一条订阅。${esc(board.note)}</p></div>
${rows || '<p class="section-note">当日无入选宝藏帖（源状态见上方说明）。</p>'}
</section>`;
}

export function linuxdoFeedItems(board, date, esc) {
  if (!board.top.length) {
    return `  <item>
    <title>${esc(date)} 宝藏帖 · linux.do 源状态</title>
    <link>https://linux.do/</link>
    <guid isPermaLink="false">rotd-${esc(date)}-linuxdo-status</guid>
    <pubDate>${new Date(date + 'T01:30:00Z').toUTCString()}</pubDate>
    <description>${esc('来源 linux.do。' + board.note)}</description>
  </item>`;
  }
  return board.top.map((p) => `  <item>
    <title>宝藏帖 · ${esc(p.title)}</title>
    <link>${esc(p.link)}</link>
    <guid isPermaLink="false">rotd-${esc(date)}-linuxdo-${esc(normalizeLink(p.link).replace(/[^a-z0-9]+/g, '-').slice(-60))}</guid>
    <pubDate>${p.pubDate && !Number.isNaN(Date.parse(p.pubDate)) ? new Date(p.pubDate).toUTCString() : new Date(date + 'T01:30:00Z').toUTCString()}</pubDate>
    <description>${esc(`来源 linux.do（${p.source}）。入选理由：${p.reason}。${p.summary}`)}</description>
  </item>`).join('\n');
}
