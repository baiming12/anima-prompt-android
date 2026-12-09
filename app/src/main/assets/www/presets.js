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
 * 内置 Anima 精选画师串预设（均已核对 Danbooru 画师拼写并加 @ 前缀）。
 */
export const BUILTIN_ARTIST_PRESETS = [
    {
        id: 'anima-dark-painterly',
        name: '暗夜电影厚涂',
        prefix: String.raw`(@ask \(askzy\):1.0), (@ciloranko:0.85), (@rei \(sanbonzakura\):0.55)`,
        suffix: 'chiaroscuro, dramatic rim light, painterly, delicate brushwork, depth of field',
        negative: 'flat color, overexposed, white background',
    },
    {
        id: 'anima-ethereal-oil',
        name: '清冷油画仙气',
        prefix: String.raw`(@ask \(askzy\):1.1), (@rei \(sanbonzakura\):0.75), (@reoen:0.6)`,
        suffix: 'ethereal atmosphere, soft volumetric light, painterly, delicate brushwork, depth of field',
        negative: 'flat color, overexposed, harsh shadows',
    },
    {
        id: 'anima-wlop-cinematic',
        name: '半厚涂华丽光影',
        prefix: '(@wlop:0.9), (@nixeu:0.75), (@guweiz:0.55)',
        suffix: 'dramatic lighting, glowing particles, cinematic composition, sharp focus, depth of field',
        negative: 'flat color, cel shading, chibi',
    },
    {
        id: 'anima-sharp-cool',
        name: '锐利高对比御姐',
        prefix: String.raw`(@miv4t:0.95), (@dino \(dinoartforame\):0.8), (@liduke:0.55)`,
        suffix: 'high contrast, dramatic rim light, crisp details, cinematic lighting',
        negative: 'overexposed, washed out, flat color',
    },
    {
        id: 'anima-soft-moe',
        name: '软萌通透肉感',
        prefix: String.raw`(@ningen mame:0.95), (@ke-ta:0.7), (@hiten \(hitenkei\):0.65)`,
        suffix: 'soft lighting, translucent skin, delicate shading, depth of field',
        negative: 'harsh shadows, thick outlines, overexposed',
    },
    {
        id: 'anima-light-novel',
        name: '轻快日系漫感',
        prefix: String.raw`(@anmi:0.9), (@shiratama \(shiratamaco\):0.8), (@fuzichoco:0.55)`,
        suffix: 'vibrant colors, soft rim light, delicate brushwork, airy atmosphere',
        negative: 'muddy colors, dark murky background, thick outlines',
    },
    {
        id: 'anima-grand-fantasy',
        name: '华丽幻想大场景',
        prefix: '(@torino aqua:0.95), (@rella:0.75), (@fuzichoco:0.6)',
        suffix: 'intricate background, lens flare, ethereal lighting, depth of field',
        negative: 'simple background, white background, flat color',
    },
    {
        id: 'anima-vivid-cel',
        name: '潮流张力赛璐璐',
        prefix: '(@mika pikazo:0.85), (@yoneyama mai:0.8), (@morikura en:0.55)',
        suffix: 'dynamic composition, vivid color palette, crisp lineart, anime coloring',
        negative: 'dull colors, muddy shading, blurry',
    },
    {
        id: 'anima-clean',
        name: 'Anima 原生均衡（无画师）',
        prefix: '',
        suffix: '',
        negative: '',
    },
];

const LEGACY_PLACEHOLDER_ID = 'anima-sample-painterly';
const LEGACY_PLACEHOLDER_NAME = 'Anima 示例：暗调厚涂（待替换）';

/**
 * Nightmare Mobile 本地 API 默认参数（面向 WAI Anima v1 Turbo 1024×1024）。
 */
export const DEFAULT_API_CONFIG = {
    baseUrl: 'http://127.0.0.1:7860',
    auth: '',
    model: '',
    width: 1024,
    height: 1024,
    steps: 10,
    cfgScale: 1.0,
    samplerName: 'Euler',
    seed: -1,
    extraJson: '',
};

export const DEFAULT_DICT_SETTINGS = {
    useExt: true,
    allowUnverifiedExt: false,
};

export function createDefaultState() {
    return {
        version: 2,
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

/** 合并本地已保存状态与内置默认值，保证旧配置无损兼容并自动补全缺失的新内置画师串。 */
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
        : base.presets.map((p) => ({ ...p }));

    // 清理 v1.0.0 未修改过的占位示例
    const hadPlaceholder = presets.some((p) => p.id === LEGACY_PLACEHOLDER_ID && p.name === LEGACY_PLACEHOLDER_NAME);
    if (hadPlaceholder) {
        presets = presets.filter((p) => !(p.id === LEGACY_PLACEHOLDER_ID && p.name === LEGACY_PLACEHOLDER_NAME));
    }

    // 仅在首次升级到 v2（或旧版缺少内置预设）时按名称/ID 无损增量补全 8 套新预设
    const savedVersion = Number(saved.version || 0);
    if (savedVersion < 2 || !Array.isArray(saved.presets) || !saved.presets.length) {
        const existingIds = new Set(presets.map((p) => p.id));
        const existingNames = new Set(presets.map((p) => p.name));
        for (const builtin of BUILTIN_ARTIST_PRESETS) {
            if (!existingIds.has(builtin.id) && !existingNames.has(builtin.name)) {
                presets.push({ ...builtin });
                existingIds.add(builtin.id);
                existingNames.add(builtin.name);
            }
        }
    }
    if (!presets.length) presets = base.presets.map((p) => ({ ...p }));

    let activePresetId = presets.some((p) => p.id === saved.activePresetId)
        ? saved.activePresetId
        : presets[0].id;
    if (savedVersion < 2 && (saved.activePresetId === LEGACY_PLACEHOLDER_ID || saved.activePresetId === 'anima-clean')) {
        if (presets.some((p) => p.id === 'anima-dark-painterly')) {
            activePresetId = 'anima-dark-painterly';
        }
    }

    return {
        version: 2,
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
