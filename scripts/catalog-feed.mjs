// 源目录精选 — 零依赖（Node 20+ 内置 fetch）
//
// 源注册表唯一事实源在 liushu-plugin（plugins/rss/data/feeds.json），
// 本模块生成时拉取 raw 注册表，不复制一份，避免双份漂移。
// 子集：packs 含 top200 且 kind=article（视频/播客不进主 feed）。
// 每源每日限量（AI/工程分类 2 条、其余 1 条），链接归一去重，
// 总量封顶 30，逐篇条目并入本站 feed.xml 一条订阅。
// 关键词两类筛选（config.json 的 catalog.boostKeywords / blockKeywords，
// 改词表不改代码，逐步优化）：
//   boost 命中 → 增权（排序优先，命中词写入条目标注便于调词）；
//   block 命中 → 不显示，直接剔除。
// 只带标题 + 摘要 + 回链，不搬全文（社区/微信转载类同此）。
// 失败源具名进生成日志与栏目状态，不静默、不编造、不重试；
// 403/429 具名跳过。注册表拉取失败时整栏具名降级，不拖垮主站。

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; repository-of-the-day; daily static generation)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' };

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const unesc = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&amp;/g, '&');
// 先拆 CDATA、解实体再剥标签：顺序反了会把 <![CDATA[标题]]> 整段当标签
// 删掉，或把 &lt;p&gt; 解成残留标签文本。
const stripTags = (s) => clean(
  unesc(String(s ?? '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'))
    .replace(/<[^>]+>/g, ' '),
);

export function normalizeCatalogLink(link) {
  try {
    const u = new URL(link);
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|spm|from|ref|source)/i.test(k)) u.searchParams.delete(k);
    }
    u.hash = '';
    return u.toString().replace(/\/$/, '').toLowerCase();
  } catch { return clean(link).toLowerCase(); }
}

// RSS <item> 与 Atom <entry> 通用解析：标题/链接/时间/摘要，摘要截断。
export function parseFeedItems(xml) {
  const blocks = String(xml ?? '').match(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/g) ?? [];
  const out = [];
  for (const b of blocks) {
    const title = stripTags(b.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? '');
    let link = clean(unesc(b.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? ''));
    if (!link) link = clean(unesc(b.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? ''));
    if (!title || !link) continue;
    const dateRaw = clean(b.match(/<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/)?.[1] ?? '');
    const ts = dateRaw ? Date.parse(dateRaw) : NaN;
    const summary = stripTags(
      b.match(/<(?:description|summary)[^>]*>([\s\S]*?)<\/(?:description|summary)>/)?.[1]
      ?? b.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] ?? '',
    ).slice(0, 280);
    out.push({ title, link, summary, pubTs: Number.isNaN(ts) ? null : ts });
  }
  return out;
}

export function keywordHits(text, keywords) {
  const t = String(text ?? '').toLowerCase();
  return (keywords ?? []).filter((k) => k && t.includes(String(k).toLowerCase()));
}

// 纯函数筛选：block 剔除 → 时效过滤 → 每源限量 → 去重 → boost 增权排序 → 总量封顶。
// entries: [{ sourceTitle, category, items: [{title,link,summary,pubTs}] }]
export function selectCatalogEntries(entries, cfg = {}, now = Date.now()) {
  const totalLimit = cfg.totalLimit ?? 30;
  const weighted = new Set(cfg.weightedCategories ?? []);
  const quotaWeighted = cfg.perSourceQuota?.weighted ?? 2;
  const quotaDefault = cfg.perSourceQuota?.default ?? 1;
  const maxAgeMs = (cfg.maxAgeDays ?? 4) * 86_400_000;
  let blocked = 0;
  const picked = new Map(); // 归一链接 -> 条目
  for (const e of entries) {
    const quota = weighted.has(e.category) ? quotaWeighted : quotaDefault;
    const candidates = [];
    for (const it of e.items) {
      const text = `${it.title} ${it.summary}`;
      if (keywordHits(text, cfg.blockKeywords).length) { blocked += 1; continue; }
      if (it.pubTs != null && now - it.pubTs > maxAgeMs) continue; // 过期不进当日精选
      const boost = keywordHits(text, cfg.boostKeywords);
      candidates.push({
        ...it,
        sourceTitle: e.sourceTitle,
        category: e.category,
        boost,
        weighted: weighted.has(e.category),
        score: boost.length * 100 + (weighted.has(e.category) ? 10 : 0),
      });
    }
    candidates.sort((a, b) => b.score - a.score || (b.pubTs ?? 0) - (a.pubTs ?? 0));
    for (const c of candidates.slice(0, quota)) {
      const key = normalizeCatalogLink(c.link);
      const prev = picked.get(key);
      if (!prev || c.score > prev.score) picked.set(key, { ...c, guid: key });
    }
  }
  // boost 是增权不是过滤：命中条目占位封顶（默认 20/30），
  // 其余名额按分类权重与时效填，避免非命中条目永远进不来。
  const boostLimit = cfg.boostLimit ?? 20;
  const sorted = [...picked.values()]
    .sort((a, b) => b.score - a.score || (b.pubTs ?? 0) - (a.pubTs ?? 0));
  const boosted = sorted.filter((p) => p.boost.length).slice(0, boostLimit);
  const rest = sorted.filter((p) => !boosted.includes(p))
    .sort((a, b) => (b.weighted - a.weighted) || (b.pubTs ?? 0) - (a.pubTs ?? 0));
  const top = [...boosted, ...rest.slice(0, Math.max(0, totalLimit - boosted.length))]
    .sort((a, b) => b.score - a.score || (b.pubTs ?? 0) - (a.pubTs ?? 0));
  return { top, blocked };
}

async function fetchText(url, fetchFn, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers: UA, signal: ctl.signal, redirect: 'follow' });
    if (!res.ok) return { ok: false, status: res.status, note: `HTTP ${res.status}` };
    return { ok: true, status: res.status, text: await res.text() };
  } catch (e) {
    return { ok: false, status: null, note: e.name === 'AbortError' ? `超时 ${Math.round(timeoutMs / 1000)}s` : '连接失败' };
  } finally { clearTimeout(t); }
}

// 返回 { top, statuses, failed, blocked, note, sourceCount, okCount }
export async function fetchCatalogBoard(config, fetchFn = fetch) {
  const cfg = config.catalog ?? {};
  if (cfg.enabled === false) {
    return { top: [], statuses: [], failed: [], blocked: 0, sourceCount: 0, okCount: 0, note: '源目录精选已在配置中关闭。' };
  }
  const registryUrl = cfg.registryUrl
    ?? 'https://raw.githubusercontent.com/zenxene/liushu-plugin/main/plugins/rss/data/feeds.json';
  const reg = await fetchText(registryUrl, fetchFn, 20_000);
  if (!reg.ok) {
    const note = `源注册表拉取失败（${reg.note}），源目录精选已跳过，不编造。`;
    console.warn(`源目录精选：${note}`);
    return { top: [], statuses: [], failed: [{ title: '源注册表', note: reg.note }], blocked: 0, sourceCount: 0, okCount: 0, note };
  }
  let feeds;
  try { feeds = JSON.parse(reg.text).feeds ?? []; }
  catch {
    const note = '源注册表解析失败，源目录精选已跳过，不编造。';
    console.warn(`源目录精选：${note}`);
    return { top: [], statuses: [], failed: [{ title: '源注册表', note: '解析失败' }], blocked: 0, sourceCount: 0, okCount: 0, note };
  }
  const pack = cfg.pack ?? 'top200';
  const sources = feeds.filter((f) => (f.packs ?? []).includes(pack) && f.kind === (cfg.kind ?? 'article'));
  const concurrency = Math.max(1, cfg.concurrency ?? 12);
  const timeoutMs = cfg.timeoutMs ?? 8_000;
  const results = new Array(sources.length);
  let idx = 0;
  async function worker() {
    while (idx < sources.length) {
      const i = idx; idx += 1;
      const f = sources[i];
      const r = await fetchText(f.feed_url, fetchFn, timeoutMs);
      if (!r.ok) { results[i] = { f, ok: false, note: r.note }; continue; }
      const items = parseFeedItems(r.text);
      results[i] = items.length
        ? { f, ok: true, items }
        : { f, ok: false, note: '响应无条目' };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, worker));
  const entries = results.filter((r) => r.ok)
    .map((r) => ({ sourceTitle: r.f.title, category: r.f.category, items: r.items }));
  const failed = results.filter((r) => !r.ok)
    .map((r) => ({ title: r.f.title, category: r.f.category, note: r.note }));
  const { top, blocked } = selectCatalogEntries(entries, cfg);
  const okCount = entries.length;
  const note = `源目录 ${pack} 文章源 ${sources.length} 个，可达 ${okCount} 个`
    + (failed.length ? `，失败 ${failed.length} 个具名跳过（${failed.slice(0, 8).map((s) => `${s.title}：${s.note}`).join('；')}${failed.length > 8 ? '；…' : ''}）` : '')
    + `；关键词屏蔽剔除 ${blocked} 条，入选 ${top.length} 条。`;
  console.log(`源目录精选：${note}`);
  for (const s of failed) console.log(`源目录精选失败源：${s.title}（${s.note}）`);
  return { top, statuses: results.map((r) => ({ title: r.f.title, ok: r.ok, note: r.ok ? `已拉取 ${r.items.length} 条` : r.note })), failed, blocked, sourceCount: sources.length, okCount, note };
}

export function catalogHomeSection(board, esc) {
  const rows = board.top.map((p, i) => `<div class="row"><span class="rank">#${i + 1}</span><a class="name" href="${esc(p.link)}">${esc(p.title)}</a><span class="meta">${esc(p.sourceTitle)} · ${esc(p.category)}${p.boost.length ? ' · 命中 ' + esc(p.boost.join('、')) : ''}</span>${p.summary ? `<span class="d">${esc(p.summary.slice(0, 160))}</span>` : ''}</div>`).join('');
  return `
<section id="catalog"><div class="section-head"><h2>源目录精选</h2>
<p class="section-note">每日从源目录 top200 文章源聚合：每源限量（AI/工程 2 条、其余 1 条）、链接去重、总量上限 30 条，关键词命中增权、屏蔽词命中剔除，逐篇并入本站 RSS 一条订阅，只带标题、摘要与回链。${esc(board.note)}</p></div>
${rows || '<p class="section-note">当日无入选条目（源状态见上方说明）。</p>'}
</section>`;
}

export function catalogFeedItems(board, date, esc) {
  if (!board.top.length) {
    return `  <item>
    <title>${esc(date)} 源目录精选 · 源状态</title>
    <link>https://github.com/zenxene/liushu-plugin</link>
    <guid isPermaLink="false">rotd-${esc(date)}-catalog-status</guid>
    <pubDate>${new Date(date + 'T01:40:00Z').toUTCString()}</pubDate>
    <description>${esc('来源：源目录 top200 文章源。' + board.note)}</description>
  </item>`;
  }
  return board.top.map((p) => `  <item>
    <title>${esc(p.title)}</title>
    <link>${esc(p.link)}</link>
    <guid isPermaLink="false">${esc(p.guid)}</guid>
    <pubDate>${p.pubTs ? new Date(p.pubTs).toUTCString() : new Date(date + 'T01:40:00Z').toUTCString()}</pubDate>
    <category>${esc(p.category)}</category>
    <description>${esc(`来源：${p.sourceTitle}（${p.category}）${p.boost.length ? '。命中关键词：' + p.boost.join('、') : ''}。${p.summary}`)}</description>
  </item>`).join('\n');
}
