/**
 * Anima 中文提示词转换引擎（移植自 laziji1201/anima-prompt-tool，MIT）
 *
 * 严格保留三条铁律：
 *   1. 只翻译，不脑补
 *   2. 不编造（未命中如实报出）
 *   3. 离线运行（核心 331 词 + 本地 SQLite 33 万扩展词库 + 可选 Anima CSV 校验 + 自定义词典）
 */
import { CLASSIFY_PATTERNS, GROUP_ORDER, STOPWORDS, TAG_MAP } from './core-dict.js';

export { GROUP_ORDER };

const SPLIT_RE = /[,，、;；。：:.!！?？\n\r\t|/＋+()（）\[\]【】"'“”‘’]+/;
const EN_TAG_RE = /^[a-z0-9][a-z0-9 _\-]*$/;
const SOFT_SEP = /[,，、;；\s]+/;
const MAX_EXT_LEN = 8;

const CAT_ARTIST = 1;
const CAT_COPYRIGHT = 3;
const CAT_CHARACTER = 4;
const CAT_META = 5;

const STOPWORD_SET = new Set(STOPWORDS);
const MAX_STOP_LEN = Math.max(1, ...STOPWORDS.map((s) => s.length));

/** 把 Danbooru 扩展词条归类到三分组。 */
export function classifyTag(tag, category) {
    if (category === CAT_ARTIST || category === CAT_CHARACTER || category === CAT_COPYRIGHT || category === CAT_META) {
        return '其他';
    }
    const name = String(tag || '').toLowerCase().replace(/-/g, '_');
    for (const [group, keys] of CLASSIFY_PATTERNS) {
        for (const key of keys) {
            if (name.includes(key)) return group;
        }
    }
    return '补充细节';
}

/** 全角转半角 + 规整空白。 */
export function normalizeText(text) {
    let out = '';
    for (const ch of String(text ?? '')) {
        const code = ch.charCodeAt(0);
        if (code === 0x3000) out += ' ';
        else if (code >= 0xFF01 && code <= 0xFF5E) out += String.fromCharCode(code - 0xFEE0);
        else out += ch;
    }
    return out;
}

/** 构造核心 + 用户自定义词典索引。 */
export function buildCoreIndex(userDict = {}) {
    const tagMap = {};
    for (const group of GROUP_ORDER) {
        tagMap[group] = (TAG_MAP[group] || []).map(([cn, tag, weight]) => [cn, tag, weight, 'core']);
    }

    if (userDict && typeof userDict === 'object' && !Array.isArray(userDict)) {
        for (const [cn, val] of Object.entries(userDict)) {
            const key = String(cn || '').trim();
            if (!key) continue;
            let group = '补充细节';
            let tag = '';
            if (typeof val === 'string') {
                tag = val.trim();
            } else if (Array.isArray(val) && val.length >= 2) {
                group = GROUP_ORDER.includes(val[0]) ? val[0] : '补充细节';
                tag = String(val[1] || '').trim();
            } else if (val && typeof val === 'object' && typeof val.tag === 'string') {
                group = GROUP_ORDER.includes(val.group) ? val.group : '补充细节';
                tag = val.tag.trim();
            }
            if (!tag) continue;
            tagMap[group].push([key, tag, 1.0, 'user']);
        }
    }

    const index = new Map();
    const tagToGroup = new Map();
    let maxKeyLen = 1;

    for (const group of GROUP_ORDER) {
        for (const [cn, tag, weight, src] of tagMap[group]) {
            const tagLower = tag.toLowerCase();
            if (!tagToGroup.has(tagLower)) tagToGroup.set(tagLower, group);
            for (const rawAlias of cn.split('|')) {
                const alias = rawAlias.trim();
                if (!alias) continue;
                if (alias.length > maxKeyLen) maxKeyLen = alias.length;
                if (!index.has(alias)) index.set(alias, []);
                index.get(alias).push({ group, tag, weight, src });
            }
        }
    }

    return { index, tagToGroup, maxKeyLen };
}

function matchCore(segment, compiled) {
    const { index, maxKeyLen } = compiled;
    const hits = [];
    const misses = [];
    const gaps = [];
    let i = 0;
    const n = segment.length;
    let missStart = -1;

    const flushMiss = (end, kind = 'miss') => {
        if (missStart >= 0) {
            const frag = segment.slice(missStart, end);
            if (frag) {
                misses.push([kind, frag]);
                if (kind === 'miss') gaps.push([missStart, end]);
            }
            missStart = -1;
        }
    };

    while (i < n) {
        let matched = false;
        const upper = Math.min(maxKeyLen, n - i);
        for (let len = upper; len > 0; len--) {
            const chunk = segment.slice(i, i + len);
            if (index.has(chunk)) {
                flushMiss(i);
                for (const entry of index.get(chunk)) {
                    hits.push({ ...entry, start: i, end: i + len });
                }
                i += len;
                matched = true;
                break;
            }
            if (len <= MAX_STOP_LEN && STOPWORD_SET.has(chunk)) {
                flushMiss(i, 'stop');
                i += len;
                matched = true;
                break;
            }
        }
        if (!matched) {
            if (missStart < 0) missStart = i;
            i += 1;
        }
    }

    flushMiss(n);
    return { hits, misses, gaps };
}

function mergeGaps(gaps) {
    if (!gaps.length) return [];
    const ordered = [...gaps].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [[ordered[0][0], ordered[0][1]]];
    for (let k = 1; k < ordered.length; k++) {
        const [s, e] = ordered[k];
        if (s <= out[out.length - 1][1]) {
            out[out.length - 1][1] = Math.max(out[out.length - 1][1], e);
        } else {
            out.push([s, e]);
        }
    }
    return out;
}

function matchExtSegment(segment, gap, extDb, { requireAnimaCsv = true } = {}) {
    const [start, end] = gap;
    const frag = segment.slice(start, end);
    const n = frag.length;
    if (n < 2 || !extDb) return [];

    // 批量收集可能子串，一次跨桥查 SQLite，极大减少通信开销
    const candidates = new Set();
    for (let i = 0; i < n; i++) {
        const upper = Math.min(MAX_EXT_LEN, n - i);
        for (let len = upper; len >= 2; len--) {
            candidates.add(frag.slice(i, i + len));
        }
    }
    const lookupMap = extDb.lookupBatch([...candidates]) || {};

    const hits = [];
    let i = 0;
    while (i < n) {
        let found = null;
        const upper = Math.min(MAX_EXT_LEN, n - i);
        for (let len = upper; len >= 2; len--) {
            const word = frag.slice(i, i + len);
            const rows = lookupMap[word];
            if (Array.isArray(rows) && rows.length > 0) {
                // 严格模式下只保留 Anima 官方表认识的最高频词
                const chosen = requireAnimaCsv
                    ? rows.find((r) => extDb.animaKnows(r.name))
                    : rows[0];
                if (chosen) {
                    found = { word, len, row: chosen };
                    break;
                }
            }
        }
        if (found) {
            hits.push({
                word: found.word,
                tag: found.row.name.replace(/_/g, ' '),
                rawTag: found.row.name,
                category: Number(found.row.category ?? 0),
                count: Number(found.row.post_count ?? 0),
                start: start + i,
                end: start + i + found.len,
            });
            i += found.len;
        } else {
            i += 1;
        }
    }
    return hits;
}

function mergeMisses(misses, compiled) {
    const { index, maxKeyLen } = compiled;
    let buf = '';
    const chunks = [];

    for (const [kind, text] of misses) {
        if (kind === 'stop') continue;
        let containsKey = false;
        for (let i = 0; i < text.length && !containsKey; i++) {
            const upper = Math.min(maxKeyLen, text.length - i);
            for (let ln = upper; ln >= 2; ln--) {
                if (index.has(text.slice(i, i + ln))) {
                    containsKey = true;
                    break;
                }
            }
        }
        if (buf && buf.length <= 2 && text.length <= 2 && !containsKey && buf.length + text.length <= 3) {
            buf += text;
        } else if (buf) {
            chunks.push(buf);
            buf = text;
        } else {
            buf = text;
        }
    }
    if (buf) chunks.push(buf);

    const out = [];
    for (const chunk of chunks) {
        for (const piece of chunk.split(SOFT_SEP)) {
            const trimmed = piece.trim();
            if (trimmed.length >= 2) out.push(trimmed);
        }
    }
    return out;
}

/**
 * 执行一次中文 → Anima Danbooru tag 转换。
 * @param {string} text
 * @param {{
 *   userDict?: object,
 *   useExt?: boolean,
 *   allowUnverifiedExt?: boolean,
 *   extDb?: { available: boolean, hasAnimaCsv: boolean, lookupBatch: (words: string[]) => Record<string, Array<{name: string, category: number, post_count: number}>>, animaKnows: (tag: string) => boolean } | null
 * }} [options]
 */
export function convertPrompt(text, options = {}) {
    const {
        userDict = {},
        useExt = true,
        allowUnverifiedExt = false,
        extDb = null,
    } = options;

    const compiled = buildCoreIndex(userDict);
    const normalized = normalizeText(text);
    const groups = Object.fromEntries(GROUP_ORDER.map((g) => [g, []]));
    const seen = new Set();
    const misses = [];
    const enTags = [];

    const hasCsv = Boolean(extDb?.hasAnimaCsv);
    const useDb = Boolean(useExt && extDb?.available && (hasCsv || allowUnverifiedExt));
    const requireAnimaCsv = hasCsv || !allowUnverifiedExt;

    let totalCnChars = 0;
    for (const ch of normalized) {
        if (/[\u4e00-\u9fff]/.test(ch)) totalCnChars++;
    }

    for (const raw of normalized.split(SPLIT_RE)) {
        const segment = raw.trim();
        if (!segment) continue;

        if (EN_TAG_RE.test(segment.toLowerCase())) {
            const tag = segment.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
            if (tag && !seen.has(tag)) {
                seen.add(tag);
                const known = compiled.tagToGroup.get(tag);
                if (known) groups[known].push({ tag, source: 'core' });
                else enTags.push(tag);
            }
            continue;
        }

        const { hits, misses: segMisses, gaps } = matchCore(segment, compiled);
        const covered = new Set(hits.map((h) => `${h.start}:${h.end}`));
        const coveredRanges = hits.map((h) => [h.start, h.end]);
        const extEntries = [];

        if (useDb && gaps.length) {
            for (const gap of mergeGaps(gaps)) {
                const extHits = matchExtSegment(segment, gap, extDb, { requireAnimaCsv });
                for (const eh of extHits) {
                    let group = classifyTag(eh.rawTag, eh.category);
                    if (!GROUP_ORDER.includes(group)) group = '补充细节';
                    extEntries.push({ pos: eh.start, tag: eh.tag, group });
                    covered.add(`${eh.start}:${eh.end}`);
                    coveredRanges.push([eh.start, eh.end]);
                }
            }
        }

        for (const h of hits) {
            const key = h.tag.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            const formatted = h.weight !== 1.0 ? `(${h.tag}:${h.weight})` : h.tag;
            groups[h.group].push({ tag: formatted, source: h.src });
        }

        extEntries.sort((a, b) => a.pos - b.pos);
        for (const e of extEntries) {
            const key = e.tag.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            groups[e.group].push({ tag: e.tag, source: 'ext' });
        }

        for (const [kind, frag] of segMisses) {
            if (kind !== 'miss') {
                misses.push([kind, frag]);
                continue;
            }
            const offset = segment.indexOf(frag);
            if (offset < 0) {
                misses.push([kind, frag]);
                continue;
            }
            const endOffset = offset + frag.length;
            if (covered.has(`${offset}:${endOffset}`)) continue;
            // 若该片段被扩展词库部分覆盖，只保留真正未覆盖的子片
            const remaining = subtractCovered(segment, offset, endOffset, coveredRanges);
            for (const piece of remaining) {
                if (piece) misses.push(['miss', piece]);
            }
        }
    }

    const mergedMisses = mergeMisses(misses, compiled);
    const missedCnChars = mergedMisses.join('').replace(/[^\u4e00-\u9fff]/g, '').length;
    const missRatio = totalCnChars > 0 ? Math.min(100, Math.round((missedCnChars / totalCnChars) * 100)) : 0;

    const nonEmptyGroups = {};
    for (const g of GROUP_ORDER) {
        if (groups[g].length) nonEmptyGroups[g] = groups[g];
    }

    return {
        groups: nonEmptyGroups,
        misses: mergedMisses,
        missRatio,
        enTags,
        raw: normalized.trim(),
        usedExtDb: useDb,
        extMode: !useDb ? 'core_only' : (hasCsv ? 'csv_verified' : 'unverified'),
    };
}

function subtractCovered(segment, start, end, ranges) {
    const overlaps = ranges
        .filter(([s, e]) => s < end && e > start)
        .map(([s, e]) => [Math.max(start, s), Math.min(end, e)])
        .sort((a, b) => a[0] - b[0]);
    if (!overlaps.length) return [segment.slice(start, end)];
    const pieces = [];
    let cursor = start;
    for (const [s, e] of overlaps) {
        if (s > cursor) pieces.push(segment.slice(cursor, s));
        cursor = Math.max(cursor, e);
    }
    if (cursor < end) pieces.push(segment.slice(cursor, end));
    return pieces;
}

/** 按固定顺序导出所有干净英文 tag（不带 ~ 标记）。 */
export function extractCleanTags(result) {
    const out = [];
    for (const g of GROUP_ORDER) {
        for (const item of result?.groups?.[g] || []) {
            out.push(item.tag);
        }
    }
    for (const t of result?.enTags || []) out.push(t);
    return out;
}
