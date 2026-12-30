#!/usr/bin/env node
// check-design.mjs — design-law checker (see DESIGN.md): four base colors / zero solid lines / radius <= 12 / sparing glass / reading rhythm
// Usage: node scripts/check-design.mjs [files...]
//   No args: scan scripts/generate.mjs, scripts/blog.mjs and every .html under dist/ (when present)
//   With args: scan only the given files (.html checks only <style> blocks, to avoid flagging article body text)
// Reports violations only; modifies nothing. Violations exit 1, clean exits 0.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The only allowed accent color: low-saturation grey-blue (dark/light themes)
const ALLOWED_ACCENTS = new Set(['#ff2d55']);
const BASE_COLORS = new Set(['#141414', '#f9f9f9', '#efefef', '#ff2d55']);
// chroma = max(R,G,B)-min(R,G,B); grey-blue is 71/89, yellows and high-saturation colors far exceed this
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
    report(file, line, 'yellow accent color', `${label} (hue ${Math.round(hue)} deg)`);
  else if (chroma > CHROMA_LIMIT && !ALLOWED_ACCENTS.has(label.toLowerCase()))
    report(file, line, 'high-saturation accent color', `${label} (chroma ${chroma}; only grey-blue #7d9fc4/#3d6396 allowed)`);
}

// Extract the CSS text segments to check: .html takes only <style> blocks, preserving line-number offsets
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

  // Decorative symbols: layout layer only (full text for .html; lines containing HTML tags in scripts);
  // a star in plain-text content such as RSS descriptions is data annotation, not layout decoration, so it is not flagged
  text.split('\n').forEach((ln, i) => {
    if (!file.endsWith('.html') && !/<[a-zA-Z]/.test(ln)) return;
    for (const s of DECORATIVE_SYMBOLS)
      if (ln.includes(s)) report(rel, i + 1, 'decorative symbol', `found ${s}; use a plain-text label`);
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
        report(rel, line, 'gradient/glow', ln.trim().slice(0, 80));
      for (const m of ln.matchAll(/(box-shadow|text-shadow)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (v === 'none') continue;
        if (m[1] === 'text-shadow') report(rel, line, 'shadow/glow', `text-shadow:${v.slice(0, 60)}`);
        else { const px = [...v.matchAll(/(-?[\d.]+)px/g)].map(x => parseFloat(x[1]));
          if (px.length >= 3 && px[2] < 8) report(rel, line, 'line-like hard shadow', `box-shadow:${v.slice(0, 60)} (blur < 8px)`); }
      }
      if (/drop-shadow\s*\(/.test(ln))
        report(rel, line, 'shadow/glow', 'filter drop-shadow');

      // Accent borders: an accent-color variable, a colored hex, or an opaque rgba in a border/outline declaration
      for (const m of ln.matchAll(/(border(?:-(?:top|bottom|left|right))?|outline)\s*:\s*([^;}]+)/g)) {
        const v = m[2];
        if (/var\(--accent/.test(v))
          report(rel, line, 'accent border', `${m[1]}:${v.trim().slice(0, 60)}`);
        const hex = v.match(/#([0-9a-fA-F]{6})\b/);
        if (hex) {
          const h = hex[1];
          const { chroma } = hueAndChroma(
            parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
          if (chroma > 40)
            report(rel, line, 'accent border', `${m[1]} uses colored #${h.toLowerCase()}`);
        }
        const rgba = v.match(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/);
        if (rgba && parseFloat(rgba[1]) > 0.12)
          report(rel, line, 'accent border', `${m[1]} border opacity ${rgba[1]} > .12 (only weak neutral .06 allowed)`);
      }

      // Bright inverted blocks: pure-white background or text color used as background
      if (/background(?:-color)?\s*:\s*(#fff(?:fff)?\b|white\b|var\(--text\))/.test(ln))
        report(rel, line, 'bright inverted block', ln.trim().slice(0, 80));

      // Zero solid lines: border/outline may only be 0/none/transparent
      for (const m of ln.matchAll(/(border(?:-(?:top|bottom|left|right))?|outline)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (!/^(0|none|transparent)\b/.test(v) && !/transparent/.test(v))
          report(rel, line, 'solid line', `${m[1]}:${v.slice(0, 60)} (zero solid lines; use whitespace/color blocks/soft shadow)`);
      }
      if (/text-decoration\s*:\s*underline/.test(ln))
        report(rel, line, 'underline', ln.trim().slice(0, 80));
      for (const m of ln.matchAll(/border-radius\s*:\s*([^;}]+)/g))
        for (const r of m[1].matchAll(/([\d.]+)(px|%)/g))
          if ((r[2] === 'px' && parseFloat(r[1]) > 12) || (r[2] === '%' && parseFloat(r[1]) > 12))
            report(rel, line, 'radius over limit', `border-radius:${m[1].trim()} > 12px`);
      // Four base colors: hex may only be ink/paper/block/accent (media original colors are not in the style layer)
      for (const m of ln.matchAll(/#([0-9a-fA-F]{6})\b/g))
        if (!BASE_COLORS.has('#' + m[1].toLowerCase()))
          report(rel, line, 'base color over limit', `#${m[1].toLowerCase()} is not one of the four base colors (derive weak colors from ink opacity)`);

      // Transitions: 120-250ms; translate/scale may ease with one slight overshoot (cubic-bezier y <= 1.2)
      for (const m of ln.matchAll(/(transition|animation)\s*:\s*([^;}]+)/g)) {
        const v = m[2].trim();
        if (v === 'none' || v.startsWith('none')) continue;
        hasTransition = true;
        for (const t of v.matchAll(/([\d.]+)(ms|s)\b/g)) {
          const ms = t[2] === 's' ? parseFloat(t[1]) * 1000 : parseFloat(t[1]);
          if (ms > 250)
            report(rel, line, 'transition too long', `${m[1]} ${ms}ms > 250ms`);
          else if (ms > 0 && ms < 120)
            report(rel, line, 'transition too short, near hard cut', `${m[1]} ${ms}ms < 120ms`);
        }
        if (/cubic-bezier\(([^)]+)\)/.test(v)) {
          const nums = v.match(/cubic-bezier\(([^)]+)\)/)[1].split(',').map(Number);
          if (nums.some((n, i) => n < 0 || n > (i % 2 ? 1.2 : 1)))
            report(rel, line, 'bouncy easing', `${m[1]} cubic-bezier(${nums.join(',')})`);
        }
        if (/\b(bounce|elastic)\b/.test(v))
          report(rel, line, 'bouncy easing', `${m[1]}:${v.slice(0, 60)}`);
      }
    });
  }

  // Old-URL redirect stubs (meta refresh, no styles) are not pages; skip the transition check
  const isRedirectStub = file.endsWith('.html') && /http-equiv="refresh"/.test(text) && !/<style/.test(text);
  if (isRedirectStub) return;
  if (!hasTransition)
    report(rel, 1, 'missing transition/hard cut', 'no transition/animation declaration found; switching will hard-cut');
  if (!hasReducedMotion)
    report(rel, 1, 'missing reduced-motion', 'no prefers-reduced-motion handling found');
  // Typography-system anti-regression: generator scripts must carry the spacing-scale tokens and the page-title type step (DESIGN.md, Typography system)
  if (/scripts\/(generate|blog)\.mjs$/.test(rel)) {
    if (!text.includes('--sp7:48px')) report(rel, 1, 'missing typography scale', '--sp7:48px spacing token not found');
    if (!text.includes('.page-title{font-size:36px;line-height:44px'))
      report(rel, 1, 'page-title type step regressed', 'page-title should be 36px/44px');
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
  console.log(`design check: ${violations.length} violations (scanned ${files.length} files)`);
  for (const v of violations) console.log('  ' + v);
  process.exit(1);
}
console.log(`design check: clean (scanned ${files.length} files, no violations)`);
