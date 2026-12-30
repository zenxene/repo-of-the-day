# Repository Of The Day

A daily selection of GitHub projects worth watching: a light, minimal static site plus RSS, generated and deployed to GitHub Pages every day by GitHub Actions. Zero servers, zero dependencies (Node 20+ built-in `fetch`/`fs`).

**Site (direct links):**

- Home: https://zenxene.github.io/repo-of-the-day/
- Blog bilingual comparison: https://zenxene.github.io/repo-of-the-day/blog/
- Skills: https://zenxene.github.io/repo-of-the-day/skills/
- Papers recommendations: https://zenxene.github.io/repo-of-the-day/papers/
- My Collection (browser-local): https://zenxene.github.io/repo-of-the-day/collection.html
- Project comparison: https://zenxene.github.io/repo-of-the-day/compare.html
- Project trends: https://zenxene.github.io/repo-of-the-day/trends.html
- RSS: https://zenxene.github.io/repo-of-the-day/feed.xml · https://zenxene.github.io/repo-of-the-day/blog.xml · https://zenxene.github.io/repo-of-the-day/skills.xml · https://zenxene.github.io/repo-of-the-day/papers.xml

The pages carry two boards plus one blog group, each with a different basis; none impersonates another:

1. **Repository Of The Day (top three)** — real daily increments, answering "what is rising today".
2. **Historical Hits board** — lifetime score, answering "what exploded historically and has stood the test of time".
3. **Papers recommendations** — five papers a day, with signals drawn mainly from the papers themselves (citation velocity / cited-by relationships / topic matches), answering "which papers are worth reading today".
4. **Blog bilingual comparison** — tab switching across the official blogs of five vendors, Claude (default) / ChatGPT / DeepSeek / DeepMind / Qwen, with paragraph-level Chinese-English comparison, plus a "More" list of vendors awaiting integration, answering "what highlights has each vendor published".

## Repository language

Everything that enters this repository is written in English: code and comments, README and all documentation, file and directory names, commit messages, and PR/Issue titles and bodies. The only exceptions are product content itself — reader-facing Chinese copy and Chinese reading samples. The named exceptions are:

- `data/**` — Chinese editorial, blog, and history content served to readers (originals, translations, and daily selection records).
- `dist/**` — generated site output with Chinese UI and content.
- `scripts/*.mjs` — Chinese UI strings, prompts, and labels embedded in the generators; these are product copy rendered on the site, not code documentation.
- `config.json` — Chinese source names, labels, glossary entries, keyword lists, and editorial reasons that drive the Chinese product output.

Chinese outside these named paths is not permitted. Before pushing, run `python3 ~/.agents/gate/repo_english_gate.py <files to push...>` to scan for CJK characters, naming each exception file with `--allow <path>`; an unnamed hit stops the push.

## Why two boards

v1 had only the lifetime-score board, which selected `morluto/rea` (about 495,000 stars, lifetime average velocity about 2,060/day) as "Repository Of The Day" — but lifetime average velocity only shows that it exploded historically, not that it is rising today. The Search API provides no star history curve, so real daily increments cannot be computed from it. v2 therefore separates the two things: Repository Of The Day uses a real same-day increment data source, while the lifetime score is kept but demoted to the Historical Hits board, with its basis explicitly labeled.

## Repository Of The Day: real daily increments (top three)

Data source priority:

1. **GitHub Trending daily board** `https://github.com/trending?since=daily`: the page itself carries each repository's "N stars today", a real same-day increment. The generator regex-parses repository name, stars gained today, description, language, and total stars/forks; fewer than 3 parsed entries is treated as a page-structure change and falls back to the next source.
2. **Self-built snapshot differences**: every day, star/fork snapshots of the top 50 of the candidate pool plus all Trending repositories are merged into the `snapshots` field of that day's entry in `data/history.json` (no new file; the existing workflow only commits `history.json` back, zero extra operations). From the next day on, differences (normalized by the interval in days) give daily increments: when Trending works, they cross-check it (the comparison is written to `crossCheck` in `data.json`); when Trending fails, they take over as the data source, and the page labels the source.
3. If both fail, the page shows an explicitly labeled fallback; nothing is written to history and no data is fabricated.

Ranking and thresholds: ranked primarily by stars gained today; the quality threshold is having a description and not being on the exclusion list (Trending itself already excludes forks); license is only a tie-breaker at equal increments and is displayed, never a hard gate (top candidates get one extra API call to fill in the license; failure does not block). Repositories that made the top three within the last `historyExcludeDays` (default 60) days are excluded, preventing the same project from dominating day after day; if fewer than three remain after exclusion, the anti-repeat rule is automatically relaxed to guarantee a top three. `history.json` records each day's `todayTop` top three and `todaySource`; the `repo` field is kept as today's No. 1 for compatibility with older logic.

## Historical Hits board: lifetime score (out of 100, transparent and tunable)

Candidate sources (multiple Search API queries): high-star repositories created in the last 30 days, repositories created in the last 90 days and recently active, and recently active projects under `config.topics`. Hard filters: forks, archived repositories, exclusion list.

| Dimension | Weight | Formula |
|---|---|---|
| Growth velocity | 35 | `stars / repository age (days)`, i.e. lifetime average velocity, log-scaled, capped at 2,000 stars/day |
| Total stars | 20 | Log-scaled, capped at 500,000 |
| Fork heat | 10 | Log-scaled, capped at 50,000 |
| Recent activity | 15 | Linear decay by days since last push; 0 days full marks, 30 days zero |
| Open-source license | 5 | Full marks if a license exists |
| Description completeness | 5 | Full marks for a description of 30+ characters, 3 points for any description |
| Topic tags | 10 | Full marks for 5+ topics |

### How anomalous magnitudes are handled (decision and rationale)

Repositories with stars >= 250,000 are flagged "anomalous magnitude · manual verification needed", but are **not deleted and not additionally down-weighted**. Reasons:

- Only a single-digit number of repositories worldwide reach this magnitude; some are real (e.g. kernel and framework projects) and some have clearly anomalous data (e.g. rea's 495,000 stars / 119,000 forks). The generator has no reliable basis to automatically distinguish real from fake; hard deletion would injure real projects, and hard down-weighting would mask the problem with a made-up coefficient.
- The existing log caps (velocity 2,000/day, total 500k, forks 50k) already limit how much an anomalous magnitude can score — it can at most max out those three items, never crush everything without bound; its high rank on the historical board is itself the faithful result of the "exploded historically" basis.
- Judgment is handed back to the reader: the anomalous flag is shown explicitly on the page and in the selection rationale, and readers click into the repository to verify for themselves, which is more honest than the algorithm quietly deciding for them.
- If a repository's data is confirmed fabricated, exclude it manually via `config.exclude.repos` — the existing, explicit disposal channel.

Likewise, lifetime average velocity naturally favors new repositories; under the historical board's basis that is a feature, not a bug: it looks for projects that "exploded and are still active", and the page copy already states it is not today's heat.

## Skills board (independent tab)

The top-navigation **Skills** page (`skills/index.html`, RSS `skills.xml`) separately tracks currently popular agent skills, a daily top ten, with a top-three section on the home page. The basis matches the Historical Hits board, with an independent candidate pool:

- Candidate queries: `topic:agent-skills` / `topic:claude-skills` plus keywords `"agent skills"` / `"claude skills"` (name/description), active within the last `skills.activeDays` (default 90) days, with a description, stars >= `skills.minStars` (default 10), and topics or name/description must be skill-related.
- Ranking: the same lifetime score as the Historical Hits board (out of 100, weights in `config.weights`), not daily-increment ranking; anomalous magnitudes (stars >= 250,000) are flagged the same way.
- Daily increments: self-built snapshot differences (`skillsSnapshots` in the `history.json` entry, top 50 of the candidate pool); after one day of accumulation, rows show "today +N"; nothing is fabricated on the first day.
- De-duplication: repositories that made the Skills top ten within the last `historyExcludeDays` (default 60) days are not re-selected (consistent with the main board); when candidates run short, the rule relaxes automatically, guaranteeing daily rotation and continuous discovery of new skills.
- Snapshots and the board live in the new `skillsTop` / `skillsSource` / `skillsSnapshots` fields of that day's `history.json` entry, without breaking the existing structure and without workflow changes; a Skills query failure does not drag down the main board or the Blog, and the page explicitly shows the data as temporarily unavailable.

## Papers recommendations (independent tab)

The top-navigation **Papers** page (`papers/index.html`, RSS `papers.xml`) recommends five papers a day, with a top-three section on the home page. Papers are not repositories on GitHub, so signals come mainly from the papers themselves; author implementation code is only a bonus:

- **Candidate pool**: new arXiv papers from `cs.AI / cs.CL / cs.LG / cs.SE` in the last `papers.lookbackDays` (default 14) days form the main pool; citation candidates from Semantic Scholar topic search form an optional pool (the unauthenticated API is shared-rate-limited and often returns 429; on failure the page explicitly shows the degradation and fabricates nothing); `papers.manualInclude` can manually include specified arXiv papers (`arxivId` + `expiresOn` deadline + public-value `reason`), exempt from the recency window and topic-match requirements, with the signal line explicitly showing "manually included"; a paper selected recently is not pinned again and appears in only one issue.
- **Selection signals** (by strength): citation velocity (self-built daily snapshot differences of Semantic Scholar `citationCount`, stored in `papersSnapshots` in the `history.json` entry, shown after one day of accumulation, with the first day explicitly showing no snapshot; Semantic Scholar indexing of new papers lags, and when a paper is not yet indexed the page explicitly shows the citation signal as still accumulating); cited-by relationships (`influentialCitationCount` plus being cited directly by arXiv ID in that day's Repository Of The Day / Skills board descriptions); topic matches against the public-attention surface (agent runtime / tool governance / memory / sandbox / evaluation / multi-agent, keywords in title + abstract); the bonus item is author-published implementation code (GitHub links in the abstract/comments, labeled as author implementation with a fixed bonus; repository stars are displayed only as evidence-strength reference and do not score; Semantic Scholar candidates have a 180-day age cap, `papers.s2MaxAgeDays`, preventing old highly-cited classics from crushing today's new papers with citation totals).
- **Scoring**: topic <= 30 + citation total <= 25 (log-scaled) + citation velocity <= 25 (log-scaled) + influential citations <= 10 + recency <= 10 + author implementation code 5; the composition is written to `scoreBreakdown` in `data.json` for verification.
- **Exclusions and anomalies**: pure surveys (titles containing survey/review/overview, etc.), clickbait titles, and duplicates (de-duplicated by arXiv ID/title; selected within the last `historyExcludeDays` days are not repeated, relaxed when candidates run short) are excluded; weekly citation growth > 300 or citations > 50,000 within a year of publication are flagged "anomalous magnitude · manual verification needed", not deleted.
- **The display trio**: paper link (arXiv/DOI), matched signals with values, and a one-sentence recommendation reason (a public-value statement: topic + first-sentence extraction from the abstract, not tied to any private project). When all data sources fail, the page explicitly shows temporary unavailability and fabricates no recommendations; snapshots and the board live in that day's `history.json` entry as `papersTop` / `papersSource` / `papersSnapshots` / `papersNote`, with no workflow changes needed.

## Blog bilingual comparison (multi-vendor)

Vendor tabs across the top: **Claude (default) -> ChatGPT -> DeepSeek -> DeepMind -> Qwen -> More**. The home-page card area switches by tab among each vendor's latest 3 posts; inside Blog, the vendor tabs switch at the top and the full width below is that vendor's article list; each vendor has one static page `blog/<vendor>/index.html` reachable directly, and articles are single-column bilingual pages `blog/<vendor>/<slug>.html` (same design language as the home page: light theme, same tokens/fonts/navigation, top bar with site-wide search; adopting the bilingual template's Chinese / bilingual / EN three-way switch with site-wide remembered preference. Body text is flowing layout with no paragraph boxes: in bilingual mode, each Chinese paragraph is followed by a smaller, muted English paragraph; tables from the original (including Anthropic's ARIA div tables), lists, quotes, code, and images are rendered in their original structure). Old Claude article URLs `blog/<slug>.html` keep redirect pages for compatibility.

Why these five: Claude has the highest engineering/research density (default); ChatGPT and DeepMind have official RSS with fetchable body text; DeepSeek's official updates have English originals; Qwen's official RSS has both Chinese and English versions. Meta AI / Kimi / xAI / Mistral / Cohere sit on the "More" page, listing only official entry points and pending-integration status, without pretending to have content.

Vendor data sources (measured 2026-12-10, all official sources):

| Vendor | List source | Body text | Comparison form |
|---|---|---|---|
| Claude | anthropic.com has no official RSS; parse the Next.js RSC payload (engineering/research; `config.blog.sources` can toggle news) | Paragraph extraction from the article page `<article>` | Full-text paragraph comparison |
| ChatGPT | OpenAI official RSS `openai.com/news/rss.xml` | Article-page body extraction | Full-text paragraph comparison |
| DeepSeek | Article links from `deepseek.com/news/` | English article page `/en/news/<slug>/` | Full-text paragraph comparison |
| DeepMind | Official RSS `deepmind.google/blog/rss.xml` | Article-page body extraction | Full-text paragraph comparison |
| Qwen | Official RSS `qwen.ai/research/rss` plus Chinese edition `?language=zh-CN` | Article pages are JS-rendered; body text cannot be fetched | **Summary comparison** (official Chinese/English titles + summaries, explicitly labeled; no fabricated body text) |

- **Cache**: originals + metadata + translations are stored in `data/blog/<vendor>/<slug>.json`, paragraph-aligned, translated only once; when an original is lightly revised, existing translations are reused by paragraph-text hash. Old articles are kept. The old Claude cache `data/blog/<slug>.json` remains readable as a migration fallback.
- **Translation**: an OpenAI-compatible API, batch-translating by translatable unit (paragraph / heading / list item / table cell / figure caption; code and images are not translated), with translations cached and reused by unit-text hash, using the `config.blog.glossary` term list. Environment variables: `LLM_API_KEY` (required for translation), `LLM_BASE_URL` (default `https://api.openai.com/v1`), `LLM_MODEL` (default `config.blog.model`). **No key, no crash**: original pages are generated and marked "awaiting translation". Qwen summary translations come from the official Chinese RSS, not machine translation.
- **RSS**: `blog.xml` aggregates all vendors (titles carry a vendor prefix), plus one `blog/<vendor>/feed.xml` per vendor for separate subscription; separate from the Repository Of The Day `feed.xml`.
- **Copyright**: translations are unofficial, for study purposes; every article prominently labels the original link and a disclaimer; copyright in the originals belongs to the respective vendors.

Run locally on its own: `node scripts/blog.mjs` (or `npm run blog`); `node scripts/generate.mjs` calls it in integrated fashion, and a blog failure does not drag down the main site.

### Enabling hourly monitoring (workflow v3; can be enabled before `LLM_API_KEY` exists)

The workflow file cannot be pushed from the cloud (the GitHub App has no workflows write permission); the paste-in text is ready: paste the full text of `docs/workflow-daily-v3.yml` to replace `.github/workflows/daily.yml` (via the GitHub web editor or a local git commit); committing to main activates it, and the push itself triggers one run for verification. The current remote daily.yml has only the daily `37 1 * * *` cron and commits back only `data/history.json`; v3 differs as follows:

1. The cron adds an hourly `17 1-23 * * *` (UTC, checking vendor blogs for new articles at :17 every hour; Repository Of The Day is reused within the same day and never changes hands intraday). Hour 00 is excluded to avoid generating a new day's board before the daily selection; the daily `37 1 * * *` remains as the selection fallback. GitHub schedules may be delayed (hourly delays are acceptable; a whole round not triggering is the failure case).
2. The generation step injects `LLM_API_KEY` (Secrets) and `LLM_BASE_URL` / `LLM_MODEL` (Variables, may be left empty for defaults). **When unconfigured they are empty strings, and the generator degrades automatically without crashing.**
3. The commit-back expands from only `data/history.json` to `data/history.json data/blog` (new articles' original/translation caches are committed back to the repository, so hourly runs do not lose repeated fetches).

**Translation/summary degradation without `LLM_API_KEY`** (enable hourly first, add the key later):

| Stage | Without a key | After adding a key |
|---|---|---|
| Blog fetching and publishing | Published hourly as usual | Unchanged |
| New article body text | Published in the original, marked "awaiting translation"; article page defaults to EN | Automatically backfilled as paragraph-level bilingual comparison in the next round |
| Home-page card titles/summaries | Fall back to the English original; the section note explicitly states the degradation | Chinese titles/summaries shown, English title kept in small type |
| Cached translations | Shown bilingually as usual (`data/blog` cache) | Unchanged, translated only once |
| Qwen summary comparison | Official Chinese RSS, bilingual as usual | Unchanged, no machine translation |
| Summary generation | Official summary or first-paragraph extraction, independent of the LLM; no fabricated Chinese summaries | Summary translations translated together with the title |

How to add the key: repository **Settings -> Secrets and variables -> Actions** -> New repository secret named `LLM_API_KEY`; optionally create `LLM_BASE_URL` / `LLM_MODEL` under Variables. No further workflow changes are needed after adding it; pending articles are automatically backfilled in the next hourly run.

## Treasure posts · linux.do

Every day, treasure posts are filtered from the two linux.do RSS feeds `latest.rss` and `top.rss`: a post is selected only if it hits one of five categories — AI tools and models, open-source projects, development efficiency, free resources and perks, pitfalls and safety — each labeled with its selection reason, with per-source quotas, a total cap of 10, quality over quantity, water-posting and chatter removed, and overlap between the two sources de-duplicated by link. The section sits on the home page, and entries merge into this site's single `feed.xml` subscription (labeled with source linux.do and the selection reason); no separate feed is opened. Cloud datacenter IPs may be blocked by Cloudflare (403): when a source is unreachable, the page section and the RSS explicitly show "source unreachable (HTTP 403), skipped" — never silently disappearing, never fabricating posts; posts appear automatically once the source is reachable again. Configuration: `linuxdo` in `config.json` (enabled/topCount/perSourceQuota).

## Source-catalog picks

Every day, picks are aggregated from the top 200 article sources of the source catalog (the liushu-plugin registry `plugins/rss/data/feeds.json`, fetched at generation time, not copied): video/podcast sources do not enter the main feed; per-source limits (2 entries for AI/engineering categories, 1 for the rest), link-normalized de-duplication, a total cap of 30 entries, only entries from the last 4 days, each merged into this site's single `feed.xml` subscription, labeled with source name, category, and matched keywords, carrying only title, summary, and backlink — never full text. Keyword filtering of two kinds is driven by `catalog.boostKeywords` / `catalog.blockKeywords` in `config.json`; changing the word lists needs no code changes: boost hits raise ranking priority, block hits remove the entry outright, and the word lists improve gradually. Failed sources are named in the generation log and the home-page section status — never silent, never fabricated, never retried. Configuration: `catalog` in `config.json` (pack/kind/totalLimit/perSourceQuota/weightedCategories/maxAgeDays/boostKeywords/blockKeywords).

## Architecture

```
config.json            topics / weights / exclusion list (tunable)
scripts/generate.mjs   Trending daily board + snapshot differences -> Repository Of The Day top three;
                       multi-route Search API -> lifetime score -> Historical Hits board; integrated blog call
scripts/blog.mjs       Multi-vendor Blog fetching / translation / bilingual page generation (runnable standalone)
scripts/papers.mjs     Papers recommendations: arXiv main pool + Semantic Scholar citation signals
data/blog/<vendor>/<slug>.json  Per-vendor original + translation cache (committed back by Actions)
docs/workflow-daily-v3.yml  New workflow full text (paste in manually to replace)
data/history.json      Daily entries: todayTop top three, historicalBoard,
                       snapshots (committed back daily by Actions)
dist/                  Generated output: index.html / archive.html / feed.xml / skills/index.html /
                       skills.xml / papers/index.html / papers.xml / blog.xml /
                       blog/index.html (default Claude) / blog/<vendor>/index.html /
                       blog/<vendor>/<slug>.html / blog/<vendor>/feed.xml /
                       blog/more/index.html / data.json / 404.html
.github/workflows/daily.yml   Current: daily cron 01:37 UTC + manual trigger + push to main;
                               after pasting in v3, adds hourly 17 1-23 (see above)
```

Flow: Actions runs the generator -> commits back `history.json` (v3 also `data/blog`, with `[skip ci]` preventing trigger loops) -> `upload-pages-artifact` + `deploy-pages` publish `dist/`. Snapshots are merged into `history.json`.

## P2: personal research workflow

- **My Collection**: mark project/paper entries as "collected", "read later", or "read"; records live only in the current browser's localStorage — never uploaded, never synced across devices; clearing site data clears these states.
- **Project comparison**: select up to 4 repositories and compare current stars/forks, net increments over the sampled interval, and cumulative stars curves.
- **Project trends**: view per-repository daily stars/forks snapshots, interval net gain, and average daily increment. Trend data comes from `history.json` and currently covers 14 UTC dates; each project has a different number of sample points, and missing dates are not interpolated.

## Running locally

```bash
node scripts/generate.mjs        # Runs without a token too (unauthenticated limits: 60/hour, Search 10/minute)
GITHUB_TOKEN=ghp_xxx node scripts/generate.mjs   # Recommended; looser limits
npm run serve                    # Preview dist/ at http://localhost:8080
```

Re-running on the same day reuses that day's already-selected top three and never changes hands intraday; an old-format (v1) entry for the day is automatically upgraded to the v2 structure, with the original winner+candidates converted into the Historical Hits board.

## Deploying to GitHub Pages

1. Push this directory to the `main` branch of a GitHub repository.
2. In repository **Settings -> Pages -> Build and deployment -> Source**, select **GitHub Actions**.
3. In **Settings -> Actions -> General -> Workflow permissions**, select **Read and write permissions** (needed to commit history back).
4. Run it once manually: **Actions -> Repository Of The Day -> Run workflow**; afterwards it updates automatically every day at 01:00 UTC (09:00 Beijing time).

Site address: `https://<username>.github.io/<repository>/`

## RSS

Subscription address: `https://<username>.github.io/<repository>/feed.xml` (RSS 2.0). One entry per day: the title contains today's No. 1 and its daily increment, the body lists the top three with their daily increments, and the Historical Hits board leader appears only as a one-line note. Old v1 entries keep their original format for compatibility.

## Customization

Edit `config.json`:

- `topics`: GitHub topics of interest (Historical Hits candidates)
- `weights`: weights of the seven lifetime-score dimensions (their sum is the full score)
- `queries`: creation-days / minimum stars / active-days
- `historyExcludeDays`: days after making today's top three before a repository may repeat (default 60)
- `exclude.repos` / `exclude.owners`: exclusion list (applies to both boards)
- `candidateCount`: length of the Historical Hits board beyond the leader (default 10)
- `skills.enabled` / `skills.topCount` / `skills.activeDays` / `skills.minStars`: Skills board switch and basis (default on / top ten / active within 90 days / stars >= 10)
- `blog.vendors.<id>.enabled` / `blog.perVendor`: vendor switches and articles per vendor (default 5; Claude additionally has `blog.sources` / `blog.perSource` controlling articles per source across engineering/research/news)
- `blog.glossary`: translation glossary; `blog.model`: default translation model; `blog.translateBatch`: paragraphs per batch

After editing, pushing to `main` regenerates and redeploys automatically.

## Known limitations

- Trending is an HTML page, not an official API; a GitHub redesign may break parsing. Entry-count validation plus snapshot-difference fallback are in place, but snapshot differences need at least one day of accumulation and cover only repositories inside the candidate pool.
- The Trending daily board has limited entries (12 measured); today's top three can only be chosen from it. It reflects site-wide heat and is not filtered by personal topics.
- The "daily increment" from snapshot differences is normalized by the interval in days between two runs, so run-time drift introduces small errors; its basis (calendar day) does not exactly match Trending's numbers, and cross-checking only looks at whether magnitudes agree.
- Unauthenticated runs easily hit rate limits; Actions injects `GITHUB_TOKEN` automatically.
- Pages are single files with inline CSS and no external CDN; owner avatars come from the GitHub avatar CDN.
- Claude/DeepSeek have no official RSS, so fetching depends on page structure (Anthropic Next.js RSC payload / DeepSeek list links); ChatGPT/DeepMind/Qwen use official RSS for lists, with body text still extracted from article pages. A redesign by any vendor may degrade or skip that vendor; validation and cache reuse are in place, and a single vendor's failure does not drag down the other vendors or the main site.
- Qwen article pages are JS-rendered and body text cannot yet be fetched, so only official Chinese/English summary comparison is offered; DeepSeek updates infrequently (mainly model releases), so its list may stay unchanged for long periods.
- Blog translations are machine translations (except seed articles, which are labeled); the glossary can only constrain common terms, and subtle tone in long articles may be lost; the original prevails.
