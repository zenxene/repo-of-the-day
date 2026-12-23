#!/usr/bin/env node
// check-design.mjs — 设计法则检查器（见 DESIGN.md）：四基色/零实线/圆角≤12/玻璃稀少/阅读节奏
// 用法：node scripts/check-design.mjs [文件...]
//   无参数：扫描 scripts/generate.mjs、scripts/blog.mjs 与 dist/ 下全部 .html（存在时）
//   有参数：只扫描给定文件（.html 只查 <style> 块，避免误报文章正文）
// 只报告违规，不修改任何文件。违规 exit 1，干净 exit 0。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// 唯一允许的强调色：低饱和灰蓝（深/浅主题）
const ALLOWED_ACCENTS = new Set(['#ff2d55']);
const BASE_COLORS = new Set(['#141414', '#f9f9f9', '#efefef', '#ff2d55']);
// chroma = max(R,G,B)-min(R,G,B)；灰蓝为 71/89，黄色系与高饱和色远超此
const CHROMA_LIMIT = 95;
const DECORATIVE_SYMBOLS = ['★', '☆', '⑂', '⚖', '✦', '✧'];

const violations = [];
const report = (file, line, rule, detail) =>
  violations.push(`${file}:${line} [${rule}] ${detail}`);

function hueAndChroma(r, g, b) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const chroma = max - min;
  if (chroma === 0) return { hue: 0, chroma };
  let hue;
  if (max === r) hue = ((g - b) / chroma) % 6;
  else if (max === g) hue = (b - r) / chroma + 2;
  else hue = (r - g) / chroma + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue, chroma };
}

function checkColor(file, line, label, r, g, b) {
  const { hue, chroma } = hueAndChroma(r, g, b);
  if (hue >= 30 && hue <= 75 && chroma > 40)
    report(file, line, '黄色系强调色', `${label}（hue ${Math.round(hue)}°）`);
  else if (chroma > CHROMA_LIMIT && !ALLOWED_ACCENTS.has(label.toLowerCase()))
    report(file, line, '高饱和强调色', `${label}（chroma ${chroma}，仅允许灰蓝 #7d9fc4/#3d6396）`);
}

// 取出要检查的 CSS 文本段：.html 只取 <style> 块，保留行号偏移
function cssSegments(file, text) {
  if (!file.endsWith('.html')) return [{ text, lineOffset: 0 }];
  const segs = [];
  for (const m of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
    const before = text.slice(0, m.index);
    segs.push({ text: m[1], lineOffset: before.split('\n').length - 1 });
  }
  return segs;
}

function checkFile(file) {
  const text = readFileSync(file, 'utf8');
  const rel = file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file;

  // 装饰符号：只查版式层（.html 全文；脚本中含 HTML 标签的行），
  // RSS 描述等纯文本内容里的 ★ 是数据标注，不属版式装饰，不误报
  text.split('\n').forEach((ln, i) => {
    if (!file.endsWith('.html') && !/<[a-zA-Z]/.test(ln)) return;
    for (const s of DECORATIVE_SYMBOLS)
      if (ln.includes(s)) report(rel, i + 1, '装饰符号', `出现 ${s}，改纯文字标签`);
  });

  let hasTransition = false;
  let hasReducedMotion = text.includes('prefers-reduced-motion');

  for (const seg of cssSegments(file, text)) {
    seg.text.split('\n').forEach((ln, i) => {
      const line = seg.lineOffset + i + 1;

      for (const m of ln.matchAll(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g)) {
        let h = m[1];
        if (h.length === 3) h = [...h].map(c => c + c).join('');
        checkColor(rel, line, '#' + h.toLowerCase(),
          parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
      }
      for (const m of ln.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)/g))
        checkColor(rel, line, m[0], +m[1], +m[2], +m[3]);

      if (/(linear|radial|conic)-gradient\s*\(/.test(ln))
        report(rel, line, '渐变/glow', ln.trim().slice(0, 80));
      for (const m of ln.matchAll(/(box-shadow|text-shadow)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (v === 'none') continue;
        if (m[1] === 'text-shadow') report(rel, line, '阴影/glow', `text-shadow:${v.slice(0, 60)}`);
        else { const px = [...v.matchAll(/(-?[\d.]+)px/g)].map(x => parseFloat(x[1]));
          if (px.length >= 3 && px[2] < 8) report(rel, line, '仿线硬阴影', `box-shadow:${v.slice(0, 60)}（模糊 <8px）`); }
      }
      if (/drop-shadow\s*\(/.test(ln))
        report(rel, line, '阴影/glow', 'filter drop-shadow');

      // 强调边框：border/outline 声明里出现强调色变量、彩色 hex 或不透明 rgba
      for (const m of ln.matchAll(/(border(?:-(?:top|bottom|left|right))?|outline)\s*:\s*([^;}]+)/g)) {
        const v = m[2];
        if (/var\(--accent/.test(v))
          report(rel, line, '强调边框', `${m[1]}:${v.trim().slice(0, 60)}`);
        const hex = v.match(/#([0-9a-fA-F]{6})\b/);
        if (hex) {
          const h = hex[1];
          const { chroma } = hueAndChroma(
            parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
          if (chroma > 40)
            report(rel, line, '强调边框', `${m[1]} 使用彩色 #${h.toLowerCase()}`);
        }
        const rgba = v.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/);
        if (rgba && parseFloat(rgba[1]) > 0.12)
          report(rel, line, '强调边框', `${m[1]} 边框不透明度 ${rgba[1]} > .12（仅允许弱中性 .06）`);
      }

      // 亮反色块：纯白底或以文字色为底
      if (/background(?:-color)?\s*:\s*(#fff(?:fff)?\b|white\b|var\(--text\))/.test(ln))
        report(rel, line, '亮反色块', ln.trim().slice(0, 80));

      // 零实线：border/outline 只允许 0/none/transparent
      for (const m of ln.matchAll(/(border(?:-(?:top|bottom|left|right))?|outline)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (!/^(0|none|transparent)\b/.test(v) && !/transparent/.test(v))
          report(rel, line, '实线', `${m[1]}:${v.slice(0, 60)}（零实线，用留白/色块/柔和投影）`);
      }
      if (/text-decoration\s*:\s*underline/.test(ln))
        report(rel, line, '下划线', ln.trim().slice(0, 80));
      for (const m of ln.matchAll(/border-radius\s*:\s*([^;}]+)/g))
        for (const r of m[1].matchAll(/([\d.]+)(px|%)/g))
          if ((r[2] === 'px' && parseFloat(r[1]) > 12) || (r[2] === '%' && parseFloat(r[1]) > 12))
            report(rel, line, '圆角超限', `border-radius:${m[1].trim()} > 12px`);
      // 四基色：hex 只允许墨/纸/块/强调（媒体原色不在样式层）
      for (const m of ln.matchAll(/#([0-9a-fA-F]{6})\b/g))
        if (!BASE_COLORS.has('#' + m[1].toLowerCase()))
          report(rel, line, '基色超限', `#${m[1].toLowerCase()} 不在四基色内（弱色用墨的透明度派生）`);

      // 过渡：120–250ms；位移/缩放可轻弹一次（cubic-bezier y≤1.2）
      for (const m of ln.matchAll(/(transition|animation)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (v === 'none' || v.startsWith('none')) continue;
        hasTransition = true;
        for (const t of v.matchAll(/([\d.]+)(ms|s)\b/g)) {
          const ms = t[2] === 's' ? parseFloat(t[1]) * 1000 : parseFloat(t[1]);
          if (ms > 250)
            report(rel, line, '过渡超时长', `${m[1]} ${ms}ms > 250ms`);
          else if (ms > 0 && ms < 120)
            report(rel, line, '过渡过短近卡切', `${m[1]} ${ms}ms < 120ms`);
        }
        if (/cubic-bezier\(([^)]+)\)/.test(v)) {
          const nums = v.match(/cubic-bezier\(([^)]+)\)/)[1].split(',').map(Number);
          if (nums.some((n, i) => n < 0 || n > (i % 2 ? 1.2 : 1)))
            report(rel, line, '弹跳缓动', `${m[1]} cubic-bezier(${nums.join(',')})`);
        }
        if (/\b(bounce|elastic)\b/.test(v))
          report(rel, line, '弹跳缓动', `${m[1]}:${v.slice(0, 60)}`);
      }
    });
  }

  // 旧 URL 跳转桩（meta refresh、无样式）不是页面，不查过渡
  const isRedirectStub = file.endsWith('.html') && /http-equiv="refresh"/.test(text) && !/<style/.test(text);
  if (isRedirectStub) return;
  if (!hasTransition)
    report(rel, 1, '过渡缺失/硬切', '未找到任何 transition/animation 声明，切换将卡切');
  if (!hasReducedMotion)
    report(rel, 1, 'reduced-motion 缺失', '未找到 prefers-reduced-motion 处理');
  // 排版系统防回退：生成脚本必须带间距标尺 token 与页题字阶（DESIGN.md「排版系统」）
  if (/scripts\/(generate|blog)\.mjs$/.test(rel)) {
    if (!text.includes('--sp7:48px')) report(rel, 1, '排版标尺缺失', '未找到 --sp7:48px 间距 token');
    if (!text.includes('.page-title{font-size:36px;line-height:44px'))
      report(rel, 1, '页题字阶回退', 'page-title 应为 36px/44px');
  }
}

function collectHtml(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...collectHtml(p));
    else if (e.endsWith('.html')) out.push(p);
  }
  return out;
}

let files = process.argv.slice(2);
if (files.length === 0) {
  files = [join(ROOT, 'scripts/generate.mjs'), join(ROOT, 'scripts/blog.mjs')];
  const dist = join(ROOT, 'dist');
  if (existsSync(dist)) files.push(...collectHtml(dist));
}

for (const f of files) checkFile(f);

if (violations.length) {
  console.log(`设计检查：${violations.length} 处违规（扫描 ${files.length} 个文件）`);
  for (const v of violations) console.log('  ' + v);
  process.exit(1);
}
console.log(`设计检查：干净（扫描 ${files.length} 个文件，无违规）`);
