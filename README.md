# Arena AI Model Elo History

**Live Tracker:** [https://mayerwin.github.io/AI-Arena-History/](https://mayerwin.github.io/AI-Arena-History/)

## 🔍 Purpose
I built this to see how each major AI lab's flagship model has ranked over time on [Arena](https://arena.ai/leaderboard/text): who leads, how big each release's jump was, and how the labs compare. Labs covered: OpenAI, Anthropic, Google, xAI, Meta, DeepSeek, Mistral, Qwen, Moonshot and Zhipu/Z.ai.

It is **not** a nerf detector. I first hoped it could show models getting quietly worse after launch, but Arena ratings can't support that claim (see below).

## 📊 Where does the data come from?
The data is fetched daily from the official [Arena leaderboard dataset](https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset) on Hugging Face, built from blind head-to-head votes by Arena users.

Ratings are Arena's **style-controlled** scores, the default view on arena.ai, which correct for answer length and formatting. They exist from 2024-08-28; the chart uses the raw scores before that date and shades that period.

## ⚠️ What this can't tell you
- **Whether a model got "nerfed".** Each rating is fitted on every vote a model has received since launch. Claude Opus 4.6 had about 2,800 votes when first listed and 89,000 nine months later, so a change in the model months after launch barely moves its rating. A flat line does not prove a model is unchanged, and a dip is not proof that it got worse.
- **What the apps serve.** Arena calls the providers' APIs, often pinned to a dated model version. Consumer apps add system prompts and can change thinking effort, routing or quantization without notice. None of that reaches this chart.
- **Absolute quality.** Ratings are relative: an unchanged model drifts down as stronger ones join, and the mix of voters and prompts changes over time. They measure which chat answer people prefer, not coding, agent or long-task ability.

Detecting degradation needs the same fixed tests re-run on a schedule against the live model, for example [Livenerf](https://github.com/ninjahawk/livenerf) (a frozen question panel run daily against Claude) or [marginlab.ai's Claude Code tracker](https://marginlab.ai/trackers/claude-code/). PRs welcome for other trackers worth linking.

## 🧠 How the chart works
Each lab gets **one line**. Only **flagships** are plotted: each lab's top model tier, never a mid or cheap tier, even one that rates higher (Sonnet, Gemini Flash, GPT Terra, DeepSeek Flash). When a lab adds a new top tier, it takes over that generation (e.g. Claude Fable over Opus 5.x, GPT-6 Astra over GPT-6 Sol), while older-generation flagships stay eligible.

A toggle at the top right of the chart (below the labels on mobile) picks which flagship the line follows:

- **Latest release** *(default)*: the lab's newest flagship, even when it rates below the one before it.
- **Highest Elo**: the lab's best-rated flagship, which can be an older model.

Also:

- The shaded band around each line is Arena's confidence interval.
- Labels show when each model first appeared on Arena. Models with fewer than 10,000 votes are marked *provisional*: their rating still moves.
- Effort and thinking variants (`-thinking`, `(High)`, `(Max)`...) count as one model, using the best-rated variant.

## 🤖 Automated Updates
A GitHub Actions workflow (`update.yml`) runs daily to download the latest leaderboard snapshot via DuckDB, applies our flagship-detection heuristics, and autonomously commits any data changes. 

If AI labs fundamentally change their naming conventions in the future, check out the [Agent Instructions](AGENTS.md) to see how to update the heuristic mappings or automate it further with LLMs!
