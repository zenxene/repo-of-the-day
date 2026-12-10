// Blog 双语对照（多厂商）— 零依赖（Node 20+ 内置 fetch/fs）
//
// 厂商 Tab：Claude（默认）/ ChatGPT / DeepSeek / DeepMind / Qwen + 更多（待接入列表）。
// 数据源（均为真实官方源，2026-12-10 实测）：
// - Claude：anthropic.com 无官方 RSS，解析 Next.js RSC payload 列表 + 文章页正文。
// - ChatGPT：OpenAI 官方 RSS https://openai.com/news/rss.xml（仅标题/摘要）+ 文章页正文。
// - DeepSeek：deepseek.com/news 列表链接 + 英文版文章页正文（/en/news/<slug>/）。
// - DeepMind：官方 RSS https://deepmind.google/blog/rss.xml（仅标题）+ 文章页正文。
// - Qwen：官方 RSS https://qwen.ai/research/rss 有英文版与中文版（?language=zh-CN），
//   但文章页为 JS 渲染、正文抓不到；只做标题+摘要双语对照并明确标注「摘要对照」，不编造正文。
// - 更多：Meta AI / Kimi / xAI / Mistral / Cohere 仅列官方链接与待接入状态，无内容不假装有。
//
// 缓存：data/blog/<vendor>/<slug>.json（原文+元数据+译文，段落对齐、只翻一次、
// 原文微调按段落哈希复用译文）。旧版 Claude 缓存 data/blog/<slug>.json 仍可读作迁移兜底。
// 翻译：OpenAI 兼容接口 env LLM_API_KEY / LLM_BASE_URL / LLM_MODEL；无 key 不崩溃，标「待翻译」。
// 页面：dist/blog/index.html（默认 Claude）+ dist/blog/<vendor>/index.html（左侧厂商 Tab）
//       + dist/blog/<vendor>/<slug>.html（单栏阅读，顶栏中/EN 切换，禁止左右双栏）+ dist/blog/more/index.html
//       + 旧 Claude 文章 URL dist/blog/<slug>.html 重定向页兼容。
// RSS：dist/blog.xml 汇总全部厂商 + dist/blog/<vendor>/feed.xml 每厂商一条。
// 版权：非官方学习用途翻译，页面显著标注原文链接；原文版权归各厂商所有。

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (compatible; repository-of-the-day blog mirror)';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;|&rsquo;/g, "'").replace(/&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const stripTags = (s) => unesc(String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'article';

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html,application/rss+xml,application/xml' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

// ---------- 厂商定义 ----------
export const VENDORS = [
  { id: 'claude', label: 'Claude', org: 'Anthropic', home: 'https://www.anthropic.com/engineering', note: 'engineering / research 文章，段落级中英对照。Anthropic 无官方 RSS，这里自动监控、翻译、沉淀。' },
  { id: 'chatgpt', label: 'ChatGPT', org: 'OpenAI', home: 'https://openai.com/news', note: 'OpenAI 官方 RSS 监控 + 文章页正文抓取，段落级中英对照。' },
  { id: 'deepseek', label: 'DeepSeek', org: 'DeepSeek', home: 'https://www.deepseek.com/news/', note: 'DeepSeek 官方动态（英文版原文），段落级中英对照。更新频率低，以模型发布为主。' },
  { id: 'deepmind', label: 'DeepMind', org: 'Google DeepMind', home: 'https://deepmind.google/blog/', note: 'Google DeepMind 官方 RSS 监控 + 文章页正文抓取，段落级中英对照。' },
  { id: 'qwen', label: 'Qwen', org: 'Alibaba Qwen', home: 'https://qwen.ai/research', note: 'Qwen 官方 RSS 有中英双版，但文章页为 JS 渲染、正文暂抓不到；这里做标题+摘要双语对照并标注，正文请看原文。' },
];
export const MORE_VENDORS = [
  { label: 'Meta AI', org: 'Meta', home: 'https://ai.meta.com/blog/', status: '待接入：无官方 RSS，页面结构复杂，待评估抓取方式' },
  { label: 'Kimi', org: 'Moonshot AI', home: 'https://www.moonshot.ai/', status: '待接入：暂未找到稳定的官方 blog 列表源' },
  { label: 'xAI', org: 'xAI', home: 'https://x.ai/news', status: '待接入' },
  { label: 'Mistral', org: 'Mistral AI', home: 'https://mistral.ai/news', status: '待接入' },
  { label: 'Cohere', org: 'Cohere', home: 'https://cohere.com/blog', status: '待接入' },
];
const vendorById = (id) => VENDORS.find((v) => v.id === id);

// ---------- 通用 RSS 解析 ----------
function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const it = m[1];
    const pick = (tag) => stripTags(it.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))?.[1] ?? '');
    const link = pick('link');
    if (!link) continue;
    const pub = pick('pubDate');
    const d = pub ? new Date(pub) : null;
    items.push({
      title: pick('title'), url: link,
      publishedOn: d && !isNaN(d) ? d.toISOString().slice(0, 10) : null,
      summary: pick('description'), category: pick('category') || null,
    });
  }
  return items;
}
const slugFromUrl = (url) => {
  try {
    const u = new URL(url);
    const id = u.searchParams.get('id');
    if (id) return slugify(id);
    const parts = u.pathname.split('/').filter(Boolean);
    return slugify(parts[parts.length - 1] ?? u.hostname);
  } catch { return slugify(url); }
};

// ---------- Claude（Anthropic RSC）列表 ----------
function parseRscArticles(html) {
  const chunks = html.match(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g) ?? [];
  let text = '';
  for (const c of chunks) {
    const m = c.match(/push\(\[1,("(?:[^"\\]|\\.)*")\]\)/);
    if (!m) continue;
    try { text += JSON.parse(m[1]) + '\n'; } catch { /* 单块损坏不影响其余 */ }
  }
  const pat = /"title":"((?:[^"\\]|\\.)*)","slug":\{"current":"([^"]+)"\},"articleType":"([^"]+)","publishedOn":"([^"]+)"(?:,"category":"([^"]*)")?/g;
  const bySlug = new Map();
  for (const m of text.matchAll(pat)) {
    let title = m[1];
    try { title = JSON.parse(`"${m[1]}"`); } catch { /* 保留原文 */ }
    if (!bySlug.has(m[2])) bySlug.set(m[2], { title, slug: m[2], articleType: m[3], publishedOn: m[4], category: m[5] ?? null });
  }
  return [...bySlug.values()];
}
function parseClaudeLinkArticles(html) {
  const out = new Map();
  for (const m of html.matchAll(/href="\/(research|news)\/([a-z0-9][a-z0-9-]*)"/g)) {
    if (m[2].startsWith('team') || out.has(m[2])) continue;
    out.set(m[2], { title: m[2].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), slug: m[2], articleType: m[1], publishedOn: null, category: null, degraded: true });
  }
  return [...out.values()];
}
const CLAUDE_SOURCES = {
  engineering: { path: '/engineering', keep: (a) => a.category === 'Engineering' },
  research: { path: '/research', keep: (a) => a.articleType === 'research' },
  news: { path: '/news', keep: (a) => a.articleType === 'news' },
};
async function fetchClaudeList(blogCfg, perVendor) {
  const merged = new Map();
  for (const [source, def] of Object.entries(CLAUDE_SOURCES)) {
    if (!blogCfg.sources?.[source]) continue;
    let articles = [];
    try {
      const html = await fetchText(`https://www.anthropic.com${def.path}`);
      articles = parseRscArticles(html).filter(def.keep);
      if (!articles.length) { articles = parseClaudeLinkArticles(html); console.warn(`blog[claude]: ${source} RSC 解析为空，降级链接提取 ${articles.length} 条`); }
    } catch (e) { console.warn(`blog[claude]: ${source} 列表抓取失败：${e.message}`); continue; }
    articles.sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
    for (const a of articles.slice(0, blogCfg.perSource ?? 5)) {
      const prev = merged.get(a.slug);
      if (prev) { if (!prev.sources.includes(source)) prev.sources.push(source); }
      else merged.set(a.slug, { ...a, sources: [source], url: `https://www.anthropic.com/${a.articleType === 'news' ? 'news' : 'research'}/${a.slug}` });
    }
  }
  return [...merged.values()].sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? '')).slice(0, Math.max(perVendor, 10));
}

// ---------- 各厂商列表 ----------
async function fetchVendorList(vendor, blogCfg, perVendor) {
  if (vendor.id === 'claude') return fetchClaudeList(blogCfg, perVendor);
  if (vendor.id === 'chatgpt') {
    const items = parseRss(await fetchText('https://openai.com/news/rss.xml'));
    return items.slice(0, perVendor).map((i) => ({ ...i, slug: slugFromUrl(i.url), articleType: 'news', sources: ['rss'] }));
  }
  if (vendor.id === 'deepmind') {
    const items = parseRss(await fetchText('https://deepmind.google/blog/rss.xml'));
    return items.slice(0, perVendor).map((i) => ({ ...i, slug: slugFromUrl(i.url), articleType: 'blog', sources: ['rss'] }));
  }
  if (vendor.id === 'deepseek') {
    const html = await fetchText('https://www.deepseek.com/news/');
    const slugs = [...new Set([...html.matchAll(/href="\/news\/([a-z0-9][a-z0-9-]*)\/"/g)].map((m) => m[1]))];
    // 列表页顺序即新到旧（实测首条为最新发布）；标题/日期在文章页补齐
    return slugs.slice(0, perVendor).map((slug) => ({
      slug, title: slug.replace(/-/g, ' '), publishedOn: null, category: 'News',
      articleType: 'news', sources: ['news'], url: `https://www.deepseek.com/en/news/${slug}/`,
    }));
  }
  if (vendor.id === 'qwen') {
    const [en, zh] = await Promise.all([
      fetchText('https://qwen.ai/research/rss'),
      fetchText('https://qwen.ai/research/rss?language=zh-CN').catch(() => ''),
    ]);
    const zhBySlug = new Map(parseRss(zh).map((i) => [slugFromUrl(i.url), i]));
    return parseRss(en).slice(0, perVendor).map((i) => {
      const slug = slugFromUrl(i.url);
      const z = zhBySlug.get(slug);
      return {
        ...i, slug, articleType: 'research', sources: ['rss'], summaryOnly: true,
        titleZh: z?.title ?? null, summaryZh: z?.summary ?? null,
      };
    });
  }
  return [];
}

// ---------- 正文提取（通用） ----------
function extractBlocks(html) {
  const clean = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  // 候选区块：所有 <article>/<main> 段 + 全文，取段落块最多者
  // （部分站点有嵌套/空 article，非贪婪匹配只拿到一小截）
  const segments = [...clean.matchAll(/<article[\s\S]*?<\/article>/g)].map((m) => m[0]);
  const mainSeg = clean.match(/<main[\s\S]*?<\/main>/)?.[0];
  if (mainSeg) segments.push(mainSeg);
  segments.push(clean);
  const countBlocks = (seg) => [...seg.matchAll(/<(h2|h3|p|li|pre)[^>]*>/g)].length;
  // 优先用 article/main 区块（噪声少）；段落太少才退到更大区块
  const article = segments.find((seg) => seg !== clean && countBlocks(seg) >= 8)
    ?? segments.sort((a, b) => countBlocks(b) - countBlocks(a))[0];
  const raw = [];
  for (const m of article.matchAll(/<(h2|h3|p|li|pre)[^>]*>([\s\S]*?)<\/\1>/g)) {
    const type = m[1] === 'pre' ? 'code' : m[1];
    const text = stripTags(m[2]);
    if (text) raw.push({ type, text });
  }
  const start = raw.findIndex((b) => b.type === 'p' && b.text.length >= 80 && !b.text.includes('(opens in a new window)'));
  const blocks = [];
  for (const b of raw.slice(start < 0 ? 0 : start)) {
    // 页脚截断：版权/语言选择/政策链接等出现即停
    if (/^(©|Global \(English\)|Other Policies|Privacy Policy|Terms of (Use|Service))/.test(b.text)) break;
    if (b.text.includes('All rights reserved') && b.text.length < 80) break;
    if ((b.text.match(/\(opens in a new window\)/g) ?? []).length >= 3) continue;
    if (/^Related articles/i.test(b.text)) continue;
    if (b.type === 'li' && b.text.length < 12) continue;
    if (/^(share|subscribe|sign up|log in)\b/i.test(b.text) && b.text.length < 60) continue;
    if (blocks.length && blocks[blocks.length - 1].text === b.text) continue;
    blocks.push(b);
  }
  return blocks;
}
const MONTHS = { january: '01', february: '02', march: '03', april: '04', may: '05', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12' };
// 站点级模板摘要（非文章摘要）：anthropic.com 部分文章的 meta description 是公司介绍，
// 直接采用会让列表/文章页摘要与正文无关（如 harness-design 一文）。识别后置空，
// 由 syncArticle 从正文首段派生。
const BOILERPLATE_SUMMARIES = [
  /^Anthropic is an AI safety and research company/i,
];
const isBoilerplateSummary = (s) => BOILERPLATE_SUMMARIES.some((re) => re.test(String(s ?? '').trim()));
function deriveSummary(blocks) {
  const first = blocks.find((b) => b.type === 'p' && b.text.length >= 80);
  if (!first) return '';
  const sentences = first.text.match(/[^.!?]+[.!?]+["')\]]*\s*/g) ?? [first.text];
  let out = '';
  for (const s of sentences) {
    if (out && (out.length >= 180 || out.length + s.length > 300)) break;
    out += s;
  }
  return out.trim();
}
function extractMeta(html, fallback) {
  const title = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '') || fallback.title;
  const metaSummary = unesc(html.match(/<meta (?:name|property)="(?:description|og:description)" content="([^"]*)"/)?.[1] ?? '');
  const summary = [fallback.summary, metaSummary].find((s) => s && !isBoilerplateSummary(s)) ?? '';
  let date = fallback.publishedOn ?? null;
  if (!date) {
    const m = stripTags(html).match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(20\d\d)\b/);
    if (m) date = `${m[3]}-${MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`;
    else date = html.match(/\b(20\d\d-\d\d-\d\d)\b/)?.[1] ?? null;
  }
  return { title, summary, publishedOn: date };
}

// ---------- 翻译（OpenAI 兼容，段落对齐，缓存只翻一次） ----------
async function translateBatch(texts, blogCfg) {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  const base = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.LLM_MODEL || blogCfg.model || 'gpt-4o-mini';
  const glossary = Object.entries(blogCfg.glossary ?? {}).map(([en, zh]) => `${en} → ${zh}`).join('；');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model, temperature: 0.2,
      messages: [
        { role: 'system', content: `你是技术文章译者。将英文段落译为简体中文，保持技术准确性与原文语气。术语表（严格遵守）：${glossary}。代码、命令、产品名（Claude、ChatGPT、DeepSeek、Gemini、Qwen 等）保留原文。只输出 JSON 数组，元素个数与输入段落数严格相等，每项为对应译文字符串，不要任何解释。` },
        { role: 'user', content: JSON.stringify(texts) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content ?? '';
  const jsonText = content.match(/\[[\s\S]*\]/)?.[0];
  const arr = jsonText ? JSON.parse(jsonText) : null;
  if (!Array.isArray(arr) || arr.length !== texts.length) throw new Error(`译文段落数不匹配：期望 ${texts.length}，得到 ${Array.isArray(arr) ? arr.length : '非数组'}`);
  return arr.map(String);
}
async function translateArticle(article, blogCfg) {
  if (!process.env.LLM_API_KEY || article.summaryOnly) return false;
  const batchSize = blogCfg.translateBatch ?? 8;
  const pending = [];
  article.blocks.forEach((b, i) => { if (b.type === 'code') { b.zh = b.text; return; } if (!b.zh) pending.push(i); });
  let changed = false;
  for (let s = 0; s < pending.length; s += batchSize) {
    const idx = pending.slice(s, s + batchSize);
    try {
      const zh = await translateBatch(idx.map((i) => article.blocks[i].text), blogCfg);
      if (!zh) break;
      idx.forEach((bi, k) => { article.blocks[bi].zh = zh[k]; });
      changed = true;
    } catch (e) { console.warn(`blog[${article.vendor}]: ${article.slug} 翻译批次失败（保留 pending）：${e.message}`); break; }
  }
  if (!article.titleZh || !article.summaryZh) {
    try {
      const [t, s] = await translateBatch([article.title, article.summary || article.title], blogCfg);
      article.titleZh = t; if (article.summary) article.summaryZh = s;
      changed = true;
    } catch (e) { console.warn(`blog[${article.vendor}]: ${article.slug} 标题翻译失败：${e.message}`); }
  }
  if (changed) { article.translator = `machine:${process.env.LLM_MODEL || blogCfg.model || 'gpt-4o-mini'}`; article.translatedAt = new Date().toISOString(); }
  return changed;
}
function refreshStatus(article) {
  if (article.summaryOnly) {
    article.translationStatus = article.summaryZh ? 'summary' : 'pending';
    article.translatedBlocks = article.summaryZh ? 1 : 0;
    article.totalBlocks = 1;
    return;
  }
  const translatable = article.blocks.filter((b) => b.type !== 'code');
  const done = translatable.filter((b) => b.zh).length;
  article.translationStatus = done === 0 ? 'pending' : done === translatable.length ? 'translated' : 'partial';
  article.translatedBlocks = done;
  article.totalBlocks = translatable.length;
}

// ---------- 缓存读写（按厂商分目录，Claude 旧路径兜底） ----------
const cachePath = (vendor, slug) => join(ROOT, 'data/blog', vendor, `${slug}.json`);
async function loadCached(vendor, slug) {
  try { return JSON.parse(await readFile(cachePath(vendor, slug), 'utf8')); } catch { /* 继续兜底 */ }
  if (vendor === 'claude') {
    try { return JSON.parse(await readFile(join(ROOT, 'data/blog', `${slug}.json`), 'utf8')); } catch { return null; }
  }
  return null;
}
async function loadVendorCached(vendor) {
  try {
    const files = (await readdir(join(ROOT, 'data/blog', vendor))).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      try { const a = JSON.parse(await readFile(join(ROOT, 'data/blog', vendor, f), 'utf8')); a.vendor = vendor; out.push(a); } catch { /* 跳过坏文件 */ }
    }
    return out.sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
  } catch { return []; }
}

async function syncArticle(vendor, meta, blogCfg) {
  const cached = await loadCached(vendor.id, meta.slug);
  let article;
  try {
    let blocks, m;
    if (meta.summaryOnly) {
      // Qwen：正文 JS 渲染抓不到，只做官方中英摘要对照，不编造正文
      blocks = [{ type: 'p', text: meta.summary, zh: meta.summaryZh ?? null }];
      m = { title: meta.title, summary: meta.summary, publishedOn: meta.publishedOn };
    } else {
      const html = await fetchText(meta.url);
      m = extractMeta(html, meta);
      blocks = extractBlocks(html);
      if (blocks.length < 3) throw new Error(`正文段落过少（${blocks.length}），疑似页面结构变化`);
      if (!m.summary) m.summary = deriveSummary(blocks);
      const zhByHash = new Map((cached?.blocks ?? []).filter((b) => b.zh).map((b) => [hash(b.text), b.zh]));
      for (const b of blocks) b.zh = zhByHash.get(hash(b.text)) ?? null;
    }
    article = {
      vendor: vendor.id, slug: meta.slug, title: m.title,
      titleZh: meta.titleZh ?? cached?.titleZh ?? null,
      // 摘要原文变了就丢弃旧译文待重译，避免中英摘要对不上（如模板摘要被派生摘要替换时）
      summary: m.summary, summaryZh: meta.summaryZh ?? (cached?.summary === m.summary ? cached?.summaryZh ?? null : null),
      category: meta.category ?? null, articleType: meta.articleType ?? null, sources: meta.sources ?? [],
      publishedOn: m.publishedOn, url: meta.url, summaryOnly: !!meta.summaryOnly,
      fetchedAt: cached?.fetchedAt ?? new Date().toISOString(),
      translator: cached?.translator ?? (meta.summaryOnly && meta.summaryZh ? 'official-zh-rss' : null),
      translatedAt: cached?.translatedAt ?? null, blocks,
    };
  } catch (e) {
    if (!cached) { console.warn(`blog[${vendor.id}]: ${meta.slug} 抓取失败且无缓存，跳过：${e.message}`); return null; }
    console.warn(`blog[${vendor.id}]: ${meta.slug} 抓取失败，沿用缓存：${e.message}`);
    article = { ...cached, vendor: vendor.id };
  }
  await translateArticle(article, blogCfg);
  refreshStatus(article);
  const stripFetchedAt = (a) => JSON.stringify({ ...a, fetchedAt: null });
  if (!cached || stripFetchedAt(article) !== stripFetchedAt({ ...cached, vendor: vendor.id })) {
    article.fetchedAt = new Date().toISOString();
    await mkdir(join(ROOT, 'data/blog', vendor.id), { recursive: true });
    await writeFile(cachePath(vendor.id, article.slug), JSON.stringify(article, null, 2) + '\n');
  }
  console.log(`blog[${vendor.id}]: ${article.slug}《${article.title}》${article.publishedOn ?? '日期未知'} 段落 ${article.blocks.length} 译文 ${article.translatedBlocks}/${article.totalBlocks}（${article.translationStatus}）`);
  return article;
}

// ---------- 页面生成 ----------
// 视觉按用户模板 deliverable-template.html：token 唯一颜色真源、暖纸色、明暗主题、
// data-lang zh|en + .zh/.en 显隐切换、顶栏 sticky 毛玻璃、版心 1000px、15.5px/1.75。
// 双语禁止表格及左右双栏：文章单栏阅读，段落 .zh/.en 双份渲染，顶栏切换语言。
const CSS = `
:root{--bg:#f7f7f5;--bg-soft:#ffffff;--bg-sunken:#efefec;--fg:#1c1c1a;--fg-soft:#55554f;
--fg-faint:#8a8a82;--line:#dedcd5;--line-strong:#c4c1b7;--accent:#8c3b2e;--accent-soft:#f3e6e2;
--accent2:#2f5d50;--accent2-soft:#e3efea;--warn:#8a6d1f;--warn-soft:#f6efdc;
--shadow:0 1px 2px rgba(0,0,0,.05),0 8px 24px rgba(0,0,0,.04);--radius:10px;--maxw:980px}
html[data-theme="dark"]{--bg:#141412;--bg-soft:#1c1c1a;--bg-sunken:#232320;--fg:#ecebe6;--fg-soft:#b6b4ac;
--fg-faint:#86847c;--line:#33322d;--line-strong:#45443d;--accent:#e08b76;--accent-soft:#3a2621;
--accent2:#7fc4ac;--accent2-soft:#1f332c;--warn:#d9b455;--warn-soft:#332b16;
--shadow:0 1px 2px rgba(0,0,0,.4),0 8px 24px rgba(0,0,0,.3)}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--fg);
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
font-size:15.5px;line-height:1.75;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none;border-bottom:1px solid transparent;transition:border-color .15s}
a:hover{border-bottom-color:var(--accent)}
code{background:var(--bg-sunken);padding:.1em .38em;border-radius:4px;font-size:.9em;
font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
header.top{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--bg) 88%,transparent);
backdrop-filter:blur(12px);border-bottom:1px solid var(--line)}
.top-inner{max-width:var(--maxw);margin:0 auto;padding:11px 20px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.brand{font-weight:700;letter-spacing:.02em;font-size:14.5px;color:var(--fg);border-bottom:0;display:flex;align-items:baseline;gap:8px}
.brand small{font-weight:400;color:var(--fg-faint);font-size:12px}
.top nav{display:flex;gap:14px;font-size:13px}
.top nav a{color:var(--fg-soft)}
.spacer{flex:1}
.ctl{display:flex;gap:4px;background:var(--bg-sunken);padding:3px;border-radius:8px;border:1px solid var(--line)}
.ctl button{border:0;background:transparent;color:var(--fg-soft);font:inherit;font-size:12px;
padding:4px 10px;border-radius:6px;cursor:pointer;transition:all .15s ease}
.ctl button[aria-pressed="true"]{background:var(--bg-soft);color:var(--fg);box-shadow:var(--shadow);font-weight:600}
main{max-width:var(--maxw);margin:0 auto;padding:30px 20px 80px}
h1{font-size:26px;line-height:1.35;margin:.2em 0 .2em;letter-spacing:-.01em}
h1 .en-sub{display:block;font-size:17px;font-weight:400;color:var(--fg-soft);margin-top:6px;font-style:italic}
.sub{color:var(--fg-faint);font-size:13px;margin-bottom:24px;display:flex;flex-wrap:wrap;gap:12px}
h2{font-size:20px;margin:2.2em 0 .7em;padding-bottom:.35em;border-bottom:1px solid var(--line)}
h3{font-size:16.5px;margin:1.6em 0 .5em}
p{margin:.7em 0}
ul{margin:.4em 0;padding-left:1.4em}
pre{white-space:pre-wrap;background:var(--bg-sunken);border:1px solid var(--line);border-radius:var(--radius);
padding:12px 16px;font-size:13px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.lede{background:var(--bg-soft);border:1px solid var(--line);border-left:3px solid var(--accent);
border-radius:var(--radius);padding:14px 18px;margin:0 0 14px;font-size:14.5px;box-shadow:var(--shadow)}
.lede b{color:var(--accent)}
.card{background:var(--bg-soft);border:1px solid var(--line);border-radius:var(--radius);
padding:16px 20px;margin:14px 0;box-shadow:var(--shadow)}
.note{border-left:3px solid var(--accent2);background:var(--accent2-soft);border-radius:0 var(--radius) var(--radius) 0;
padding:11px 15px;margin:12px 0;font-size:14px}
.warn{border-left:3px solid var(--warn);background:var(--warn-soft);border-radius:0 var(--radius) var(--radius) 0;
padding:11px 15px;margin:12px 0;font-size:14px}
.date{color:var(--fg-faint);font-size:13px;letter-spacing:.08em;margin:0 0 6px}
.meta{color:var(--fg-faint);font-size:13px}
.tabs{display:inline-flex;gap:6px;flex-wrap:wrap;vertical-align:middle}
.tab{border:1px solid var(--line);background:var(--bg-soft);color:var(--fg-soft);border-radius:999px;
padding:4px 13px;font-size:13.5px;font-weight:600}
.tab:hover{border-bottom-color:var(--line);border-color:var(--accent);color:var(--fg)}
.tab.active{background:var(--accent);border-color:var(--accent);color:var(--bg-soft)}
.layout{display:grid;grid-template-columns:190px 1fr;gap:26px;margin-top:22px;align-items:start}
.side{position:sticky;top:76px;display:flex;flex-direction:column;gap:6px}
.side .tab{border-radius:var(--radius);padding:9px 14px;display:flex;justify-content:space-between;align-items:center}
.side .cnt{font-size:12px;opacity:.75;font-weight:400}
.row{display:block;padding:16px 20px;background:var(--bg-soft);border:1px solid var(--line);
border-radius:var(--radius);margin-bottom:12px;color:var(--fg);box-shadow:var(--shadow)}
.row:hover{border-bottom-color:var(--line);border-color:var(--line-strong)}
.row .t{font-weight:700;font-size:17px;line-height:1.45}
.row .d{color:var(--fg-soft);font-size:14px;margin-top:6px}
.badge{display:inline-block;font-size:11.5px;padding:1px 7px;border-radius:20px;border:1px solid transparent;
background:var(--warn-soft);color:var(--warn);font-weight:600;margin-left:8px;vertical-align:2px;white-space:nowrap}
.badge.ok{background:var(--accent2-soft);color:var(--accent2)}
.en{display:none}
html[data-lang="en"] .zh{display:none}
html[data-lang="en"] .en{display:block}
html[data-lang="bilingual"] .en{display:block}
html[data-lang="bilingual"] h1.en,html[data-lang="bilingual"] .sub.en,
html[data-lang="bilingual"] .lede.en,html[data-lang="bilingual"] .note.en{display:none}
.bilingual-pair{background:var(--bg-soft);border:1px solid var(--line);border-radius:var(--radius);
padding:14px 18px;margin:14px 0;box-shadow:var(--shadow)}
.bilingual-pair p,.bilingual-pair ul{margin:0}
.bilingual-pair .zh{font-size:15.5px;line-height:1.8;color:var(--fg)}
html[data-lang="bilingual"] .bilingual-pair .en{font-size:14px;line-height:1.65;color:var(--fg-soft);
margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}
.row .t.en{font-size:14.5px;color:var(--fg-soft);font-weight:400}
footer{border-top:1px solid var(--line);margin-top:56px;padding-top:18px;color:var(--fg-faint);font-size:12.5px}
@media(max-width:820px){.layout{grid-template-columns:1fr}.side{position:static;flex-direction:row;overflow-x:auto;padding-bottom:6px}
.side .tab{white-space:nowrap;border-radius:999px}.top nav{display:none}}
`;

// 主题/语言切换脚本（模板同款）：localStorage 跨页记忆，默认跟随系统深浅；
// 页面可经 data-default-lang 指定默认语言（pending 文章默认 EN，且不覆盖已存偏好）。
const SCRIPT = `<script>
(function(){
  var root=document.documentElement;
  function setTheme(t){root.setAttribute('data-theme',t);
    document.getElementById('th-light').setAttribute('aria-pressed',t==='light');
    document.getElementById('th-dark').setAttribute('aria-pressed',t==='dark');
    try{localStorage.setItem('deliverable-theme',t)}catch(e){}}
  function setLang(l){root.setAttribute('data-lang',l);
    document.getElementById('lang-zh').setAttribute('aria-pressed',l==='zh');
    document.getElementById('lang-bilingual').setAttribute('aria-pressed',l==='bilingual');
    document.getElementById('lang-en').setAttribute('aria-pressed',l==='en');
    try{localStorage.setItem('deliverable-lang',l)}catch(e){}}
  document.getElementById('th-light').onclick=function(){setTheme('light')};
  document.getElementById('th-dark').onclick=function(){setTheme('dark')};
  document.getElementById('lang-zh').onclick=function(){setLang('zh')};
  document.getElementById('lang-bilingual').onclick=function(){setLang('bilingual')};
  document.getElementById('lang-en').onclick=function(){setLang('en')};
  var t='light',l=root.getAttribute('data-default-lang')||'zh';
  try{t=localStorage.getItem('deliverable-theme')||(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}
  if(root.getAttribute('data-force-lang')!=='1'){
    try{l=localStorage.getItem('deliverable-lang')||l}catch(e){}
  }
  setTheme(t);
  // 强制默认语言时不写 localStorage，保留用户在其他页面的偏好
  if(root.getAttribute('data-force-lang')==='1'){
    root.setAttribute('data-lang',l);
    document.getElementById('lang-zh').setAttribute('aria-pressed',l==='zh');
    document.getElementById('lang-bilingual').setAttribute('aria-pressed',l==='bilingual');
    document.getElementById('lang-en').setAttribute('aria-pressed',l==='en');
  }else{setLang(l)}
})();
</script>`;

// prefix: 从当前页回到 blog/ 根的相对前缀（'' / '../'）；rootPrefix: 回到站点根
// opts.defaultLang / opts.forceLang：文章页 pending 时默认 EN
function shell(config, title, body, prefix, rootPrefix, opts = {}) {
  const defaultLang = opts.defaultLang ?? 'zh';
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light" data-lang="${defaultLang}" data-default-lang="${defaultLang}"${opts.forceLang ? ' data-force-lang="1"' : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Blog 双语对照</title>
<link rel="alternate" type="application/rss+xml" title="Blog 双语对照 RSS（全部厂商）" href="${rootPrefix}blog.xml">
<style>${CSS}</style></head><body>
<header class="top"><div class="top-inner">
<a class="brand" href="${rootPrefix}index.html">Repository Of The Day<small>Blog 双语对照</small></a>
<nav><a href="${rootPrefix}index.html">今日精选</a><a href="${prefix}index.html">Blog 双语对照</a><a href="${rootPrefix}archive.html">往期归档</a><a href="${rootPrefix}blog.xml">Blog RSS</a></nav>
<div class="spacer"></div>
<div class="ctl" role="group" aria-label="语言切换"><button id="lang-zh" aria-pressed="${defaultLang === 'zh'}">中文</button><button id="lang-bilingual" aria-pressed="false">双语</button><button id="lang-en" aria-pressed="${defaultLang === 'en'}">EN</button></div>
<div class="ctl" role="group" aria-label="主题切换"><button id="th-light" aria-pressed="true">浅色</button><button id="th-dark" aria-pressed="false">深色</button></div>
</div></header>
<main>
${body}
<footer>译文为非官方学习用途翻译，原文版权归各厂商所有 · 由 GitHub Actions 自动抓取翻译 · 生成于 ${new Date().toISOString()}</footer>
</main>
${SCRIPT}
</body></html>`;
}

function vendorTabs(activeId, prefix, counts = {}) {
  const tab = (id, label) => `<a class="tab${id === activeId ? ' active' : ''}" href="${prefix}${id}/index.html">${esc(label)}${counts[id] != null ? `<span class="cnt">${counts[id]}</span>` : ''}</a>`;
  return VENDORS.map((v) => tab(v.id, v.label)).join('') + tab('more', '更多');
}

function statusBadge(a) {
  if (a.translationStatus === 'translated') return '<span class="badge ok">已翻译</span>';
  if (a.translationStatus === 'summary') return '<span class="badge ok">摘要对照</span>';
  if (a.translationStatus === 'partial') return `<span class="badge">部分翻译 ${a.translatedBlocks}/${a.totalBlocks}</span>`;
  return '<span class="badge">待翻译</span>';
}

function vendorListBody(vendor, articles, counts) {
  const rows = articles.map((a) => `<a class="row" href="${esc(a.slug)}.html">
<div class="t zh">${esc(a.titleZh || a.title)}${statusBadge(a)}</div>
<div class="t en">${esc(a.title)}${statusBadge(a)}</div>
<div class="meta">${esc(a.publishedOn ?? '日期未知')}${a.category ? ` · ${esc(a.category)}` : ''}</div>
${(a.summaryZh || a.summary) ? `<div class="d zh">${esc(a.summaryZh || a.summary)}</div>` : ''}
${a.summary ? `<div class="d en">${esc(a.summary)}</div>` : ''}</a>`).join('');
  return `<p class="date">BLOG 双语对照</p>
<h1>Blog 双语对照 <span class="tabs">${vendorTabs(vendor.id, '../')}</span></h1>
<div class="layout"><aside class="side">${vendorTabs(vendor.id, '../', counts)}</aside>
<div><p class="meta" style="margin-top:2px"><b style="color:var(--fg)">${esc(vendor.label)}</b>（${esc(vendor.org)}）：${esc(vendor.note)} 译文非官方，原文见每篇链接。 <a href="feed.xml">${esc(vendor.label)} RSS</a> · <a href="${esc(vendor.home)}">官方 Blog ↗</a></p>
<div style="margin-top:18px">${rows || '<p class="meta">暂无文章（抓取失败或待接入）。</p>'}</div></div></div>`;
}

function moreBody(counts) {
  const rows = MORE_VENDORS.map((v) => `<div class="row">
<div class="t">${esc(v.label)} <span class="badge">待接入</span></div>
<div class="meta">${esc(v.org)} · <a href="${esc(v.home)}">${esc(v.home)}</a></div>
<div class="d">${esc(v.status)}。接入前不展示任何抓取内容，避免假装有数据。</div></div>`).join('');
  return `<p class="date">BLOG 双语对照</p>
<h1>Blog 双语对照 <span class="tabs">${vendorTabs('more', '../')}</span></h1>
<div class="layout"><aside class="side">${vendorTabs('more', '../', counts)}</aside>
<div><p class="meta" style="margin-top:2px">更多厂商：以下为官方 Blog 入口，尚未接入自动抓取与翻译。</p>
<div style="margin-top:18px">${rows}</div></div></div>`;
}

// 单段双份渲染：.zh 中文 / .en 英文，顶栏切换显隐（禁止左右双栏、禁止表格对照）。
// pending（无译文）：只渲染英文段，中文视图由文首提示条说明，不逐段占位。
// partial（部分段缺译）：中文视图缺译段回退原文，保证阅读完整。
function blockHtml(b, hasZh) {
  if (b.type === 'code') return `<pre>${esc(b.text)}</pre>`;
  const wrap = (cls, text) => {
    if (b.type === 'h2') return `<h2 class="${cls}">${esc(text)}</h2>`;
    if (b.type === 'h3') return `<h3 class="${cls}">${esc(text)}</h3>`;
    if (b.type === 'li') return `<ul class="${cls}"><li>${esc(text)}</li></ul>`;
    return `<p class="${cls}">${esc(text)}</p>`;
  };
  if (b.type === 'h2' || b.type === 'h3') {
    return hasZh ? wrap('zh', b.zh || b.text) + wrap('en', b.text) : wrap('en', b.text);
  }
  if (!hasZh) return `<div class="bilingual-pair">${wrap('en', b.text)}</div>`;
  return `<div class="bilingual-pair">${wrap('zh', b.zh || b.text)}${wrap('en', b.text)}</div>`;
}

function articleBody(vendor, a, counts) {
  const hasZh = a.translationStatus !== 'pending' && a.blocks.some((b) => b.zh);
  const blocks = a.blocks.map((b) => blockHtml(b, hasZh)).join('\n');
  const disclaimerZh = a.summaryOnly
    ? '本篇为摘要对照：该厂商文章页为 JS 渲染、正文暂无法抓取，这里只对照官方中英 RSS 的标题与摘要，全文请看原文。'
    : `非官方翻译，仅供学习对照；如有出入以 ${esc(vendor.org)} 原文为准。原文版权归 ${esc(vendor.org)} 所有。`;
  const disclaimerEn = a.summaryOnly
    ? 'Summary only: this vendor renders article bodies with JS, so only the official bilingual RSS title and summary are shown here. See the original for the full text.'
    : `Unofficial translation for study purposes; the original by ${esc(vendor.org)} prevails in case of any discrepancy.`;
  return `<p class="date">BLOG 双语对照 · ${esc(vendor.label.toUpperCase())} · ${esc(a.publishedOn ?? '')}${a.category ? ` · ${esc(a.category)}` : ''}</p>
<div class="tabs" style="margin-bottom:14px">${vendorTabs(vendor.id, '../')}</div>
<h1 class="zh">${esc(a.titleZh || a.title)}${a.titleZh ? `<span class="en-sub">${esc(a.title)}</span>` : ''}</h1>
<h1 class="en">${esc(a.title)}</h1>
<div class="sub zh">原文：<a href="${esc(a.url)}">${esc(a.url)}</a> · 翻译状态：${esc(a.translationStatus)}${a.translator ? ` · 译者：${esc(a.translator)}` : ''} · <a href="index.html">← ${esc(vendor.label)} 文章列表</a></div>
<div class="sub en">Original: <a href="${esc(a.url)}">${esc(a.url)}</a> · Translation: ${esc(a.translationStatus)} · <a href="index.html">← ${esc(vendor.label)} articles</a></div>
${(a.summaryZh || a.summary) ? `<div class="lede zh"><b>摘要</b>：${esc(a.summaryZh || a.summary)}</div>` : ''}
${a.summary ? `<div class="lede en"><b>Summary</b>: ${esc(a.summary)}</div>` : ''}
<div class="note zh">${disclaimerZh}</div>
<div class="note en">${disclaimerEn}</div>
${hasZh ? '' : '<div class="warn zh"><b>待翻译</b>：本篇译文尚未生成，中文视图暂无正文；请切换到 EN 阅读原文，翻译完成后此处自动更新。</div>'}
<article>
${blocks}
</article>`;
}

function feedXml(config, articles, title, linkPath) {
  const base = config.site.url || 'https://github.com/';
  const items = articles.slice(0, 50).map((a) => {
    const v = vendorById(a.vendor);
    return `  <item>
    <title>${esc(`[${v?.label ?? a.vendor}] ${a.titleZh ? `${a.titleZh}（${a.title}）` : a.title}`)}</title>
    <link>${esc(base)}blog/${esc(a.vendor)}/${esc(a.slug)}.html</link>
    <guid isPermaLink="false">blog-${esc(a.vendor)}-${esc(a.slug)}</guid>
    <pubDate>${new Date((a.publishedOn ?? new Date().toISOString().slice(0, 10)) + 'T01:00:00Z').toUTCString()}</pubDate>
    <description>${esc((a.summaryZh || a.summary || '') + `\n原文：${a.url}（非官方双语对照）`)}</description>
  </item>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>${esc(title)}</title>
  <link>${esc(base)}${esc(linkPath)}</link>
  <description>各厂商 Blog 文章中英对照（非官方翻译）</description>
  <language>${esc(config.site.language)}</language>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}

function redirectPage(target, label) {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
<link rel="canonical" href="${esc(target)}"><title>${esc(label)} · Blog 双语对照</title></head>
<body><p>页面已迁移：<a href="${esc(target)}">${esc(label)}</a></p>
<script>location.replace(${JSON.stringify(target)})</script></body></html>`;
}

// ---------- 主入口 ----------
export async function runBlog(config) {
  const blogCfg = config.blog ?? {};
  if (blogCfg.enabled === false) return { vendors: [], articles: [] };
  const perVendor = blogCfg.perVendor ?? 5;
  const vendorCfg = blogCfg.vendors ?? {};
  const byVendor = new Map();
  for (const vendor of VENDORS) {
    if (vendorCfg[vendor.id]?.enabled === false) { byVendor.set(vendor.id, await loadVendorCached(vendor.id)); continue; }
    try {
      const list = await fetchVendorList(vendor, blogCfg, vendorCfg[vendor.id]?.perVendor ?? perVendor);
      console.log(`blog[${vendor.id}]: 列表 ${list.length} 篇`);
      for (const meta of list) await syncArticle(vendor, meta, blogCfg);
    } catch (e) {
      console.warn(`blog[${vendor.id}]: 同步失败，沿用缓存生成页面：${e.message}`);
    }
    byVendor.set(vendor.id, await loadVendorCached(vendor.id));
  }
  const counts = Object.fromEntries(VENDORS.map((v) => [v.id, byVendor.get(v.id).length]));
  const all = VENDORS.flatMap((v) => byVendor.get(v.id))
    .sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));

  await mkdir(join(ROOT, 'dist/blog/more'), { recursive: true });
  for (const vendor of VENDORS) {
    const articles = byVendor.get(vendor.id);
    await mkdir(join(ROOT, 'dist/blog', vendor.id), { recursive: true });
    await writeFile(join(ROOT, 'dist/blog', vendor.id, 'index.html'),
      shell(config, `${vendor.label} · Blog 双语对照`, vendorListBody(vendor, articles, counts), '../', '../../'));
    for (const a of articles) {
      const pending = a.translationStatus === 'pending' || !a.blocks.some((b) => b.zh);
      await writeFile(join(ROOT, 'dist/blog', vendor.id, `${a.slug}.html`),
        shell(config, a.titleZh || a.title, articleBody(vendor, a, counts), '../', '../../',
          pending ? { defaultLang: 'en', forceLang: true } : {}));
    }
    await writeFile(join(ROOT, 'dist/blog', vendor.id, 'feed.xml'),
      feedXml(config, articles, `${vendor.label} Blog 双语对照 · ${config.site.title}`, `blog/${vendor.id}/`));
  }
  // 默认 Claude：blog/index.html 即 Claude 列表（Tab 高亮 Claude）
  const claude = vendorById('claude');
  await writeFile(join(ROOT, 'dist/blog/index.html'),
    shell(config, 'Blog 双语对照', vendorListBody(claude, byVendor.get('claude'), counts)
      .replaceAll('href="../', 'href="')
      .replaceAll('<a class="row" href="', '<a class="row" href="claude/')
      .replaceAll('href="feed.xml"', 'href="claude/feed.xml"'), '', '../'));
  await writeFile(join(ROOT, 'dist/blog/more/index.html'),
    shell(config, '更多厂商 · Blog 双语对照', moreBody(counts), '../', '../../'));
  // 旧 Claude 文章 URL 兼容：blog/<slug>.html → blog/claude/<slug>.html
  for (const a of byVendor.get('claude')) {
    await writeFile(join(ROOT, 'dist/blog', `${a.slug}.html`), redirectPage(`claude/${a.slug}.html`, a.title));
  }
  await writeFile(join(ROOT, 'dist/blog.xml'),
    feedXml(config, all, `Blog 双语对照（全部厂商） · ${config.site.title}`, 'blog/'));
  console.log(`blog: 生成 ${VENDORS.length} 厂商列表 + ${all.length} 篇文章页 + 更多页 + blog.xml 总 feed + 每厂商 feed`);
  return { vendors: VENDORS.map((v) => ({ ...v, articles: byVendor.get(v.id) })), articles: all };
}

// 首页卡片（generate.mjs 调用）：标题后 Tab 按钮，JS 切换各厂商最新 3 篇，默认 Claude
export function blogHomeSection(blogData, escFn) {
  const vendors = blogData?.vendors ?? [];
  if (!vendors.length) return '';
  const tabs = vendors.map((v, i) =>
    `<button type="button" class="blog-tab${i === 0 ? ' active' : ''}" data-vendor="${escFn(v.id)}">${escFn(v.label)}</button>`).join('')
    + '<a class="blog-tab" href="blog/more/index.html">更多</a>';
  const panels = vendors.map((v, i) => {
    const rows = v.articles.slice(0, 3).map((a) => `<div class="row">
<a class="name" href="blog/${escFn(v.id)}/${escFn(a.slug)}.html">${escFn(a.titleZh || a.title)}</a>${statusBadge(a)}
<span class="meta">${escFn(a.publishedOn ?? '')}</span>
<span class="d">${escFn(a.summaryZh || a.summary || '')}</span></div>`).join('')
      || '<p class="section-note">暂无文章。</p>';
    return `<div class="blog-panel" data-vendor="${escFn(v.id)}"${i === 0 ? '' : ' hidden'}>${rows}
<p class="section-note"><a href="blog/${escFn(v.id)}/index.html">${escFn(v.label)} 全部文章 →</a> · <a href="blog/${escFn(v.id)}/feed.xml">${escFn(v.label)} RSS</a></p></div>`;
  }).join('');
  return `<section><h2>Blog 双语对照 <span class="tabs">${tabs}</span></h2>
<p class="section-note">Claude / ChatGPT / DeepSeek / DeepMind / Qwen 官方 Blog，段落级中英对照（非官方翻译；Qwen 为摘要对照）。<a href="blog/index.html">进入 Blog →</a> · <a href="blog.xml">Blog 总 RSS</a></p>
${panels}
<style>.blog-tab{border:1px solid var(--line);background:var(--panel);color:var(--muted);border-radius:999px;padding:5px 14px;font-size:14px;font-weight:600;cursor:pointer;font-family:inherit}
.blog-tab:hover{border-color:var(--accent2);color:var(--text);text-decoration:none}
.blog-tab.active{background:var(--accent);border-color:var(--accent);color:#141414}
h2 .tabs{display:inline-flex;gap:6px;flex-wrap:wrap;vertical-align:middle;margin-left:8px}</style>
<script>document.querySelectorAll('.blog-tab[data-vendor]').forEach(function(b){b.addEventListener('click',function(){
document.querySelectorAll('.blog-tab[data-vendor]').forEach(function(x){x.classList.toggle('active',x===b)});
document.querySelectorAll('.blog-panel').forEach(function(p){p.hidden=p.dataset.vendor!==b.dataset.vendor});});});</script>
</section>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  await runBlog(config);
}
