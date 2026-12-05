const fs = require('fs');
const duckdb = require('duckdb');

const db = new duckdb.Database(':memory:');

// "Flagship" means the top model tier a lab sells, never a mid or cheap tier, even when one of
// those happens to rate higher (Sonnet, Gemini Flash, GPT Terra, DeepSeek Flash...).
//
// Each lab has:
//   orgMatch       substrings of the dataset's `organization` field.
//   isFlagship(n)  keeps the flagship-class models (current and past generations).
//   tier(n)        optional { rank, gen }: on a given date, a model is hidden while the lab has a
//                  higher-rank model of the same generation `gen` on the leaderboard. This is how a
//                  new top tier takes over its own generation (Fable over Opus 5.x, GPT-6 Astra over
//                  GPT-6 Sol, Muse Wonder over Muse Spark) while older-generation flagships remain.
//                  gen null = never compared.
// Both chart modes use the same flagship set: "Highest Elo" takes the best-rated one on each date,
// "Latest release" the newest one.
//
// Names are matched on a slug ("Claude Opus 4.6 (High)" -> "claude-opus-4.6-(high)"), so ids from
// before 2026-10-15 and display names from after behave the same.
const slug = (name) => name.toLowerCase().replace(/[\s_]+/g, '-');
const major = (re) => (name) => { const m = slug(name).match(re); return m ? m[1] : null; };

const LAB_CONFIGS = {
    'OpenAI': {
        orgMatch: ['openai'],
        isFlagship: (name) => {
            const n = slug(name);
            const gpt = n.match(/gpt-(\d+)/);                 // gpt-4 and later (not gpt-3.5)
            const reasoning = /(?:^|-)o[134](?:-|$)/.test(n); // o1, o3, o4 (o1-preview included)
            return ((gpt && +gpt[1] >= 4) || reasoning)
                && !/mini|nano|lite|oss|luna|terra|instant/.test(n)
                && !/-chat\b/.test(n);                        // ChatGPT-tuned non-reasoning variant (gpt-5-chat, gpt-5.2-chat-latest)
        },
        // GPT-5.6 and GPT-6.x tiers: Astra > Sol > Terra > Luna (Terra and Luna are never flagship).
        tier: (name) => ({ rank: /astra/i.test(name) ? 2 : 1, gen: major(/gpt-(\d+)/)(name) })
    },
    'Google': {
        orgMatch: ['google'],
        isFlagship: (name) => {
            const n = slug(name);
            if (n.includes('gemma')) return false;            // open small models
            if (n.startsWith('palm')) return true;            // flagship before Gemini
            // Gemini 4+ uses element names: Carbon, Argon, Neon are flagship-class, Hydrogen is the
            // cheap tier (the old Flash role).
            const gen4 = /gemini-(?:[4-9]|\d\d)\b/.test(n) && !n.includes('hydrogen');
            return (gen4 || /pro|ultra|advanced/.test(n))
                && !/flash|lite|nano|8b/.test(n);
        }
    },
    'Anthropic': {
        orgMatch: ['anthropic'],
        // Fable > Opus. Sonnet and Haiku are mid and small tiers.
        isFlagship: (name) => /opus|fable/i.test(name),
        tier: (name) => ({ rank: /fable/i.test(name) ? 2 : 1, gen: major(/(\d+)/)(name) })
    },
    'xAI': {
        orgMatch: ['xai'],
        isFlagship: (name) => {
            const n = slug(name);
            return n.includes('grok') && !/mini|fast/.test(n);
        }
    },
    'Qwen': {
        orgMatch: ['qwen', 'alibaba'],
        // The Max line, plus the largest open model of each generation (the flagship before a Max
        // of that generation existed). Plus, Flash, coder, VL and smaller sizes are not flagship.
        isFlagship: (name) => {
            const n = slug(name);
            if (/coder|-vl-|next|flash|plus|qwq/.test(n)) return false;
            return n.includes('max') || /-(?:72b|110b|235b|397b)/.test(n);
        },
        tier: (name) => ({ rank: /max/i.test(name) ? 2 : 1, gen: major(/qwen(\d+)/)(name) })
    },
    'Mistral': {
        orgMatch: ['mistral'],
        // Large is the flagship; before Large existed (to 2024-02) Medium, before that Mixtral and
        // the first 7B were Mistral's best. Small, Ministral, Magistral (reasoning on Medium) are not.
        isFlagship: (name) => {
            const n = slug(name);
            return /large|medium|mixtral|^mistral-7b/.test(n) && !/magistral|small|ministral/.test(n);
        },
        tier: (name) => {
            const n = slug(name);
            return { rank: n.includes('large') ? 3 : n.includes('medium') ? 2 : n.includes('mixtral') ? 1 : 0, gen: 'mistral' };
        }
    },
    'Moonshot (Kimi)': {
        orgMatch: ['moonshot'], // Sometimes moonshot org is missing, might need name match
        isFlagship: (name) => {
            const n = slug(name);
            return n.includes('kimi') && !/instant|mini/.test(n);
        }
    },
    // GLM = Zhipu AI's model family (internationally branded Z.ai; org appears as
    // 'Zhipu', 'Zhipu AI', or 'zai' in the data, and as 'Tsinghua' for the legacy ChatGLM line).
    'GLM': {
        orgMatch: ['zhipu', 'zai'],
        isFlagship: (name) => {
            const n = slug(name);
            return n.includes('glm')
                && !n.includes('chatglm')  // legacy 6B-class ChatGLM
                && !n.includes('air')      // lightweight/distilled tier
                && !n.includes('flash')    // fast/small tier
                && !/\dv\b/.test(n)        // vision variants (e.g. glm-4.6v, glm-5v-turbo)
                && !/-\d+b\b/.test(n);     // explicit small param counts (e.g. -9b)
        }
    },
    'Meta': {
        orgMatch: ['meta'],
        // Muse (2026-04 on): Wonder > Spark; Glimmer and Ember are small. Llama: the largest model
        // of each release on the leaderboard (the first LLaMA's 65B never was, so its 13B is left out).
        isFlagship: (name) => {
            const n = slug(name);
            if (n.startsWith('muse')) return /wonder|spark/.test(n);
            return /^llama-2-70b|^llama-3-70b|^llama-3\.1-405b|^llama-3\.3-70b|^llama-4-maverick/.test(n);
        },
        tier: (name) => {
            const n = slug(name);
            return { rank: n.includes('wonder') ? 2 : 1, gen: n.startsWith('muse') ? 'muse' : null };
        }
    },
    'DeepSeek': {
        orgMatch: ['deepseek'],
        // V-series and R1; V4 has Pro (flagship) and Flash (cheaper tier).
        isFlagship: (name) => {
            const n = slug(name);
            return /deepseek-(?:llm-67b|v\d|r\d)/.test(n) && !/coder|flash|lite/.test(n);
        }
    }
};

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
// One data point per line: readable diffs without the size of fully indented JSON.
const serialize = (data) => '{\n' + Object.entries(data).map(([lab, rows]) =>
    '  ' + JSON.stringify(lab) + ': [\n' + rows.map(r => '    ' + JSON.stringify(r)).join(',\n') + '\n  ]'
).join(',\n') + '\n}';

db.exec("INSTALL httpfs; LOAD httpfs;", (err) => {
    if (err) throw err;
    
    console.log("Fetching dataset...");
    // Style-controlled ratings (Arena's default view on arena.ai, corrected for answer length and
    // formatting) from their first publication (2024-08-28); raw ratings only before that,
    // flagged `raw` so the page can mark that period. ARENA_SC / ARENA_RAW point at local copies.
    const HF = 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/';
    const SC = process.env.ARENA_SC || HF + 'text_style_control/full-00000-of-00001.parquet?download=true';
    const RAW = process.env.ARENA_RAW || HF + 'text/full-00000-of-00001.parquet?download=true';
    const COLS = `leaderboard_publish_date as date, model_name, organization, rating,
                  rating_lower as lo, rating_upper as hi, vote_count as votes`;
    const VALID = `category = 'overall'
          AND leaderboard_publish_date IS NOT NULL
          AND model_name IS NOT NULL
          AND rating IS NOT NULL
          AND NOT isnan(rating)`;
    const query = `
        WITH sc AS (SELECT ${COLS}, false AS raw FROM '${SC}' WHERE ${VALID}),
             raw AS (SELECT ${COLS}, true AS raw FROM '${RAW}' WHERE ${VALID})
        SELECT * FROM sc
        UNION ALL
        SELECT * FROM raw WHERE date < (SELECT min(date) FROM sc)
        ORDER BY date ASC
    `;
    
    db.all(query, (err, res) => {
        if (err) throw err;
        
        console.log(`Fetched ${res.length} rows.`);
        
        // 1. Group all records by lab
        const labRecords = {};
        Object.keys(LAB_CONFIGS).forEach(lab => labRecords[lab] = []);
        
        res.forEach(row => {
            let assignedLab = null;
            const org = (row.organization || '').toLowerCase();
            const name = (row.model_name || '').toLowerCase();
            
            for (const [lab, config] of Object.entries(LAB_CONFIGS)) {
                if (config.orgMatch.some(o => org.includes(o)) ||
                   (lab === 'Moonshot (Kimi)' && name.includes('kimi')) ||
                   (lab === 'GLM' && name.includes('glm'))) {
                    assignedLab = lab;
                    break;
                }
            }
            
            if (assignedLab && LAB_CONFIGS[assignedLab].isFlagship(row.model_name)) {
                labRecords[assignedLab].push(row);
            }
        });
        
        // Collapse "inference mode" variants of the same underlying model (e.g. -thinking,
        // -reasoning, -high) so the chart doesn't flip between them when their Elos are within
        // noise of each other. The base name is what we display.
        //
        // -thinking and -reasoning are universal inference-mode suffixes.
        // -high / -medium / -low are OpenAI reasoning-effort tags; we only strip them when the
        // name follows OpenAI's identifier shape (gpt-*, o<digit>-*) to avoid mangling unrelated
        // product names like `mistral-medium`.
        //
        // Since 2026-10-15 the dataset uses display names ("Claude Opus 4.6 (High)") instead of
        // ids ("claude-opus-4-6-high"); the effort / thinking tag now sits in parentheses.
        // An effort / inference-mode / serving-precision word, unless it is part of the product
        // name for that lab ("Qwen3.8-Max", "Mistral Medium").
        const EFFORT_WORD = /^(?:thinking|reasoning|no-thinking|x?high|medium|low|minimal|max|latest|\d+k|fp8|bf16|nvfp4)$/i;
        function isEffort(word, name) {
            const w = word.toLowerCase();
            if (w === 'max' && /qwen/i.test(name)) return false;
            if (w === 'medium' && /mistral/i.test(name)) return false;
            return EFFORT_WORD.test(w) || /^(?:thinking|reasoning)/.test(w);   // "Thinking 16K", "thinking-minimal"
        }
        // Since 2026-10-15 the dataset uses display names ("Claude Opus 4.6 (High)") instead of
        // ids ("claude-opus-4-6-high"): the effort tag moved into parentheses next to dates
        // ("(High, 32K, 20251101)", "(Reasoning, 0309)"). Keep the parts that are not effort tags.
        function dropEffortParens(name) {
            return name.replace(/\s*\(([^)]*)\)/g, (m, inner) => {
                const keep = inner.split(',').map(p => p.trim()).filter(p => p && !isEffort(p, name));
                return keep.length ? ` (${keep.join(', ')})` : '';
            }).trim();
        }
        function baseModelName(name) {
            if (!name) return name;
            let n = dropEffortParens(name), prev;
            do {
                prev = n;
                n = n.replace(/-(?:fast-)?reasoning(?:-\d+)?$/i, '').replace(/-no-thinking$/i, '');
                const m = n.match(/-([a-z0-9]+)$/i);
                if (m && isEffort(m[1], n)) n = n.slice(0, -m[0].length);
            } while (n !== prev);
            return n;
        }

        // Identity key that is the same for a model's old id and its new display name, and for
        // all its effort / thinking variants (e.g. "claude-opus-4-5-20251101-thinking-32k" and
        // "Claude Opus 4.5 (High, 32K, 20251101)" -> "claudeopus4520251101"). Used to group
        // variants and to date a model's first appearance across the renaming.
        function canonKey(name) {
            let n = dropEffortParens(name).toLowerCase().replace(/[()]/g, ' ').trim();
            n = n.replace(/[\s._,]+/g, '-').replace(/-+$/, '');
            let prev;
            do {
                prev = n;
                n = n.replace(/-no-thinking$/, '');
                const m = n.match(/-([a-z0-9]+)$/);
                if (m && isEffort(m[1], n)) n = n.slice(0, -m[0].length);
            } while (n !== prev);
            return n.replace(/-/g, '');
        }

        // On 2026-10-15/20 every model was republished under its display name. Where canonKey
        // can't link the two spellings (e.g. "kimi-k2-0905-preview" vs "Kimi K2 Preview (0905)",
        // "mistral-medium-2508" vs "Mistral Medium 3.1 (2508)"), match a name that first appears
        // in that window to an older id that stopped appearing before it did, when one's word set
        // contains the other's and their ratings agree.
        const RENAME_FROM = '2026-10-15', RENAME_TO = '2026-10-20';
        function nameTokens(name) {
            return new Set(name.toLowerCase().split(/[^a-z0-9.]+/).filter(t => t && !isEffort(t, name)));
        }
        const isSubset = (a, b) => [...a].every(t => b.has(t));

        // Build a single per-lab continuum. `pick(groups, firstSeen)` chooses the active base among
        // the flagship-eligible models present on each date; the two pickers below give the two modes.
        function buildLabSeries(rows, pick, tier) {
            const byDate = {};
            rows.forEach(r => {
                if (!byDate[r.date]) byDate[r.date] = [];
                byDate[r.date].push(r);
            });

            const sortedDates = Object.keys(byDate).sort();

            // Earliest date each model appears, by canonical key (used by the "latest release" picker).
            const firstSeen = {}, info = {};
            sortedDates.forEach(date => byDate[date].forEach(r => {
                const key = canonKey(r.model_name);
                if (!(key in firstSeen)) {                      // dates iterated ascending
                    firstSeen[key] = date;
                    info[key] = { tokens: nameTokens(r.model_name), firstRating: r.rating };
                }
                info[key].last = date;
                info[key].lastRating = r.rating;
            }));
            const claimed = new Set();
            Object.keys(firstSeen)
                .filter(k => firstSeen[k] >= RENAME_FROM && firstSeen[k] <= RENAME_TO)
                .forEach(k => {
                    let best = null, bestGap = 15;   // Elo points
                    for (const o of Object.keys(firstSeen)) {
                        if (claimed.has(o) || info[o].last >= firstSeen[k] || firstSeen[o] >= RENAME_FROM) continue;
                        if (!isSubset(info[o].tokens, info[k].tokens) && !isSubset(info[k].tokens, info[o].tokens)) continue;
                        const gap = Math.abs(info[o].lastRating - info[k].firstRating);
                        if (gap < bestGap) { best = o; bestGap = gap; }
                    }
                    if (best) { claimed.add(best); firstSeen[k] = firstSeen[best]; }
                });

            const series = [];
            for (const date of sortedDates) {
                // Group records by canonical key; keep the best variant per model.
                const byBase = {};
                byDate[date].forEach(r => {
                    const key = canonKey(r.model_name);
                    if (!byBase[key] || r.rating > byBase[key].rating) {
                        byBase[key] = { key: key, name: baseModelName(r.model_name), rating: r.rating,
                                        lo: r.lo, hi: r.hi, votes: r.votes, raw: r.raw };
                    }
                });
                let groups = Object.values(byBase);
                if (tier) {
                    // Hide a model while a higher tier of its own generation is on the board.
                    groups.forEach(g => Object.assign(g, tier(g.name)));
                    groups = groups.filter(g => !groups.some(h =>
                        h.rank > g.rank && g.gen != null && h.gen === g.gen));
                }
                const best = pick(groups, firstSeen);
                if (best) {
                    // Skip rows identical to the prior one — no information added, just bloat.
                    const last = series[series.length - 1];
                    if (!last || last.model_name !== best.name || last.rating !== round(best.rating, 2)) {
                        const row = {
                            date: date, model_name: best.name, rating: round(best.rating, 2),
                            since: firstSeen[best.key]                      // first on the leaderboard
                        };
                        if (best.votes > 0) row.votes = Math.round(best.votes);
                        if (best.lo != null && !isNaN(best.lo)) { row.lo = round(best.lo, 1); row.hi = round(best.hi, 1); }
                        if (best.raw) row.raw = true;
                        series.push(row);
                    }
                }
            }
            return series;
        }

        // "Highest Elo" (default): the top-rated flagship present on each date (e.g. an older
        // flagship that still outranks its successor).
        const pickHighestElo = (groups) => {
            let best = null;
            for (const g of groups) if (!best || g.rating > best.rating) best = g;
            return best;
        };

        // "Latest release": the most recently introduced flagship present on each date (ties broken
        // by rating). This deliberately surfaces Elo regressions when a newer flagship ranks below
        // its predecessor (e.g. claude-opus-4-8 below 4-6).
        const pickLatestRelease = (groups, firstSeen) => {
            let best = null;
            for (const g of groups) {
                if (!best) { best = g; continue; }
                const fg = firstSeen[g.key], fb = firstSeen[best.key];
                if (fg > fb || (fg === fb && g.rating > best.rating)) best = g;
            }
            return best;
        };

        // 2. For each lab, build both continua. Drop empty labs (no flagship-eligible data) so the
        //    frontend never has to defend against zero-length rows[].
        const finalChartData = {};   // highest-Elo (default)
        const latestChartData = {};  // latest-release
        for (const [lab, rows] of Object.entries(labRecords)) {
            const tier = LAB_CONFIGS[lab].tier;
            const highest = buildLabSeries(rows, pickHighestElo, tier);
            if (highest.length > 0) finalChartData[lab] = highest;

            const latest = buildLabSeries(rows, pickLatestRelease, tier);
            if (latest.length > 0) latestChartData[lab] = latest;
        }

        // Emit both series sets. `CHART_DATA` aliases the active one (highest-Elo by default); the
        // frontend reassigns it to CHART_DATA_LATEST when the user flips the on-chart mode toggle.
        fs.writeFileSync('data.js',
            'const CHART_DATA_HIGHEST = ' + serialize(finalChartData) + ';\n' +
            'const CHART_DATA_LATEST = ' + serialize(latestChartData) + ';\n' +
            'var CHART_DATA = CHART_DATA_HIGHEST;\n');
        console.log("data.js generated successfully.");
    });
});
