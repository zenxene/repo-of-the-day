# DESIGN.md — repo-of-the-day design principles

> This site is a reading site opened daily for scanning: the subject is today's
> repositories, Skills, Papers, and Blog headlines themselves. Interface
> information is compressed to the minimum; hierarchy is built from size,
> weight, lightness, and position. High-frequency entries (the top bar's real
> section navigation) are within easy reach; low-frequency explanation appears
> only where needed. References convey aesthetics only and never copy
> composition; this site has its own face.

## Subject and whitespace

- Large continuous blank areas: page margins 48px, section spacing 48px, block inner spacing 24px (scale in "Typography system").
- Tour-guide small print and decorative subtitles are prohibited (kickers, masthead subtitles, and footer explanation paragraphs have been removed); necessary labels are kept: data basis (the ranking basis of Repository Of The Day / Historical Hits), anomalous flags, subscription entries — these are judgment basis, not decoration.
- Content blocks take text as the subject; no large hero images compete with headlines; media keeps its original colors.

## Four base colors

At most four UI base colors globally, grayscale included, with the accent color occupying one slot:

| Base color | Value | Use |
|---|---|---|
| Ink | `#141414` | Body text, source blocks, selected fill |
| Paper | `#f9f9f9` | Page background, reversed text |
| Block | `#efefef` | Content blocks, control backgrounds |
| Accent | `#ff2d55` | Stars gained today (this one semantic only) |

Muted colors are always derived from ink/paper opacity (e.g. `rgba(20,20,20,.55)`), never new base colors; hover block color is derived from block and ink via `color-mix`. Glass-composited transitional colors do not count.

## Layering: zero solid lines, radii, glass

- Zero solid lines: no strokes, divider lines, grid lines, underline indicators, or line-imitating hard shadows (a shadow with blur < 8px counts as line imitation). Modules are distinguished by whitespace, color blocks, and soft shadows; tables use block backgrounds plus alternating-row ink opacity, quotes/notes use block backgrounds, links use no underline.
- Selection and keyboard focus use fill/reversal: top bar, tabs, and language controls select as ink background with paper text; `:focus-visible` likewise uses reversed fill, never a stroke outline.
- Corner radius never exceeds 12px: blocks 12, controls/navigation items 8. Component defaults for buttons, navigation, and dialogs are checked item by item; no 999px pills remain.
- Glass is rare: the whole site has exactly one frosted-glass area, the top bar (the high-frequency navigation zone), covering far less than 10% of the viewport; the body stays opaque. Under `prefers-reduced-transparency`, the top bar turns solid.

## Response: reading rhythm

Extremely quiet at rest, responsive everywhere on interaction. The reading rhythm leans spacious:

- Page enter/exit cross-fade 180ms; language/tab switching fades in and out with zero displacement.
- Hover: block rises 2px + background deepens slightly, 220ms, displacement springs once (`cubic-bezier(.2,.8,.25,1.12)`); press scales to .98 with immediate response; focus uses reversed fill. Input and cursor never wait for animation.
- Under `prefers-reduced-motion: reduce`, all transitions and animations turn off; state feedback (selection/focus fill) remains distinguishable.

## Bilingual and content structure

- Bilingual single-column flow: each Chinese paragraph is followed by a smaller, muted English paragraph; table-style comparison and paragraph boxes are prohibited.
- Original structure is preserved: tables, lists, code, quotes, and image captions render as original blocks.
- Blog shares the home page's design language; site-wide style fragmentation is prohibited.

## Checking

Before pushing, run `node scripts/check-design.mjs`: it scans the generator scripts and `dist/` pages and reports base-color overruns (hex outside the four base colors), solid lines (non-zero border/outline), underlines, corner radius > 12px, gradients, line-imitating hard shadows, decorative symbols, over-long/over-sprung transitions, and missing reduced-motion handling. The checker only reports; it never modifies the site.

## Typography system (researched and finalized 2026-12-23)

Basis: Material 3 type scale and 4dp baseline, Apple HIG type scale (large title 34/41, body 17/22, minimum 11), W3C CLREQ (Chinese line spacing is 50%-100% of font size, i.e. line height 1.5-2x; horizontal line length at most 48 characters), WCAG 2.2 (CJK line length about 40 characters; line height at least 1.5x to avoid losing content). Research record: `.agents/docs/typography-research-20261223.md`.

- The spacing scale uses only nine steps: 4/8/12/16/24/32/48/64/96px (`--sp1`-`--sp9`). Off-scale values such as 14/18/22/56/72 are prohibited; inline styles are bound by the same constraint.
- Type scale (font size/line height, line heights all on the 4px baseline): page title 36/44, section title 24/32, card title 20/28, body 16/28, secondary text 14/24, metadata 13/20, annotation 12/20; Blog long-form 17/32. Title letter-spacing -0.01 to -0.02em; body text has no letter-spacing.
- Proximity: title to its description 8-12, description to content 24, section to section 48, page-title top spacing 48; a title's top spacing is far larger than its bottom spacing — the title belongs to the content below it.
- Line length: basis explanations and long-form text are capped at 40em wide (about 40 Chinese characters) and never span the full column.
- Navigation tap targets are 44px high (Apple minimum touch target), 36px on mobile.

## Replication method (2026-12-23 iron rule)

Mechanical replication is prohibited. First analyze the reference's structure (task/data semantics), philosophy (aesthetic principles), and adaptation (transferable vs. form-specific), then adapt; analysis records live in `.agents/docs/`. This site's adaptation conclusion: borrow the philosophy, not the form — with no subscription/unread data there is no source-avatar row and no unread dots; desktop scanning means no bottom tab bar; sections use their real names; boards use typographic rows, not card walls.

## Diagnostic restructuring (2026-12-23)

- P0: the home page opens with an overview strip (per-section counts and anchors), in the order Repository Of The Day -> Skills -> Papers -> Blog -> Historical Hits; cards equal height, summaries truncated to three lines, metadata sunk to the bottom; external text is cleaned of CDATA residue (`]]>` / ` <![CDATA[`) before rendering, and the parsing layer cleans the same way.
- P1: top-bar global search (static `search-index.json`, covering Today/Skills/Papers/Blog/History/past issues); Skills page filtering by text + language + topic and sorting by score/stars/today's increment; independent browse pages per section (new `history.html`), with home-page section headers linking straight through.
- Adaptation: no framework or backend is introduced; search/filtering is progressive enhancement, and board content is complete with JS disabled.
- P2: My Collection is local private reading state (collected / read later / read), generating no unread dots and uploading no state; project comparison covers at most four repositories; Trends & Archive draw only the real stars/forks snapshots in history.json, with no interpolation and no extrapolation. Personal state and public trend data are separated; charts are progressively enhanced with native SVG.

- Catalog basis (P1): the 100-entry Skills/Papers candidate catalogs are for browsing only; the home page and RSS still publish by daily top ten / top five; history keeps only the current day's catalog, with older catalogs rolled off to prevent bloat.

## UI/UX fixes (2026-12-23)

Top bar on a single line (site name | navigation | search; navigation scrolls horizontally on mobile); the overview strip does not duplicate the navigation; cards take natural height rather than forced equal height; hidden actions occupy no space (revealed on hover, persistent on touch); filter controls collapse into dropdowns instead of a wall of buttons; long basis text folds away, subject first. Audit record: `.agents/docs/uiux-repair-20261223.md`.
