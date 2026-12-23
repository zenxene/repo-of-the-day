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
// 翻译：OpenAI 兼容接口 env LLM_API_KEY / LLM_BASE_URL / LLM_MODEL。
// 无 LLM_API_KEY 时的降级（workflow v3 小时级启用可先不配 key）：
//   抓取/发布照常每小时进行；新文章以原文发布并标「待翻译」（文章页默认 EN），
//   首页卡片标题/摘要回退英文原文；已缓存译文与 Qwen 官方中文摘要不受影响；
//   摘要本身为官方摘要或正文首段抽取（deriveSummary），不依赖 LLM，不编造中文摘要。
//   之后补配 key，下一轮运行自动补翻 pending 文章（译文按段落哈希缓存，只翻一次）。
// 页面：dist/blog/index.html（默认 Claude）+ dist/blog/<vendor>/index.html（顶部厂商 Tab，全宽列表）
//       + dist/blog/<vendor>/<slug>.html（与首页同设计语言，单栏流式排版，中/双语/EN 切换）+ dist/blog/more/index.html
//       + 旧 Claude 文章 URL dist/blog/<slug>.html 重定向页兼容。
// RSS：dist/blog.xml 汇总全部厂商 + dist/blog/<vendor>/feed.xml 每厂商一条。
// 版权：非官方学习用途翻译，页面显著标注原文链接；原文版权归各厂商所有。

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { searchBoxHtml, centerActiveNavScript } from './search-box.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (compatible; repository-of-the-day blog mirror)';
const cleanCdata = (s) => String(s ?? '').replace(/<!\[CDATA\[/gi, '').replace(/\]\](?:>|&gt;|&#62;|&#x3e;)/gi, '').replace(/&lt;!\[CDATA\[/gi, '').trim();
const esc = (s) => cleanCdata(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = (s) => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<!\[CDATA\[/g,'').replace(/\]\]>/g,'')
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
// 结构化正文提取：保留原文的块级结构（段落/标题/列表/表格/引用/代码/图片），
// 不把表格单元格、列表项拆成散段。缓存 block 结构：
// {type:'p'|'h2'|'h3'|'h4'|'quote', text, zh} / {type:'list', ordered, items:[{text,zh}]}
// {type:'table', rows:[[{text,zh,header}]]} / {type:'code', text} / {type:'image', src, alt, caption, captionZh}
const VOID_TAGS = new Set(['br','img','hr','input','meta','link','source','wbr','col']);
function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+/g;
  for (const m of html.matchAll(re)) {
    const tok = m[0];
    if (tok.startsWith('<!--') || /^<!DOCTYPE/i.test(tok)) continue;
    if (!tok.startsWith('<')) { stack[stack.length - 1].children.push({ tag: '#text', text: tok }); continue; }
    const close = tok.match(/^<\/\s*([a-zA-Z0-9-]+)/);
    if (close) {
      const tag = close[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i].tag === tag || stack[i].closeTag === tag) { stack.length = i; break; }
      continue;
    }
    const open = tok.match(/^<\s*([a-zA-Z0-9-]+)([\s\S]*?)(\/?)>$/);
    if (!open) continue;
    const tag = open[1].toLowerCase();
    if (['script', 'style', 'noscript', 'svg', 'iframe', 'form', 'button', 'select', 'textarea'].includes(tag)) {
      // 跳过其内容：压入哨兵，闭合时弹出（内容节点挂在哨兵下，后续遍历忽略）
      const node = { tag: '#skip', attrs: {}, children: [], closeTag: tag };
      stack[stack.length - 1].children.push(node);
      if (!open[3]) stack.push(node);
      continue;
    }
    const attrs = {};
    for (const a of open[2].matchAll(/([a-zA-Z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = unesc(a[2] ?? a[3] ?? a[4] ?? '');
    }
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!open[3] && !VOID_TAGS.has(tag)) stack.push(node);
  }
  return root;
}
function nodeText(node) {
  if (node.tag === '#text') return node.text;
  if (node.tag === '#skip') return '';
  if (node.tag === 'br') return '\n';
  return node.children.map(nodeText).join(' ');
}
const cleanText = (node) => unesc(nodeText(node)).replace(/[ \t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const inlineText = (node) => cleanText(node).replace(/\n+/g, ' ');
function findAll(node, tags, out = []) {
  if (tags.includes(node.tag)) out.push(node);
  for (const c of node.children ?? []) findAll(c, tags, out);
  return out;
}
function blocksFromNode(root, baseUrl) {
  const blocks = [];
  const abs = (u) => { try { return new URL(u, baseUrl).href; } catch { return u; } };
  const walk = (node) => {
    for (const child of node.children ?? []) {
      const t = child.tag;
      if (t === '#text' || t === '#skip' || t === 'nav' || t === 'footer' || t === 'header') continue;
      if (/^h[2-4]$/.test(t)) {
        const text = inlineText(child);
        if (text) blocks.push({ type: t, text, zh: null });
      } else if (t === 'p') {
        // p 内若含 img 且文字很少，按图片处理
        const img = findAll(child, ['img'])[0];
        const text = inlineText(child);
        if (img?.attrs.src && text.length < 20) {
          blocks.push({ type: 'image', src: abs(img.attrs.src), alt: img.attrs.alt ?? '', caption: text || img.attrs.alt || '', captionZh: null });
        } else if (text) blocks.push({ type: 'p', text, zh: null });
      } else if (t === 'ul' || t === 'ol') {
        const items = child.children.filter((c) => c.tag === 'li')
          .map((li) => ({ text: inlineText(li), zh: null })).filter((i) => i.text);
        if (items.length) blocks.push({ type: 'list', ordered: t === 'ol', items });
      } else if (t === 'table' || child.attrs.role === 'table' || child.attrs['data-type'] === 'table') {
        // 真 <table> 与 ARIA 表格（Anthropic 用 div role=table/row/cell/columnheader）统一还原
        const rowNodes = t === 'table' ? findAll(child, ['tr'])
          : findAll(child, ['div']).filter((d) => d.attrs.role === 'row');
        const rows = rowNodes.map((tr) =>
          (t === 'table'
            ? tr.children.filter((c) => c.tag === 'td' || c.tag === 'th')
              .map((c) => ({ text: inlineText(c), zh: null, header: c.tag === 'th' }))
            : findAll(tr, ['div']).filter((d) => d.attrs.role === 'cell' || d.attrs.role === 'columnheader')
              .map((c) => ({ text: inlineText(c), zh: null, header: c.attrs.role === 'columnheader' }))))
          .filter((r) => r.length);
        if (rows.length) blocks.push({ type: 'table', rows });
      } else if (t === 'blockquote') {
        const text = inlineText(child);
        if (text) blocks.push({ type: 'quote', text, zh: null });
      } else if (t === 'pre') {
        const text = cleanText(child);
        if (text) blocks.push({ type: 'code', text });
      } else if (t === 'figure') {
        const img = findAll(child, ['img'])[0];
        const cap = findAll(child, ['figcaption'])[0];
        const caption = cap ? inlineText(cap) : '';
        if (img?.attrs.src) blocks.push({ type: 'image', src: abs(img.attrs.src), alt: img.attrs.alt ?? '', caption, captionZh: null });
        else if (caption) blocks.push({ type: 'p', text: caption, zh: null });
      } else if (t === 'img') {
        if (child.attrs.src) blocks.push({ type: 'image', src: abs(child.attrs.src), alt: child.attrs.alt ?? '', caption: child.attrs.alt ?? '', captionZh: null });
      } else {
        walk(child);
      }
    }
  };
  walk(root);
  return blocks;
}
function extractBlocks(html, baseUrl = '') {
  const doc = parseHtml(html);
  const candidates = [...findAll(doc, ['article']), ...findAll(doc, ['main'])];
  let best = null, bestScore = -1;
  for (const c of candidates) {
    const blocks = blocksFromNode(c, baseUrl);
    const score = blocks.reduce((n, b) => n + (b.type === 'p' ? b.text.length : 40), 0);
    if (score > bestScore) { bestScore = score; best = blocks; }
  }
  let raw = best;
  if (!raw || raw.filter((b) => b.type === 'p').length < 3) raw = blocksFromNode(doc, baseUrl);
  const start = raw.findIndex((b) => b.type === 'p' && b.text.length >= 80 && !b.text.includes('(opens in a new window)'));
  const blocks = [];
  for (const b of raw.slice(start < 0 ? 0 : start)) {
    const text = b.text ?? '';
    if (text && /^(©|Global \(English\)|Other Policies|Privacy Policy|Terms of (Use|Service))/.test(text)) break;
    if (text.includes('All rights reserved') && text.length < 80) break;
    if ((text.match(/\(opens in a new window\)/g) ?? []).length >= 3) continue;
    if (/^Related articles/i.test(text)) continue;
    if (/^(share|subscribe|sign up|log in)\b/i.test(text) && text.length < 60) continue;
    if (b.type === 'list') {
      b.items = b.items.filter((i) => i.text.length >= 3);
      if (!b.items.length) continue;
    }
    const key = JSON.stringify(b);
    if (blocks.length && JSON.stringify(blocks[blocks.length - 1]) === key) continue;
    blocks.push(b);
  }
  return blocks;
}
// 可翻译单元：段落/标题/引用 text、列表项、表格单元格、图注。code 与图片本身不译。
function translatableUnits(blocks) {
  const units = [];
  for (const b of blocks) {
    if (['p', 'h2', 'h3', 'h4', 'quote'].includes(b.type)) units.push(b);
    else if (b.type === 'list') units.push(...b.items);
    else if (b.type === 'table') for (const row of b.rows) units.push(...row);
    else if (b.type === 'image' && b.caption) units.push({ get text() { return b.caption; }, get zh() { return b.captionZh; }, set zh(v) { b.captionZh = v; } });
  }
  return units.filter((u) => u.text);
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
  const units = translatableUnits(article.blocks);
  const pending = units.map((u, i) => (u.zh ? -1 : i)).filter((i) => i >= 0);
  let changed = false;
  for (let s = 0; s < pending.length; s += batchSize) {
    const idx = pending.slice(s, s + batchSize);
    try {
      const zh = await translateBatch(idx.map((i) => units[i].text), blogCfg);
      if (!zh) break;
      idx.forEach((bi, k) => { units[bi].zh = zh[k]; });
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
  const translatable = translatableUnits(article.blocks);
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
      blocks = extractBlocks(html, meta.url);
      if (blocks.length < 3) throw new Error(`正文段落过少（${blocks.length}），疑似页面结构变化`);
      if (!m.summary) m.summary = deriveSummary(blocks);
      const zhByHash = new Map(translatableUnits(cached?.blocks ?? []).filter((u) => u.zh).map((u) => [hash(u.text), u.zh]));
      for (const u of translatableUnits(blocks)) u.zh = zhByHash.get(hash(u.text)) ?? null;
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
// 视觉与首页同一设计语言（generate.mjs 的 token/字体/导航/圆角，浅色），
// 只从用户双语模板吸收：中文/双语/EN 三档切换、明暗主题切换与偏好记忆。
// 正文流式排版：段落就是段落，无卡片方框、无虚线分隔；双语模式中文段落后
// 跟英文小一号弱色段落自然流动。表格/列表/引用/代码/图片按原文结构渲染。
const CSS = `
:root{--ink:#141414;--paper:#f9f9f9;--block:#efefef;--accent:#ff2d55;--bg:#f9f9f9;--panel:#efefef;--panel2:#efefef;--line:transparent;--text:#141414;--muted:rgba(20,20,20,.65);
--accent2:#141414;--radius:12px;--desc:rgba(20,20,20,.72);
--active-bg:#141414;}

*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);
color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:none}
.wrap{max-width:960px;margin:0 auto;padding:28px 20px 64px}
header.site{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:600;font-size:20px;letter-spacing:.2px;color:var(--text)}
.brand:hover{text-decoration:none}.brand span{color:var(--muted)}
nav.main{display:flex;align-items:center;flex-wrap:wrap}
nav.main a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:0;border-radius:8px;padding:6px 14px;color:var(--muted)!important}
.controls{display:flex;gap:8px;align-items:center;margin-top:14px;flex-wrap:wrap}
.ctl{display:inline-flex;gap:4px;background:var(--panel);padding:3px;border-radius:8px;border:0}
.ctl button{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;
padding:4px 13px;border-radius:8px;cursor:pointer}
.ctl button[aria-pressed="true"]{background:var(--active-bg);color:var(--bg);font-weight:600}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:.5px}
h1{font-size:clamp(24px,4vw,34px);font-weight:600;line-height:1.25;margin:10px 0 6px;word-break:break-word}
h1 .en-sub{display:block;font-size:18px;font-weight:400;color:var(--muted);margin-top:8px}
h2{font-size:17px;font-weight:600;margin:0 0 14px}
.meta{color:var(--muted);font-size:14px}
.lede{color:var(--desc);font-size:17px;margin:16px 0}
.lede b{color:var(--text)}
.note{color:var(--muted);font-size:14px;border:0;padding:2px 0 2px 14px;margin:18px 0}
.tabs{display:inline-flex;gap:6px;flex-wrap:wrap;vertical-align:middle}
.tab{border:0;background:var(--panel);color:var(--muted);border-radius:8px;
padding:5px 14px;font-size:14px}
.tab:hover{background:var(--panel2);color:var(--text);text-decoration:none}
.tab.active{background:var(--active-bg);border-color:transparent;color:var(--bg);font-weight:600}
.row{display:flex;gap:16px;align-items:baseline;padding:15px 18px;background:var(--panel);
border:0;border-radius:12px;margin-bottom:10px;flex-wrap:wrap;color:var(--text)}
a.row:hover{background:var(--panel2);text-decoration:none}
.row .name{font-weight:600}
.row .meta{margin-left:auto;white-space:nowrap}
.row .d{flex-basis:100%;color:var(--muted);font-size:14px}
.badge{color:var(--muted);font-size:12px;margin-left:8px;white-space:nowrap}

article.body{max-width:820px;margin-top:26px;font-size:17px;line-height:1.8}
article.body p{margin:0 0 1.1em}
article.body h2{font-size:22px;font-weight:600;margin:1.8em 0 .6em}
article.body h3{font-size:19px;font-weight:600;margin:1.6em 0 .5em}
article.body h4{font-size:17px;font-weight:600;margin:1.4em 0 .4em}
article.body ul,article.body ol{margin:0 0 1.1em;padding-left:1.5em}
article.body li{margin:.35em 0}
article.body blockquote{margin:0 0 1.1em;padding:2px 0 2px 18px;border:0;color:var(--desc)}
article.body pre{white-space:pre-wrap;background:var(--panel);border:0;border-radius:12px;
padding:16px 18px;font-size:14px;line-height:1.6;overflow-x:auto;
font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;margin:0 0 1.1em}
article.body figure{margin:0 0 1.2em}
article.body figure img{max-width:100%;border-radius:12px;border:0}
article.body figcaption{color:var(--muted);font-size:14px;margin-top:8px}
.table-wrap{overflow-x:auto;margin:0 0 1.2em;border:0;border-radius:12px}
article.body table{border-collapse:collapse;width:100%;font-size:15px;line-height:1.55}
article.body th,article.body td{text-align:left;padding:10px 14px;border:0;vertical-align:top}
article.body thead th{color:var(--muted);font-weight:600}
article.body tbody tr:last-child td{}
.lang-en.secondary{color:var(--muted);font-size:.88em}
p.lang-en.secondary{margin-top:-.55em}
li .lang-en.secondary,td .lang-en.secondary,th .lang-en.secondary,figcaption .lang-en.secondary{display:block}
html[data-lang="zh"] .lang-en{display:none}
html[data-lang="en"] .lang-zh{display:none}
html[data-lang="bilingual"] h1.lang-en,html[data-lang="bilingual"] .lede.lang-en,html[data-lang="bilingual"] .note.lang-en,html[data-lang="bilingual"] .meta.lang-en{display:none}
footer{margin-top:56px;color:var(--muted);font-size:13px;border:0;padding-top:18px}
@media(max-width:820px){nav.main a{margin-left:12px}}
/* 克制过渡：仅颜色类属性，120-250ms ease-out，无位移/缩放/弹跳 */
@view-transition{navigation:auto}
::view-transition-old(root){animation:rotd-vt-out .18s ease-out both}
::view-transition-new(root){animation:rotd-vt-in .18s ease-out both}
@keyframes rotd-vt-out{to{opacity:0}}
@keyframes rotd-vt-in{from{opacity:0}}
*,*::before,*::after{transition:background-color .22s ease-out,color .22s ease-out,border-color .22s ease-out}
a.row,.tab,nav.main a,.rss{transition:background-color .14s ease-out,color .14s ease-out,border-color .14s ease-out}
main#content{transition:opacity .15s ease-out}
main#content.fading{opacity:0}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}@view-transition{navigation:none}}
`;


// 全站设计层（与 generate.mjs 同 token）：四基色、零实线、圆角≤12、玻璃仅 Dock。
// Blog 正文保留流式双语排版，只换外壳与列表块。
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

.ws-page .controls{margin:28px 0 0}
.ws-page .ctl{background:#efefef;border:0;border-radius:8px}
.ws-page .ctl button{color:rgba(20,20,20,.65);border-radius:8px}
.ws-page .ctl button[aria-pressed="true"]{background:#141414;color:#f9f9f9}
.ws-page h1{font-size:34px;font-weight:700;letter-spacing:-.5px}
.ws-page .meta{color:rgba(20,20,20,.65)}
.ws-page .lede{color:rgba(20,20,20,.72)}
.ws-page .note{background:#efefef;border:0;border-radius:12px;padding:16px 20px;color:rgba(20,20,20,.72)}
.ws-page .tab{background:#efefef;border:0;border-radius:8px;color:rgba(20,20,20,.65)}
.ws-page .tab:hover{background:color-mix(in srgb,#efefef 92%,#141414);color:#141414}
.ws-page .tab.active{background:#141414;color:#f9f9f9}
.ws-page .row{background:transparent;border:0;border-radius:12px;padding:16px 20px;color:#141414;margin-bottom:4px}
.ws-page a.row:hover{background:#efefef}
.ws-page .row .d{color:rgba(20,20,20,.65)}
.ws-page .badge{color:rgba(20,20,20,.65)}
.ws-page article.body{color:#141414}
.ws-page article.body blockquote{background:#efefef;border:0;border-radius:12px;padding:16px 20px;color:rgba(20,20,20,.72)}
.ws-page article.body pre{background:#efefef;border:0;border-radius:12px}
.ws-page article.body figure img{border:0;border-radius:12px}
.ws-page .table-wrap{border:0;border-radius:12px;background:#efefef;padding:8px 4px}
.ws-page article.body th,.ws-page article.body td{border:0}
.ws-page article.body tbody tr:nth-child(even){background:rgba(20,20,20,.04)}
.ws-page .lang-en.secondary{color:rgba(20,20,20,.65)}

/* ===== 排版系统（2026-12-23 调研定版，依据见 .agents/docs/typography-research-20261223.md）=====
   间距标尺（4px 基线，M3/Apple 共通）：4/8/12/16/24/32/48/64/96，只用这九档。
   字阶（字号/行高，行高全落 4px 基线）：36/44 页题、24/32 节题、20/28 卡题、
   16/28 正文、14/24 次文、13/20 元信息、12/20 标注。中文行高比 1.5-1.75
   （CLREQ 行距为字号 50%-100% 即行高 1.5-2 倍，扫读取下段，长文取上段）。
   亲密性：标题与所属说明 8-12，说明与内容 24，节与节 48，页题上距 48。
   行长：说明/长文限 40em（中文约 40 字，CLREQ 横排不超 48 字、WCAG CJK 40 字）。 */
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
.ws-page .badge,.ws-page .warn{font-size:12px;line-height:20px;margin-left:var(--sp2)}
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

/* Blog 长文：17/32（行高比 1.88，CLREQ 1.5-2 上段）、行长 40em；
   标题上距远大于下距（亲密性：标题属于其下内容）。 */
.ws-page h1{font-size:32px;line-height:40px;letter-spacing:-.02em;margin:var(--sp6) 0 var(--sp3)}
.ws-page h1 .en-sub{font-size:18px;line-height:28px;margin-top:var(--sp2)}
.ws-page article.body{font-size:17px;line-height:32px;max-width:40em;margin-top:var(--sp6)}
.ws-page article.body p{margin:0 0 var(--sp4)}
.ws-page article.body h2{font-size:24px;line-height:32px;margin:var(--sp7) 0 var(--sp4)}
.ws-page article.body h3{font-size:20px;line-height:28px;margin:var(--sp6) 0 var(--sp3)}
.ws-page article.body h4{font-size:16px;line-height:28px;margin:var(--sp6) 0 var(--sp2)}
.ws-page article.body ul,.ws-page article.body ol{margin:0 0 var(--sp4);padding-left:var(--sp5)}
.ws-page article.body li{margin:var(--sp1) 0}
.ws-page article.body blockquote{margin:0 0 var(--sp4);padding:var(--sp4)}
.ws-page article.body pre{font-size:14px;line-height:24px;padding:var(--sp4);margin:0 0 var(--sp4)}
.ws-page article.body figure{margin:0 0 var(--sp5)}
.ws-page article.body figcaption{font-size:13px;line-height:20px;margin-top:var(--sp2)}
.ws-page .table-wrap{margin:0 0 var(--sp5);padding:var(--sp2)}
.ws-page article.body table{font-size:14px;line-height:24px}
.ws-page article.body th,.ws-page article.body td{padding:var(--sp3) var(--sp4)}
.ws-page p.lang-en.secondary{margin-top:calc(-1*var(--sp2))}

/* UI/UX 修复（2026-12-23）：与主站同一顶栏单行、去 kicker 堆叠 */
.ws-page .wrap{max-width:1120px}
.topbar{flex-wrap:nowrap;gap:var(--sp4);padding:var(--sp2) var(--sp4)}
.topbar .brand{white-space:nowrap;flex:none}
.topnav{flex-wrap:nowrap;gap:0;overflow-x:auto;scrollbar-width:none}
.topnav::-webkit-scrollbar{display:none}
.topnav a{white-space:nowrap;padding:var(--sp2) 6px;flex:none;font-size:13px}
.ws-page .controls{margin:var(--sp5) 0 0}
.ws-page .tabs{margin:var(--sp4) 0}
@media(max-width:860px){.topbar{flex-wrap:wrap}.topnav{order:3;flex-basis:100%}}

/* 二轮修复（2026-12-23）：Blog 顶栏接入全站搜索（与主站同结构/同结果排版）；手机端行元信息允许换行 */
.ws-page .searchbox{position:relative;flex:none}
.ws-page .searchbox input{border:0;background:#efefef;border-radius:8px;padding:var(--sp2) var(--sp3);font:inherit;font-size:14px;line-height:20px;color:#141414;width:148px}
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
@media(max-width:860px){.ws-page .searchbox{margin-left:auto}.ws-page .searchbox input{width:132px}}
@media(max-width:640px){.ws-page .row .meta{white-space:normal;margin-left:0}}
`;
function topbarHtml(rootPrefix) {
  return `<header class="topbar"><a class="brand" href="${rootPrefix}index.html">Repo of the Day</a>`
    + `<nav class="topnav" aria-label="主导航"><a href="${rootPrefix}index.html#today">今日精选</a><a class="active" aria-current="page" href="${rootPrefix}blog/index.html">Blog</a><a href="${rootPrefix}skills/index.html">Skills</a><a href="${rootPrefix}papers/index.html">Papers</a><a href="${rootPrefix}history.html">历史爆款</a><a href="${rootPrefix}archive.html">往期</a><a href="${rootPrefix}collection.html">我的收藏</a><a href="${rootPrefix}compare.html">项目对比</a><a href="${rootPrefix}trends.html">趋势</a></nav>`
    + searchBoxHtml(rootPrefix) + `</header>` + centerActiveNavScript();
}

// 语言切换：偏好 localStorage 跨页记忆；pending 文章默认 EN 且不覆盖已存语言偏好。
// 全站为浅色设计系统，无明暗主题切换（原先的 data-theme 死代码已移除）。
const SCRIPT = `<script>
(function(){
  var root=document.documentElement;
  function press(id,on){var el=document.getElementById(id);if(el)el.setAttribute('aria-pressed',on?'true':'false')}
  function applyLang(l,save){root.setAttribute('data-lang',l);
    press('lang-zh',l==='zh');press('lang-bilingual',l==='bilingual');press('lang-en',l==='en');
    if(save!==false){try{localStorage.setItem('rotd-lang',l)}catch(e){}}}
  // 语言切换：内容先淡出 90ms 再换语言淡入，无位移；reduced-motion 或初始化时直接切换
  var langFading=false;
  function setLang(l,save,animate){
    var m=document.getElementById('content');
    if(!animate||!m||langFading||l===root.getAttribute('data-lang')
      ||window.matchMedia('(prefers-reduced-motion: reduce)').matches){applyLang(l,save);return}
    langFading=true;m.classList.add('fading');
    setTimeout(function(){applyLang(l,save);
      requestAnimationFrame(function(){m.classList.remove('fading');langFading=false})},100);
  }
  document.getElementById('lang-zh').onclick=function(){setLang('zh',true,true)};
  document.getElementById('lang-bilingual').onclick=function(){setLang('bilingual',true,true)};
  document.getElementById('lang-en').onclick=function(){setLang('en',true,true)};
  var l=root.getAttribute('data-default-lang')||'zh';
  if(root.getAttribute('data-force-lang')!=='1'){
    try{l=localStorage.getItem('rotd-lang')||localStorage.getItem('deliverable-lang')||l}catch(e){}
    setLang(l,false);
  }else{setLang(l,false)}
})();
</script>`;

// prefix: 回到 blog/ 根；rootPrefix: 回到站点根。opts.defaultLang/forceLang：pending 文章默认 EN。
function shell(config, title, body, prefix, rootPrefix, opts = {}) {
  const defaultLang = opts.defaultLang ?? 'zh';
  const fullTitle = title.includes('Blog 双语对照') ? title : `${title} · Blog 双语对照`;
  return `<!DOCTYPE html>
<html lang="zh-CN" data-lang="${defaultLang}" data-default-lang="${defaultLang}"${opts.forceLang ? ' data-force-lang="1"' : ''}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(fullTitle)}</title>
<link rel="alternate" type="application/rss+xml" title="Blog 双语对照 RSS（全部厂商）" href="${rootPrefix}blog.xml">
<script>try{var r=document.documentElement;
if(r.getAttribute('data-force-lang')!=='1'){var l=localStorage.getItem('rotd-lang')||localStorage.getItem('deliverable-lang');
if(l)r.setAttribute('data-lang',l)}}catch(e){}</script>
<style>${CSS}${WS_CSS}</style></head><body class="ws-page"><div class="wrap">
${topbarHtml(rootPrefix)}
${opts.heading ? `<h1 class="page-title">${esc(opts.heading)}</h1>` : ''}
<div class="controls">
<span class="ctl" role="group" aria-label="语言切换"><button id="lang-zh" aria-pressed="${defaultLang === 'zh'}">中文</button><button id="lang-bilingual" aria-pressed="false">双语</button><button id="lang-en" aria-pressed="${defaultLang === 'en'}">EN</button></span>
</div>
<main id="content">
${body}
</main>
<footer>译文为非官方学习用途翻译，原文版权归各厂商所有 · 由 GitHub Actions 自动抓取翻译 · 生成于 ${new Date().toISOString()}<br><a href="${rootPrefix}index.html">今日精选</a> · <a href="${rootPrefix}skills/index.html">Skills</a> · <a href="${rootPrefix}papers/index.html">Papers</a> · <a href="${prefix}index.html">Blog 双语对照</a> · <a href="${rootPrefix}archive.html">往期归档</a> · <a href="${rootPrefix}blog.xml">Blog RSS</a></footer>
</div>
${SCRIPT}
</body></html>`;
}

function vendorTabs(activeId, prefix) {
  const tab = (id, label) => `<a class="tab${id === activeId ? ' active' : ''}" href="${prefix}${id}/index.html">${esc(label)}</a>`;
  return VENDORS.map((v) => tab(v.id, v.label)).join('') + tab('more', '更多');
}

function statusBadge(a) {
  if (a.translationStatus === 'translated') return '<span class="badge ok">已翻译</span>';
  if (a.translationStatus === 'summary') return '<span class="badge ok">摘要对照</span>';
  if (a.translationStatus === 'partial') return `<span class="badge">部分翻译 ${a.translatedBlocks}/${a.totalBlocks}</span>`;
  return '<span class="badge">待翻译</span>';
}

function vendorListBody(vendor, articles) {
  const rows = articles.map((a) => `<a class="row" href="${esc(a.slug)}.html">
<span class="name lang-zh">${esc(a.titleZh || a.title)}</span><span class="name lang-en">${esc(a.title)}</span>${statusBadge(a)}
<span class="meta">${esc(a.publishedOn ?? '日期未知')}${a.category ? ` · ${esc(a.category)}` : ''}</span>
${(a.summaryZh || a.summary) ? `<span class="d lang-zh">${esc(a.summaryZh || a.summary)}</span>` : ''}
${a.summary ? `<span class="d lang-en">${esc(a.summary)}</span>` : ''}</a>`).join('');
  return `<div class="tabs">${vendorTabs(vendor.id, '../')}</div>
<p class="meta"><b style="color:var(--text)">${esc(vendor.label)}</b>（${esc(vendor.org)}）：${esc(vendor.note)} 译文非官方，原文见每篇链接。 <a href="feed.xml">${esc(vendor.label)} RSS</a> · <a href="${esc(vendor.home)}">官方 Blog ↗</a></p>
<div style="margin-top:24px">${rows || '<p class="meta">暂无文章（抓取失败或待接入）。</p>'}</div>`;
}

function moreBody() {
  const rows = MORE_VENDORS.map((v) => `<div class="row">
<span class="name">${esc(v.label)}</span><span class="badge">待接入</span>
<span class="meta">${esc(v.org)} · <a href="${esc(v.home)}">${esc(v.home)}</a></span>
<span class="d">${esc(v.status)}。接入前不展示任何抓取内容，避免假装有数据。</span></div>`).join('');
  return `<div class="tabs">${vendorTabs('more', '../')}</div>
<p class="meta">更多厂商：以下为官方 Blog 入口，尚未接入自动抓取与翻译。</p>
<div style="margin-top:24px">${rows}</div>`;
}

// 流式双语渲染：中文在前、英文小一号弱色紧随其后；单语模式靠 CSS 显隐。
// pending（无译文）只渲染英文，中文视图由文首提示说明；partial 缺译处中文回退原文。
function pair(tag, zh, en, hasZh, attrs = '') {
  if (!hasZh) return `<${tag} class="lang-en" ${attrs}>${esc(en)}</${tag}>`;
  return `<${tag} class="lang-zh" ${attrs}>${esc(zh || en)}</${tag}><${tag} class="lang-en secondary" ${attrs}>${esc(en)}</${tag}>`;
}
function unitPair(u, hasZh) {
  if (!hasZh) return `<span class="lang-en">${esc(u.text)}</span>`;
  return `<span class="lang-zh">${esc(u.zh || u.text)}</span><span class="lang-en secondary">${esc(u.text)}</span>`;
}
function blockHtml(b, hasZh) {
  if (b.type === 'code') return `<pre>${esc(b.text)}</pre>`;
  if (b.type === 'list') {
    const tag = b.ordered ? 'ol' : 'ul';
    return `<${tag}>${b.items.map((i) => `<li>${unitPair(i, hasZh)}</li>`).join('')}</${tag}>`;
  }
  if (b.type === 'table') {
    const [head, ...rest] = b.rows;
    const hasHead = head?.some((c) => c.header);
    const rowHtml = (row) => `<tr>${row.map((c) => `<${c.header ? 'th' : 'td'}>${unitPair(c, hasZh)}</${c.header ? 'th' : 'td'}>`).join('')}</tr>`;
    return `<div class="table-wrap"><table>${hasHead ? `<thead>${rowHtml(head)}</thead>` : ''}<tbody>${(hasHead ? rest : b.rows).map(rowHtml).join('')}</tbody></table></div>`;
  }
  if (b.type === 'image') {
    const cap = b.caption ? `<figcaption>${unitPair({ text: b.caption, zh: b.captionZh }, hasZh)}</figcaption>` : '';
    return `<figure><img src="${esc(b.src)}" alt="${esc(b.alt || b.caption || '')}" loading="lazy">${cap}</figure>`;
  }
  if (b.type === 'li') return `<ul><li>${unitPair(b, hasZh)}</li></ul>`;
  if (b.type === 'quote') return pair('blockquote', b.zh, b.text, hasZh);
  if (/^h[2-4]$/.test(b.type)) return pair(b.type, b.zh, b.text, hasZh);
  return pair('p', b.zh, b.text, hasZh);
}

function articleBody(vendor, a) {
  const hasZh = a.translationStatus !== 'pending' && translatableUnits(a.blocks).some((u) => u.zh);
  const blocks = a.blocks.map((b) => blockHtml(b, hasZh)).join('\n');
  const disclaimerZh = a.summaryOnly
    ? '本篇为摘要对照：该厂商文章页为 JS 渲染、正文暂无法抓取，这里只对照官方中英 RSS 的标题与摘要，全文请看原文。'
    : `非官方翻译，仅供学习对照；如有出入以 ${esc(vendor.org)} 原文为准。原文版权归 ${esc(vendor.org)} 所有。`;
  const disclaimerEn = a.summaryOnly
    ? 'Summary only: this vendor renders article bodies with JS, so only the official bilingual RSS title and summary are shown here. See the original for the full text.'
    : `Unofficial translation for study purposes; the original by ${esc(vendor.org)} prevails in case of any discrepancy.`;
  return `<p class="date">${esc(vendor.label)} · ${esc(a.publishedOn ?? '')}${a.category ? ` · ${esc(a.category)}` : ''}</p>
<h1 class="lang-zh">${esc(a.titleZh || a.title)}${a.titleZh ? `<span class="en-sub lang-en">${esc(a.title)}</span>` : ''}</h1>
<h1 class="lang-en">${esc(a.title)}</h1>
<p class="meta lang-zh">原文：<a href="${esc(a.url)}">${esc(a.url)}</a> · 翻译状态：${esc(a.translationStatus)}${a.translator ? ` · 译者：${esc(a.translator)}` : ''} · <a href="index.html">← ${esc(vendor.label)} 文章列表</a></p>
<p class="meta lang-en">Original: <a href="${esc(a.url)}">${esc(a.url)}</a> · Translation: ${esc(a.translationStatus)} · <a href="index.html">← ${esc(vendor.label)} articles</a></p>
${(a.summaryZh || a.summary) ? `<p class="lede lang-zh"><b>摘要</b>：${esc(a.summaryZh || a.summary)}</p>` : ''}
${a.summary ? `<p class="lede lang-en"><b>Summary</b>: ${esc(a.summary)}</p>` : ''}
<p class="note lang-zh">${disclaimerZh}</p>
<p class="note lang-en">${disclaimerEn}</p>
${hasZh ? '' : '<p class="note lang-zh"><b>待翻译</b>：本篇译文尚未生成，中文视图暂无正文；请切换到 EN 阅读原文，翻译完成后此处自动更新。</p>'}
<article class="body">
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
  if (!process.env.LLM_API_KEY)
    console.warn('blog: 未配置 LLM_API_KEY，翻译降级为原文+「待翻译」发布（抓取/缓存译文/Qwen 官方中文摘要不受影响，补配 key 后自动补翻）');
  if (blogCfg.enabled === false) return { vendors: [], articles: [], translationEnabled: !!process.env.LLM_API_KEY };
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
  const all = VENDORS.flatMap((v) => byVendor.get(v.id))
    .sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));

  await mkdir(join(ROOT, 'dist/blog/more'), { recursive: true });
  for (const vendor of VENDORS) {
    const articles = byVendor.get(vendor.id);
    await mkdir(join(ROOT, 'dist/blog', vendor.id), { recursive: true });
    await writeFile(join(ROOT, 'dist/blog', vendor.id, 'index.html'),
      shell(config, `${vendor.label} · Blog 双语对照`, vendorListBody(vendor, articles), '../', '../../', { heading: 'Blog 双语对照' }));
    for (const a of articles) {
      const pending = a.translationStatus === 'pending' || !translatableUnits(a.blocks).some((u) => u.zh);
      await writeFile(join(ROOT, 'dist/blog', vendor.id, `${a.slug}.html`),
        shell(config, a.titleZh || a.title, articleBody(vendor, a), '../', '../../',
          pending ? { defaultLang: 'en', forceLang: true } : {}));
    }
    await writeFile(join(ROOT, 'dist/blog', vendor.id, 'feed.xml'),
      feedXml(config, articles, `${vendor.label} Blog 双语对照 · ${config.site.title}`, `blog/${vendor.id}/`));
  }
  // 默认 Claude：blog/index.html 即 Claude 列表（Tab 高亮 Claude）
  const claude = vendorById('claude');
  await writeFile(join(ROOT, 'dist/blog/index.html'),
    shell(config, 'Blog 双语对照', vendorListBody(claude, byVendor.get('claude'))
      .replaceAll('href="../', 'href="')
      .replaceAll('<a class="row" href="', '<a class="row" href="claude/')
      .replaceAll('href="feed.xml"', 'href="claude/feed.xml"'), '', '../', { heading: 'Blog 双语对照' }));
  await writeFile(join(ROOT, 'dist/blog/more/index.html'),
    shell(config, '更多厂商 · Blog 双语对照', moreBody(), '../', '../../', { heading: '更多厂商' }));
  // 旧 Claude 文章 URL 兼容：blog/<slug>.html → blog/claude/<slug>.html
  for (const a of byVendor.get('claude')) {
    await writeFile(join(ROOT, 'dist/blog', `${a.slug}.html`), redirectPage(`claude/${a.slug}.html`, a.title));
  }
  await writeFile(join(ROOT, 'dist/blog.xml'),
    feedXml(config, all, `Blog 双语对照（全部厂商） · ${config.site.title}`, 'blog/'));
  console.log(`blog: 生成 ${VENDORS.length} 厂商列表 + ${all.length} 篇文章页 + 更多页 + blog.xml 总 feed + 每厂商 feed`);
  return { vendors: VENDORS.map((v) => ({ ...v, articles: byVendor.get(v.id) })), articles: all, translationEnabled: !!process.env.LLM_API_KEY };
}

// 首页卡片（generate.mjs 调用）：每个厂商精选最新 2 篇；完整文章进入独立 Blog 页面。
export function blogHomeSection(blogData, escFn) {
  const vendors = blogData?.vendors ?? [];
  if (!vendors.length) return '';
  const tabs = vendors.map((v, i) =>
    `<button type="button" class="blog-tab${i === 0 ? ' active' : ''}" data-vendor="${escFn(v.id)}">${escFn(v.label)}</button>`).join('')
    + '<a class="blog-tab" href="blog/more/index.html">更多</a>';
  const panels = vendors.map((v, i) => {
    const cards = v.articles.slice(0, 2).map((a) => `<article class="mag-card">
<p class="src-line">${escFn(v.label)}${a.publishedOn ? ` · ${escFn(a.publishedOn)}` : ''} · ${a.translationStatus === 'translated' ? '已翻译' : a.translationStatus === 'summary' ? '摘要对照' : a.translationStatus === 'partial' ? `部分翻译 ${a.translatedBlocks}/${a.totalBlocks}` : '待翻译'}</p>
<h3 class="mag-title"><a href="blog/${escFn(v.id)}/${escFn(a.slug)}.html">${escFn(a.titleZh || a.title)}</a></h3>
${a.titleZh && a.titleZh !== a.title ? `<p class="mag-title-en" lang="en">${escFn(a.title)}</p>` : ''}
<p class="mag-summary">${escFn(a.summaryZh || a.summary || '')}</p>
<p class="mag-meta"><a href="blog/${escFn(v.id)}/${escFn(a.slug)}.html">双语对照阅读 →</a></p>
</article>`).join('')
      || '<p class="section-note">暂无文章。</p>';
    return `<div class="blog-panel" data-vendor="${escFn(v.id)}"${i === 0 ? '' : ' hidden'}><div class="mag-grid">${cards}</div>
<p class="section-note" style="margin-top:24px"><a href="blog/${escFn(v.id)}/index.html">${escFn(v.label)} 全部文章 →</a> · <a href="blog/${escFn(v.id)}/feed.xml">${escFn(v.label)} RSS</a></p></div>`;
  }).join('');
  const degradeNote = blogData?.translationEnabled ? ''
    : '当前未配置翻译密钥，新文章保留原文并明确标记待翻译；补配后自动补翻，已缓存译文与官方中文摘要照常显示。';
  return `<section id="blog"><div class="section-head"><h2>Blog 双语对照 <span class="tabs">${tabs}</span></h2>
<p class="section-note">Claude / ChatGPT / DeepSeek / DeepMind / Qwen 官方 Blog，段落级中英对照（非官方翻译；Qwen 为摘要对照）。${degradeNote}<a href="blog/index.html">进入 Blog →</a> · <a href="blog.xml">Blog 总 RSS</a></p></div>
${panels}
<style>.blog-tab{border:0;background:var(--panel);color:var(--muted);border-radius:8px;padding:5px 14px;font-size:14px;cursor:pointer;font-family:inherit}
.blog-tab:hover{background:var(--panel2);color:var(--text);text-decoration:none}
.blog-tab.active{background:var(--active-bg);border-color:transparent;color:var(--text);font-weight:600}
.blog-tab{transition:background-color .16s ease-out,color .16s ease-out,border-color .16s ease-out}
.blog-panel{transition:opacity .15s ease-out}.blog-panel.fading{opacity:0}
h2 .tabs{display:inline-flex;gap:6px;flex-wrap:wrap;vertical-align:middle;margin-left:8px}</style>
<script>(function(){var tabs=document.querySelectorAll('.blog-tab[data-vendor]'),panels=document.querySelectorAll('.blog-panel'),busy=false;
function show(b,fadeIn){tabs.forEach(function(x){x.classList.toggle('active',x===b)});
panels.forEach(function(p){var on=p.dataset.vendor===b.dataset.vendor;
if(on&&fadeIn)p.classList.add('fading');else p.classList.remove('fading');p.hidden=!on});
if(fadeIn)requestAnimationFrame(function(){requestAnimationFrame(function(){
panels.forEach(function(p){p.classList.remove('fading')})})})}
tabs.forEach(function(b){b.addEventListener('click',function(){
if(busy||b.classList.contains('active'))return;
var cur=null;panels.forEach(function(p){if(!p.hidden)cur=p});
if(!cur||window.matchMedia('(prefers-reduced-motion: reduce)').matches){show(b,false);return}
busy=true;cur.classList.add('fading');
setTimeout(function(){show(b,true);busy=false},100);});});})();</script>
</section>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  await runBlog(config);
}
