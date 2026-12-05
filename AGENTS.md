# Agent Instructions

## Purpose
This repository shows how each major AI lab's flagship model has ranked on the Arena leaderboard over time. It tracks a single continuum (curve) per lab, and the frontend lets the viewer pick **how** that curve chooses the lab's active model at each date (see *Two selection modes* below).

**It is not a nerf detector** (Erwin, 2026-12-04). Arena ratings are fitted on every vote since a model's launch (Opus 4.6: about 2,800 votes when first listed, 89,000 nine months later), so later changes barely move them; Arena also calls pinned API versions, not the consumer apps. Never word the page, README or posts as if dips prove degradation; point to fixed-test trackers (Livenerf, marginlab) for that.

**Data:** Arena's style-controlled ratings (`text_style_control`, the arena.ai default) from 2024-08-28; raw `text` ratings only before that, flagged `raw: true` and shaded on the chart. Each data point carries `since` (first date on the leaderboard), `votes`, and `lo`/`hi` (Arena's confidence interval); the page marks models under 10,000 votes as provisional.

## The Challenge: Identifying Flagship Models
With many models appearing on the leaderboard (e.g., test versions, small-parameter versions, quantized variants), we must reliably identify the **flagship** models for each major lab (OpenAI, Anthropic, Google, Meta, DeepSeek, Qwen, Mistral, xAI, Moonshot, Zhipu/Z.ai). **Flagship means the lab's top model tier**, never a mid or cheap tier, even when one rates higher (Sonnet, Gemini Flash, GPT Terra, DeepSeek Flash, Mistral Medium once Large exists). Erwin, 2026-12-04: the whole timeline must always represent flagship models.

The pipeline is a Node.js script (`update_data.js`) driven by hardcoded heuristics in the `LAB_CONFIGS` dictionary. Each lab entry has:
- **`orgMatch`** — substrings matched against the dataset's `organization` field to assign a row to the lab (e.g. `['zhipu', 'zai']`). A couple of labs whose org field is sometimes blank also have a name-based fallback in the assignment loop (`kimi` for Moonshot, `glm` for Zhipu/Z.ai).
- **`isFlagship(name)`** — keeps the flagship-class models of every generation and drops mid/cheap tiers (e.g. Anthropic keeps only Opus and Fable; OpenAI drops `mini`/`nano`/`terra`/`luna`/`instant`/`-chat`).
- **`tier(name)`** *(optional)* — returns `{ rank, gen }`. On each date a model is hidden while the lab has a higher-rank model of the **same generation** on the leaderboard, so a new top tier takes over its own generation (Fable over Opus 5.x, GPT-6 Astra over GPT-6 Sol, Muse Wonder over Muse Spark, Mistral Large over Medium) while older-generation flagships stay eligible. `gen: null` is never compared. Labs with a single flagship line omit it.
- Both modes use the same flagship set; there is no per-mode narrowing.

Two shared helpers shape the curve:
- **`baseModelName(name)`** gives the display name with the inference-mode tag removed (`-thinking`, `-reasoning`, `-high`/`-xhigh`/`-max`..., or `(High)`, `(Max)`, `(Thinking 16K, ...)`).
- **`canonKey(name)`** is the identity of a model across its effort variants **and** across the dataset's 2026-10-15/20 switch from ids (`claude-opus-4-6-high`) to display names (`Claude Opus 4.6 (High)`). Variants are grouped by it, and the "latest release" picker dates models by it. Names it can't link across that switch are matched by word set and rating (`RENAME_FROM`/`RENAME_TO`). `max` is kept for Qwen and `medium` for Mistral, where they are product names.
- **Current naming (checked 2026-12-04):** Gemini 4 uses element names (Carbon, Argon, Neon flagship-class; Hydrogen is the cheap tier, excluded). GPT-5.6 and GPT-6.x use tiers Astra > Sol > Terra > Luna (Terra and Luna excluded; Astra takes over GPT-6). Anthropic: Fable > Opus > Sonnet > Haiku. Meta: Muse Wonder > Muse Spark (Glimmer, Ember small); before Muse, the largest Llama of each release. DeepSeek V4: Pro is the flagship, Flash the cheaper tier.
- **`buildLabSeries(rows, pick, tier)`** groups records by date, keeps the best-rated variant per model, hides models outranked by a higher tier of their generation, then calls `pick` to choose the active model for that date.

## Two selection modes
`update_data.js` emits **two** datasets, built with two different `pick` functions:
- **`CHART_DATA_HIGHEST`** uses `pickHighestElo` — the highest-rated flagship present on each date (an older flagship that still outranks its successor stays on the curve).
- **`CHART_DATA_LATEST`** (default on the page) uses `pickLatestRelease` — the most recently introduced flagship present on each date, even when it rates below its predecessor.

`var CHART_DATA = CHART_DATA_HIGHEST` is the alias in `data.js`; `index.html` starts on "Latest release" (saved choice key `flagship-mode-v2`) and the toggle reassigns it. Both datasets share the same lab keys/order.

## When Things Go Wrong
If a lab releases a new naming convention (e.g., Anthropic ships "Claude 5 Pinnacle" instead of "Opus"), or a new lab/model line should be tracked, the heuristics in `update_data.js` might miss it.

### How to Fix It
1. Open `update_data.js` and locate `LAB_CONFIGS`.
2. **New flagship name, existing lab:** add the token (e.g. `n.includes('pinnacle')`) to that lab's `isFlagship`, still excluding smaller/distilled tiers (e.g. `!n.includes('haiku')`).
3. **New top tier:** if the new model sits above an existing flagship line (as Fable did over Opus), give it a higher `rank` in the lab's `tier`, with the same `gen` as the models it replaces.
4. **Brand-new lab:** add a `LAB_CONFIGS` entry (`orgMatch`, `isFlagship`, optional `tier`), then wire the new lab key into `index.html` — it needs an entry in `labColors` (or its line renders with no color) and, if the legend should show a parent-lab name, in `LAB_DISPLAY` (e.g. `Qwen → Alibaba`, `GLM → Z.ai`).
5. Regenerate and sanity-check: the daily workflow does this automatically. Locally, `ARENA_SC=<style-control parquet> ARENA_RAW=<raw parquet> node update_data.js` avoids re-downloading; list each lab's model transitions in both modes and check every step is a flagship.

## Using Basic Agents in GitHub Workflows
Yes, **GitHub Actions can utilize basic agents (LLMs)**! You do not need a massive model (like GPT-4 or Claude 3.5 Sonnet) for data mapping tasks. A basic or cheaper LLM (like GPT-4o-mini or Claude Haiku) is perfectly capable of maintaining this mapping.

### How to implement an Agentic Workflow
1. **Fetch Daily Data**: The workflow downloads the daily models list.
2. **LLM Evaluation Step**: A simple Python/Node script sends the list of new models to an LLM API (OpenAI, Anthropic, etc.).
3. **Prompting the Agent**:
   *Prompt:* "Given these new model names from Arena AI, identify if any of them are the new ultimate flagship model for OpenAI, Anthropic, Google, Meta, DeepSeek, Mistral, Qwen, xAI, Moonshot, or Zhipu/Z.ai. Return a JSON mapping updating our keyword rules if necessary."
4. **Automated PR**: If the agent determines a new heuristic is needed (e.g., it sees `claude-5-pinnacle`), the workflow can automatically generate a PR modifying `update_data.js`.

Currently, the heuristic is static and extremely robust. But if you wish to fully automate adaptation to new naming schemes, you simply need to inject a basic API call step into the existing `.github/workflows/update.yml`.
