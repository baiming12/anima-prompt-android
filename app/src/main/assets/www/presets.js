/**
 * 常驻正面/负面提示词、多套 Anima 画师串预设库、最终 Prompt 拼接与 Nightmare Mobile 配置默认值。
 */
import { NEGATIVE_PROMPT, QUALITY_PREFIX } from './core-dict.js';

export const DEFAULT_PERMANENT = {
    enablePrefix: true,
    enableSuffix: false,
    enableNegative: true,
    prefix: QUALITY_PREFIX,
    suffix: '',
    negative: `${NEGATIVE_PROMPT}, artist name`,
};

/**
 * 内置 Anima 画师串预设（后续可直接往这里追加你挑选好的 @画师串）。
 */
export const BUILTIN_ARTIST_PRESETS = [
    {
        id: 'anima-clean',
        name: 'Anima 原生均衡（无画师）',
        prefix: '',
        suffix: '',
        negative: '',
    },
    {
        id: 'anima-sample-painterly',
        name: 'Anima 示例：暗调厚涂（待替换）',
        prefix: '(@ask \\(askzy\\):1.0), (@rei \\(sanbonzakura\\):0.6)',
        suffix: 'cinematic lighting, dramatic rim light, depth of field',
        negative: 'flat color, overexposed, white background',
    },
];

/**
 * Nightmare Mobile 本地 API 默认参数（面向 WAI Anima v1 Turbo 1024×1024）。
 */
export const DEFAULT_API_CONFIG = {
    baseUrl: 'http://127.0.0.1:7860',
    auth: '',
    model: '',
    width: 1024,
    height: 1024,
    steps: 8,
    cfgScale: 2.0,
    samplerName: 'Euler a',
    seed: -1,
    extraJson: '',
};

export const DEFAULT_DICT_SETTINGS = {
    useExt: true,
    allowUnverifiedExt: false,
};

export function createDefaultState() {
    return {
        version: 1,
        permanent: { ...DEFAULT_PERMANENT },
        presets: BUILTIN_ARTIST_PRESETS.map((p) => ({ ...p })),
        activePresetId: BUILTIN_ARTIST_PRESETS[0].id,
        enableArtistPreset: true,
        randomPreset: false,
        api: { ...DEFAULT_API_CONFIG },
        dictSettings: { ...DEFAULT_DICT_SETTINGS },
        userDict: {},
        lastInput: '',
        lastNaturalEn: '',
    };
}

/** 合并本地已保存状态与内置默认值，保证旧配置无损兼容。 */
export function normalizeState(saved) {
    const base = createDefaultState();
    if (!saved || typeof saved !== 'object') return base;

    const permanent = { ...base.permanent, ...(saved.permanent || {}) };
    const api = { ...base.api, ...(saved.api || {}) };
    const dictSettings = { ...base.dictSettings, ...(saved.dictSettings || {}) };
    const userDict = saved.userDict && typeof saved.userDict === 'object' && !Array.isArray(saved.userDict)
        ? { ...saved.userDict }
        : {};

    let presets = Array.isArray(saved.presets) && saved.presets.length
        ? saved.presets
            .filter((p) => p && typeof p === 'object' && String(p.name || '').trim())
            .map((p, idx) => ({
                id: String(p.id || `preset-${idx + 1}`),
                name: String(p.name).trim(),
                prefix: String(p.prefix ?? ''),
                suffix: String(p.suffix ?? ''),
                negative: String(p.negative ?? ''),
            }))
        : base.presets;

    // 增量补全按名称不存在的内置预设（不覆盖已有同名预设）
    const existingNames = new Set(presets.map((p) => p.name));
    for (const builtin of BUILTIN_ARTIST_PRESETS) {
        if (!existingNames.has(builtin.name) && (!Array.isArray(saved.presets) || !saved.presets.length)) {
            presets.push({ ...builtin });
            existingNames.add(builtin.name);
        }
    }
    if (!presets.length) presets = base.presets;

    const activePresetId = presets.some((p) => p.id === saved.activePresetId)
        ? saved.activePresetId
        : presets[0].id;

    return {
        version: 1,
        permanent,
        presets,
        activePresetId,
        enableArtistPreset: saved.enableArtistPreset !== false,
        randomPreset: saved.randomPreset === true,
        api,
        dictSettings,
        userDict,
        lastInput: String(saved.lastInput ?? ''),
        lastNaturalEn: String(saved.lastNaturalEn ?? ''),
    };
}

/** 按逗号拆 tag、去多余空格并保持顺序去重（不破坏权重括号和自然语言句子）。 */
export function splitAndDedupTags(...segments) {
    const out = [];
    const seen = new Set();
    for (const seg of segments) {
        const raw = String(seg ?? '').replace(/\r?\n/g, ', ').trim();
        if (!raw) continue;
        for (const piece of raw.split(',')) {
            const tag = piece.trim();
            if (!tag) continue;
            const key = tag.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(tag);
        }
    }
    return out;
}

/** 选取当前生效的画师串（支持随机抽签）。 */
export function resolveActivePreset(state, { rand = Math.random } = {}) {
    if (!state.enableArtistPreset || !state.presets?.length) return null;
    if (state.randomPreset) {
        const nonEmpty = state.presets.filter((p) => p.prefix.trim() || p.suffix.trim() || p.negative.trim());
        const pool = nonEmpty.length ? nonEmpty : state.presets;
        return pool[Math.floor(rand() * pool.length)];
    }
    return state.presets.find((p) => p.id === state.activePresetId) || state.presets[0];
}

/**
 * 组装最终正/负面提示词：
 * 正面 = 常驻前置 + 画师串前置 + 转换出的标签 + 英文自然语言补充 + 画师串后置 + 常驻后置
 * 负面 = 常驻负面 + 画师串负面（自动去重）
 */
export function assemblePrompts({ convertedTags = [], naturalEn = '', state, presetOverride = undefined }) {
    const perm = state.permanent || DEFAULT_PERMANENT;
    const preset = presetOverride !== undefined ? presetOverride : resolveActivePreset(state);

    const posParts = splitAndDedupTags(
        perm.enablePrefix ? perm.prefix : '',
        preset ? preset.prefix : '',
        convertedTags.join(', '),
        preset ? preset.suffix : '',
        perm.enableSuffix ? perm.suffix : '',
    );

    const natural = String(naturalEn ?? '').trim();
    let positive = posParts.join(', ');
    if (natural) {
        positive = positive ? `${positive}, ${natural}` : natural;
    }

    const negParts = splitAndDedupTags(
        perm.enableNegative ? perm.negative : '',
        preset ? preset.negative : '',
    );

    return {
        positive,
        negative: negParts.join(', '),
        positiveCount: posParts.length + (natural ? 1 : 0),
        negativeCount: negParts.length,
        usedPreset: preset,
    };
}

/** 构造 SD WebUI / Nightmare Mobile 认证头（含 : 走 Basic，不含 : 走 Bearer）。 */
export function buildAuthHeader(auth) {
    const value = String(auth ?? '').trim();
    if (!value) return null;
    if (value.includes(':')) {
        const bytes = new TextEncoder().encode(value);
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return `Basic ${btoa(bin)}`;
    }
    const token = value.replace(/^Bearer\s+/i, '').trim();
    return token ? `Bearer ${token}` : null;
}

export function countTags(text) {
    return String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean).length;
}
