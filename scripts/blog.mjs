// Anthropic blog 双语对照 — 零依赖（Node 20+ 内置 fetch/fs）
//
// 数据流：
// 1. 抓 anthropic.com/engineering、/research（config 可开 /news）列表页，
//    优先解析 Next.js RSC payload（self.__next_f.push 的 JSON 字符串）中
//    {title, slug:{current}, articleType, publishedOn, category} 对象；
//    解析不到时降级为正则提取站内文章链接（标题/日期可能缺失）。
// 2. 抓文章页 <article>，提取段落级文本块（h2/h3/p/li/code），
//    从第一段实质正文开始，过滤目录/相关文章/导航页脚。
//    原文+元数据+译文缓存 data/blog/<slug>.json，只翻一次；
//    原文变更时按段落文本哈希复用已有译文。
// 3. 翻译走 OpenAI 兼容接口：env LLM_API_KEY / LLM_BASE_URL / LLM_MODEL。
//    无 key 或翻译失败不崩溃：生成原文页并标注「待翻译」。
// 4. 生成 dist/blog/index.html、dist/blog/<slug>.html（左右双栏对照）、
//    dist/blog.xml（RSS）。被 generate.mjs 集成调用，也可独立运行：
//    node scripts/blog.mjs
//
// 版权：译文为非官方学习用途翻译，页面显著标注原文链接与声明；
// 原文版权归 Anthropic 所有。

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (compatible; repository-of-the-day blog mirror)';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const unesc = (s) => String(s ?? '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;|&rsquo;/g, "'").replace(/&lsquo;/g, "'")
  .replace(/&ldquo;|&rdquo;/g, '"').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const stripTags = (s) => unesc(String(s ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

// ---------- 列表解析 ----------
function parseRscArticles(html) {
  // RSC payload 是 push([1, "<json-escaped text>"]) 的字符串块，逐块 JSON 解码后拼接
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
    if (!bySlug.has(m[2])) {
      bySlug.set(m[2], { title, slug: m[2], articleType: m[3], publishedOn: m[4], category: m[5] ?? null });
    }
  }
  return [...bySlug.values()];
}

function parseLinkArticles(html) {
  // 降级：正则提取站内文章链接（无标题/日期，用 slug 占位）
  const out = new Map();
  for (const m of html.matchAll(/href="\/(research|news)\/([a-z0-9][a-z0-9-]*)"/g)) {
    if (m[2].startsWith('team')) continue;
    if (!out.has(m[2])) {
      out.set(m[2], {
        title: m[2].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        slug: m[2], articleType: m[1], publishedOn: null, category: null, degraded: true,
      });
    }
  }
  return [...out.values()];
}

const SOURCE_DEFS = {
  engineering: { path: '/engineering', keep: (a) => a.category === 'Engineering' },
  research: { path: '/research', keep: (a) => a.articleType === 'research' },
  news: { path: '/news', keep: (a) => a.articleType === 'news' },
};

async function fetchArticleList(blogCfg) {
  const perSource = blogCfg.perSource ?? 5;
  const merged = new Map();
  for (const [source, def] of Object.entries(SOURCE_DEFS)) {
    if (!blogCfg.sources?.[source]) continue;
    let articles = [];
    try {
      const html = await fetchText(`https://www.anthropic.com${def.path}`);
      articles = parseRscArticles(html).filter(def.keep);
      if (!articles.length) {
        articles = parseLinkArticles(html);
        console.warn(`blog: ${source} RSC 解析为空，降级链接提取 ${articles.length} 条`);
      }
    } catch (e) {
      console.warn(`blog: ${source} 列表抓取失败：${e.message}`);
      continue;
    }
    articles.sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
    for (const a of articles.slice(0, perSource)) {
      const prev = merged.get(a.slug);
      if (prev) { if (!prev.sources.includes(source)) prev.sources.push(source); }
      else merged.set(a.slug, { ...a, sources: [source] });
    }
    console.log(`blog: ${source} 取最新 ${Math.min(perSource, articles.length)} 篇`);
  }
  return [...merged.values()].sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
}

// ---------- 正文提取 ----------
function extractBlocks(html) {
  const article = html.match(/<article[\s\S]*?<\/article>/)?.[0]
    ?? html.match(/<main[\s\S]*?<\/main>/)?.[0] ?? html;
  const raw = [];
  for (const m of article.matchAll(/<(h2|h3|p|li|pre)[^>]*>([\s\S]*?)<\/\1>/g)) {
    const type = m[1] === 'pre' ? 'code' : m[1];
    const text = stripTags(m[2]);
    if (text) raw.push({ type, text });
  }
  // 从第一段实质正文（长 p）开始，丢弃目录/标签/相关文章等前置块
  const start = raw.findIndex((b) => b.type === 'p' && b.text.length >= 80);
  const blocks = [];
  for (const b of raw.slice(start < 0 ? 0 : start)) {
    if (/^Related articles/i.test(b.text)) continue;
    if (b.type === 'li' && b.text.length < 12) continue;
    if (blocks.length && blocks[blocks.length - 1].text === b.text) continue; // 连续重复
    blocks.push(b);
  }
  return blocks;
}

function extractMeta(html, fallback) {
  const title = stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '') || fallback.title;
  const summary = unesc(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
  const date = fallback.publishedOn ?? html.match(/\b(20\d\d-\d\d-\d\d)\b/)?.[1] ?? null;
  return { title, summary, publishedOn: date };
}

// ---------- 翻译（OpenAI 兼容，段落对齐，缓存只翻一次） ----------
async function translateBatch(texts, blogCfg) {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  const base = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = process.env.LLM_MODEL || blogCfg.model || 'gpt-4o-mini';
  const glossary = Object.entries(blogCfg.glossary ?? {})
    .map(([en, zh]) => `${en} → ${zh}`).join('；');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model, temperature: 0.2,
      messages: [
        { role: 'system', content: `你是技术文章译者。将英文段落译为简体中文，保持技术准确性与原文语气。术语表（严格遵守）：${glossary}。代码、命令、产品名（Claude、Messages API 等）保留原文。只输出 JSON 数组，元素个数与输入段落数严格相等，每项为对应译文字符串，不要任何解释。` },
        { role: 'user', content: JSON.stringify(texts) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const content = data.choices?.[0]?.message?.content ?? '';
  const jsonText = content.match(/\[[\s\S]*\]/)?.[0];
  const arr = jsonText ? JSON.parse(jsonText) : null;
  if (!Array.isArray(arr) || arr.length !== texts.length) {
    throw new Error(`译文段落数不匹配：期望 ${texts.length}，得到 ${Array.isArray(arr) ? arr.length : '非数组'}`);
  }
  return arr.map(String);
}

async function translateArticle(article, blogCfg) {
  // 返回 true 表示有新译文写入
  if (!process.env.LLM_API_KEY) return false;
  const batchSize = blogCfg.translateBatch ?? 8;
  const pending = [];
  article.blocks.forEach((b, i) => {
    if (b.type === 'code') { b.zh = b.text; return; } // 代码不译
    if (!b.zh) pending.push(i);
  });
  let changed = false;
  for (let s = 0; s < pending.length; s += batchSize) {
    const idx = pending.slice(s, s + batchSize);
    try {
      const zh = await translateBatch(idx.map((i) => article.blocks[i].text), blogCfg);
      if (!zh) break;
      idx.forEach((bi, k) => { article.blocks[bi].zh = zh[k]; });
      changed = true;
    } catch (e) {
      console.warn(`blog: ${article.slug} 翻译批次失败（保留 pending）：${e.message}`);
      break;
    }
  }
  if (!article.titleZh || !article.summaryZh) {
    try {
      const [t, s] = await translateBatch([article.title, article.summary || article.title], blogCfg);
      article.titleZh = t; if (article.summary) article.summaryZh = s;
      changed = true;
    } catch (e) { console.warn(`blog: ${article.slug} 标题翻译失败：${e.message}`); }
  }
  if (changed) {
    article.translator = `machine:${process.env.LLM_MODEL || blogCfg.model || 'gpt-4o-mini'}`;
    article.translatedAt = new Date().toISOString();
  }
  return changed;
}

function refreshStatus(article) {
  const translatable = article.blocks.filter((b) => b.type !== 'code');
  const done = translatable.filter((b) => b.zh).length;
  article.translationStatus = done === 0 ? 'pending' : done === translatable.length ? 'translated' : 'partial';
  article.translatedBlocks = done;
  article.totalBlocks = translatable.length;
}

// ---------- 缓存读写 ----------
async function loadCached(slug) {
  try { return JSON.parse(await readFile(join(ROOT, 'data/blog', `${slug}.json`), 'utf8')); }
  catch { return null; }
}
async function loadAllCached() {
  try {
    const files = (await readdir(join(ROOT, 'data/blog'))).filter((f) => f.endsWith('.json'));
    const out = [];
    for (const f of files) {
      try { out.push(JSON.parse(await readFile(join(ROOT, 'data/blog', f), 'utf8'))); } catch { /* 跳过坏文件 */ }
    }
    return out.sort((a, b) => (b.publishedOn ?? '').localeCompare(a.publishedOn ?? ''));
  } catch { return []; }
}

async function syncArticle(meta, blogCfg) {
  const url = `https://www.anthropic.com/${meta.articleType === 'news' ? 'news' : 'research'}/${meta.slug}`;
  const cached = await loadCached(meta.slug);
  let article;
  try {
    const html = await fetchText(url);
    const m = extractMeta(html, meta);
    const blocks = extractBlocks(html);
    if (blocks.length < 3) throw new Error(`正文段落过少（${blocks.length}），疑似页面结构变化`);
    // 按段落文本哈希复用已有译文（原文微调不重翻整篇）
    const zhByHash = new Map((cached?.blocks ?? []).filter((b) => b.zh).map((b) => [hash(b.text), b.zh]));
    for (const b of blocks) b.zh = zhByHash.get(hash(b.text)) ?? null;
    article = {
      slug: meta.slug, title: m.title, titleZh: cached?.titleZh ?? null,
      summary: m.summary, summaryZh: cached?.summaryZh ?? null,
      category: meta.category, articleType: meta.articleType, sources: meta.sources,
      publishedOn: m.publishedOn, url, fetchedAt: cached?.fetchedAt ?? new Date().toISOString(),
      translator: cached?.translator ?? null, translatedAt: cached?.translatedAt ?? null,
      blocks,
    };
  } catch (e) {
    if (!cached) { console.warn(`blog: ${meta.slug} 抓取失败且无缓存，跳过：${e.message}`); return null; }
    console.warn(`blog: ${meta.slug} 抓取失败，沿用缓存：${e.message}`);
    article = cached;
  }
  await translateArticle(article, blogCfg);
  refreshStatus(article);
  // 每小时检查时若内容与译文都没变，不写文件：否则 fetchedAt 变化会让
  // workflow 每小时回提交一次空变更，污染仓库历史。
  const stripFetchedAt = (a) => JSON.stringify({ ...a, fetchedAt: null });
  if (!cached || stripFetchedAt(article) !== stripFetchedAt(cached)) {
    article.fetchedAt = new Date().toISOString();
    await mkdir(join(ROOT, 'data/blog'), { recursive: true });
    await writeFile(join(ROOT, 'data/blog', `${article.slug}.json`), JSON.stringify(article, null, 2) + '\n');
  }
  console.log(`blog: ${article.slug}《${article.title}》${article.publishedOn ?? '日期未知'} 段落 ${article.blocks.length} 译文 ${article.translatedBlocks}/${article.totalBlocks}（${article.translationStatus}）`);
  return article;
}

// ---------- 页面生成（与主站深色风格一致） ----------
const CSS = `
:root{--bg:#0b0e14;--panel:#12161f;--panel2:#171c28;--line:#232a3a;--text:#e6eaf2;--muted:#94a0b4;--accent:#f5c542;--accent2:#58a6ff;--green:#3fb950;--radius:18px}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(900px 500px at 80% -10%,#1c2a4a 0,transparent 60%),var(--bg);color:var(--text);font:16px/1.65 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
a{color:var(--accent2);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1100px;margin:0 auto;padding:28px 20px 64px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap}
.brand{font-weight:800;font-size:20px}.brand span{color:var(--accent)}
nav a{margin-left:18px;color:var(--muted);font-size:14px}
.rss{border:1px solid var(--line);border-radius:999px;padding:6px 14px;color:var(--accent)!important}
.date{color:var(--muted);margin:34px 0 8px;font-size:14px;letter-spacing:2px}
h1{font-size:clamp(24px,4vw,36px);line-height:1.3;margin:8px 0}
.meta{color:var(--muted);font-size:14px}
.notice{background:#1d2740;border:1px solid var(--line);border-radius:12px;padding:12px 16px;color:#c9d2e0;font-size:14px;margin:20px 0}
.row{display:block;padding:18px;background:var(--panel);border:1px solid var(--line);border-radius:14px;margin-bottom:12px;color:var(--text)}
.row:hover{text-decoration:none;border-color:var(--accent2)}
.row .t{font-weight:700;font-size:18px}.row .tz{color:var(--accent);font-weight:700}
.row .d{color:var(--muted);font-size:14px;margin-top:6px}
.badge{display:inline-block;background:#4a3410;color:var(--accent);border-radius:6px;padding:1px 8px;font-size:12px;margin-left:8px;vertical-align:2px}
.badge.ok{background:#12351c;color:var(--green)}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:0;margin-top:10px}
.colhead{color:var(--muted);font-size:13px;letter-spacing:2px;padding:10px 18px;border-bottom:1px solid var(--line)}
.pair{display:contents}
.cell{padding:12px 18px;border-bottom:1px solid #1a2030;overflow-wrap:break-word}
.cell.en{color:#c9d2e0;border-right:1px solid #1a2030}
.cell h2,.cell h3{margin:6px 0;color:var(--text)}
.cell pre{white-space:pre-wrap;background:var(--panel2);border-radius:10px;padding:12px;font-size:13px;overflow-x:auto}
.pending{color:var(--muted);font-style:italic}
footer{margin-top:56px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);padding-top:18px}
@media(max-width:820px){.cols{grid-template-columns:1fr}.cell.en{border-right:none;padding-bottom:2px;border-bottom:none}.cell.zh{padding-top:2px}.colhead.zh{display:none}}
`;

function shell(config, title, body, depth = 1) {
  const up = '../'.repeat(depth);
  return `<!DOCTYPE html>
<html lang="${esc(config.site.language)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · a/ Blog 双语对照</title>
<link rel="alternate" type="application/rss+xml" title="Anthropic Blog 双语对照 RSS" href="${up}blog.xml">
<style>${CSS}</style></head><body><div class="wrap">
<header><div class="brand">★ Repository <span>Of The Day</span></div>
<nav><a href="${up}index.html">今日精选</a><a href="${up}blog/index.html">a/ Blog</a><a href="${up}archive.html">往期归档</a><a class="rss" href="${up}blog.xml">Blog RSS</a></nav></header>
${body}
<footer>译文为非官方学习用途翻译，原文版权归 Anthropic 所有 · 由 GitHub Actions 自动抓取翻译 · 生成于 ${new Date().toISOString()}</footer>
</div></body></html>`;
}

function statusBadge(a) {
  if (a.translationStatus === 'translated') return '<span class="badge ok">双语对照</span>';
  if (a.translationStatus === 'partial') return `<span class="badge">部分翻译 ${a.translatedBlocks}/${a.totalBlocks}</span>`;
  return '<span class="badge">待翻译</span>';
}

function blogIndexBody(articles) {
  const rows = articles.map((a) => `<a class="row" href="${esc(a.slug)}.html">
<div class="t">${esc(a.title)}${statusBadge(a)}</div>
${a.titleZh ? `<div class="tz">${esc(a.titleZh)}</div>` : ''}
<div class="meta">${esc(a.publishedOn ?? '日期未知')} · ${esc(a.category ?? a.articleType)} · ${(a.sources ?? []).join(' / ')}</div>
<div class="d">${esc(a.summaryZh || a.summary || '')}</div></a>`).join('');
  return `<p class="date">ANTHROPIC BLOG · 双语对照</p><h1>a/ Blog</h1>
<p class="meta">Anthropic engineering / research 文章的段落级中英对照。Anthropic 无官方 RSS，这里自动监控、翻译、沉淀。译文非官方，原文见每篇链接。</p>
<div style="margin-top:24px">${rows || '<p class="meta">暂无文章。</p>'}</div>`;
}

function blockCell(b, lang) {
  const text = lang === 'zh' ? b.zh : b.text;
  if (b.type === 'code') return `<pre>${esc(b.text)}</pre>`;
  if (!text) return '<p class="pending">（待翻译）</p>';
  if (b.type === 'h2') return `<h2>${esc(text)}</h2>`;
  if (b.type === 'h3') return `<h3>${esc(text)}</h3>`;
  if (b.type === 'li') return `<p>• ${esc(text)}</p>`;
  return `<p>${esc(text)}</p>`;
}

function blogArticleBody(a) {
  const pairs = a.blocks.map((b) => `<div class="pair">
<div class="cell en">${blockCell(b, 'en')}</div>
<div class="cell zh">${blockCell(b, 'zh')}</div></div>`).join('');
  return `<p class="date">${esc(a.publishedOn ?? '')} · ${esc(a.category ?? a.articleType)}</p>
<h1>${esc(a.title)}</h1>
${a.titleZh ? `<h1 style="color:var(--accent)">${esc(a.titleZh)}</h1>` : ''}
<p class="meta">原文：<a href="${esc(a.url)}">${esc(a.url)}</a> · 翻译状态：${esc(a.translationStatus)}${a.translator ? ` · 译者：${esc(a.translator)}` : ''}</p>
<div class="notice">非官方翻译，仅供学习对照；如有出入以 Anthropic 原文为准。原文版权归 Anthropic 所有。</div>
<div class="cols"><div class="colhead">ENGLISH</div><div class="colhead zh">简体中文</div>${pairs}</div>`;
}

function blogFeedXml(config, articles) {
  const base = config.site.url || 'https://github.com/';
  const items = articles.map((a) => `  <item>
    <title>${esc(a.titleZh ? `${a.titleZh}（${a.title}）` : a.title)}</title>
    <link>${esc(base)}blog/${esc(a.slug)}.html</link>
    <guid isPermaLink="false">anthropic-blog-${esc(a.slug)}</guid>
    <pubDate>${new Date((a.publishedOn ?? new Date().toISOString().slice(0, 10)) + 'T01:00:00Z').toUTCString()}</pubDate>
    <description>${esc((a.summaryZh || a.summary || '') + `\n原文：${a.url}（非官方双语对照）`)}</description>
  </item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Anthropic Blog 双语对照 · ${esc(config.site.title)}</title>
  <link>${esc(base)}blog/</link>
  <description>Anthropic engineering / research 文章中英对照（非官方翻译）</description>
  <language>${esc(config.site.language)}</language>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
</channel></rss>
`;
}

// ---------- 主入口（generate.mjs 集成 / 独立运行共用） ----------
export async function runBlog(config) {
  const blogCfg = config.blog ?? {};
  if (blogCfg.enabled === false) return [];
  let fresh = [];
  try {
    const list = await fetchArticleList(blogCfg);
    for (const meta of list) {
      const a = await syncArticle(meta, blogCfg);
      if (a) fresh.push(a);
    }
  } catch (e) {
    console.warn(`blog: 同步失败，沿用缓存生成页面：${e.message}`);
  }
  // 页面包含全部缓存文章（新文章自动加入，旧文章保留沉淀）
  const articles = await loadAllCached();
  await mkdir(join(ROOT, 'dist/blog'), { recursive: true });
  await writeFile(join(ROOT, 'dist/blog/index.html'), shell(config, 'a/ Blog', blogIndexBody(articles)));
  for (const a of articles) {
    await writeFile(join(ROOT, 'dist/blog', `${a.slug}.html`), shell(config, a.title, blogArticleBody(a)));
  }
  await writeFile(join(ROOT, 'dist/blog.xml'), blogFeedXml(config, articles));
  console.log(`blog: 生成 ${articles.length} 篇文章页 + 列表 + blog.xml（本次同步 ${fresh.length} 篇）`);
  return articles;
}

// 首页卡片（generate.mjs 调用，样式复用主站 CSS 类）
export function blogHomeSection(articles, escFn) {
  if (!articles?.length) return '';
  const rows = articles.slice(0, 3).map((a) => `<div class="row">
<a class="name" href="blog/${escFn(a.slug)}.html">${escFn(a.titleZh || a.title)}</a>${statusBadge(a)}
<span class="meta">${escFn(a.publishedOn ?? '')} · ${escFn(a.category ?? a.articleType)}</span>
<span class="d">${escFn(a.summaryZh || a.summary || '')}</span></div>`).join('');
  return `<section><h2>a/ Blog 双语对照</h2>
<p class="section-note">Anthropic engineering / research 最新文章，段落级中英对照（非官方翻译）。<a href="blog/index.html">全部文章 →</a> · <a href="blog.xml">Blog RSS</a></p>
${rows}</section>`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = JSON.parse(await readFile(join(ROOT, 'config.json'), 'utf8'));
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  await runBlog(config);
}
