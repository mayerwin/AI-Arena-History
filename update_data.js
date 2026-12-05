const fs = require('fs');
const duckdb = require('duckdb');

const db = new duckdb.Database(':memory:');

const LAB_CONFIGS = {
    'OpenAI': {
        orgMatch: ['openai'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            const m = n.match(/gpt-(\d+)/);   // gpt-4, gpt-5, gpt-6... (not gpt-3.5, not gpt-oss)
            return ((m && +m[1] >= 4) || n.includes('o1') || n.includes('o3') || n.includes('o4'))
                && !n.includes('mini') && !n.includes('nano') && !n.includes('lite')
                && !n.includes('luna');      // GPT-5.6/6.x entry tier (Astra > Sol > Terra > Luna)
        },
        // "Latest release" mode only: drop the fast ('instant'), chat-tuned and mid-tier ('terra')
        // variants so the newest-by-date pick stays on the core flagship (e.g. gpt-5.5, not gpt-5.5-instant).
        // From GPT-6 on, Astra is the top tier above Sol, so only Astra counts there.
        flagshipLine: (name) => {
            const n = name.toLowerCase();
            const m = n.match(/gpt-(\d+)/);
            if (m && +m[1] >= 6 && !n.includes('astra')) return false;
            return !n.includes('instant') && !n.includes('chat') && !n.includes('terra');
        }
    },
    'Google': {
        orgMatch: ['google'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            // Gemini 4+ drops Pro/Flash for element names: Carbon, Argon, Neon are flagship-class,
            // Hydrogen is the cheap/fast default (the old Flash role).
            const gen4 = /gemini[\s-](?:[4-9]|\d\d)\b/.test(n) && !n.includes('hydrogen');
            return (gen4 || n.includes('pro') || n.includes('ultra') || n.includes('advanced'))
                && !n.includes('flash') && !n.includes('lite') && !n.includes('nano') && !n.includes('8b');
        }
    },
    'Anthropic': {
        orgMatch: ['anthropic'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return !n.includes('haiku') && !n.includes('instant');
        },
        // "Latest release" mode only: restrict to the Opus flagship line so "newest" can't jump to a
        // newer-but-lower-tier sibling (e.g. claude-sonnet-* or claude-fable-*) that outranks it by date.
        flagshipLine: (name) => name.toLowerCase().includes('opus')
    },
    'xAI': {
        orgMatch: ['xai'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return n.includes('grok') && !n.includes('mini') && !n.includes('fast');
        }
    },
    'Qwen': {
        orgMatch: ['qwen', 'alibaba'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return n.includes('max') || n.includes('72b') || n.includes('110b') || n.includes('plus') || n.includes('480b');
        }
    },
    'Mistral': {
        orgMatch: ['mistral'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return n.includes('large') || n.includes('medium') || n.includes('magistral');
        }
    },
    'Moonshot (Kimi)': {
        orgMatch: ['moonshot'], // Sometimes moonshot org is missing, might need name match
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return n.includes('kimi') && !n.includes('instant') && !n.includes('mini');
        }
    },
    // GLM = Zhipu AI's model family (internationally branded Z.ai; org appears as
    // 'Zhipu', 'Zhipu AI', or 'zai' in the data, and as 'Tsinghua' for the legacy ChatGLM line).
    'GLM': {
        orgMatch: ['zhipu', 'zai'],
        isFlagship: (name) => {
            const n = name.toLowerCase();
            return n.includes('glm')
                && !n.includes('chatglm')  // legacy 6B-class ChatGLM
                && !n.includes('air')      // lightweight/distilled tier
                && !n.includes('flash')    // fast/small tier
                && !/\dv\b/.test(n)        // vision variants (e.g. glm-4.6v, glm-5v-turbo)
                && !/-\d+b\b/.test(n);      // explicit small param counts (e.g. -9b)
        }
    }
};

db.exec("INSTALL httpfs; LOAD httpfs;", (err) => {
    if (err) throw err;
    
    console.log("Fetching dataset...");
    const query = `
        SELECT leaderboard_publish_date as date, model_name, organization, rating
        FROM '${process.env.ARENA_PARQUET || 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset/resolve/main/text/full-00000-of-00001.parquet?download=true'}'
        WHERE category = 'overall'
          AND leaderboard_publish_date IS NOT NULL
          AND model_name IS NOT NULL
          AND rating IS NOT NULL
          AND NOT isnan(rating)
        ORDER BY leaderboard_publish_date ASC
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
        // An effort / inference-mode word, unless it is part of the product name for that lab
        // ("Qwen3.8-Max", "Mistral Medium").
        const EFFORT_WORD = /^(?:thinking|reasoning|no-thinking|x?high|medium|low|minimal|max|latest|\d+k)$/i;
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
        function buildLabSeries(rows, pick) {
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
                        byBase[key] = { key: key, name: baseModelName(r.model_name), rating: r.rating };
                    }
                });
                const best = pick(Object.values(byBase), firstSeen);
                if (best) {
                    // Skip rows identical to the prior one — no information added, just bloat.
                    const last = series[series.length - 1];
                    if (!last || last.model_name !== best.name || last.rating !== best.rating) {
                        series.push({ date: date, model_name: best.name, rating: best.rating });
                    }
                }
            }
            return series;
        }

        // "Highest Elo" (default): the top-rated flagship present on each date. Picking by latest
        // release is wrong here — a lab can ship a mid-tier model (e.g. Sonnet) while its higher-tier
        // flagship (Opus) is still the top performer, and the curve should stay on Opus.
        const pickHighestElo = (groups) => {
            let best = null;
            for (const g of groups) if (!best || g.rating > best.rating) best = g;
            return best;
        };

        // "Latest release": the most recently introduced flagship present on each date (ties broken
        // by rating). This deliberately surfaces Elo regressions when a newer flagship ranks below
        // its predecessor (e.g. claude-opus-4-8 below 4-6). Restricted per-lab via `flagshipLine`
        // so "newest" can't jump to a cheaper/side model.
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
            const highest = buildLabSeries(rows, pickHighestElo);
            if (highest.length > 0) finalChartData[lab] = highest;

            const lineFilter = LAB_CONFIGS[lab].flagshipLine;
            const lineRows = lineFilter ? rows.filter(r => lineFilter(r.model_name)) : rows;
            const latest = buildLabSeries(lineRows, pickLatestRelease);
            if (latest.length > 0) latestChartData[lab] = latest;
        }

        // Emit both series sets. `CHART_DATA` aliases the active one (highest-Elo by default); the
        // frontend reassigns it to CHART_DATA_LATEST when the user flips the on-chart mode toggle.
        fs.writeFileSync('data.js',
            'const CHART_DATA_HIGHEST = ' + JSON.stringify(finalChartData, null, 2) + ';\n' +
            'const CHART_DATA_LATEST = ' + JSON.stringify(latestChartData, null, 2) + ';\n' +
            'var CHART_DATA = CHART_DATA_HIGHEST;\n');
        console.log("data.js generated successfully.");
    });
});
