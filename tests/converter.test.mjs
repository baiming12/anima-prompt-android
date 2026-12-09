import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTag, convertPrompt, extractCleanTags } from '../app/src/main/assets/www/converter.js';
import {
    BUILTIN_ARTIST_PRESETS, DEFAULT_API_CONFIG, assemblePrompts, buildAuthHeader, createDefaultState,
    inferPresetModelGroup, normalizeState, parseImportedLorasText, parseImportedPresetsText, splitAndDedupTags,
} from '../app/src/main/assets/www/presets.js';

test('核心词典转换：与原版 anima-prompt-tool 三分组结果一致，未命中如实报出', () => {
    const input = '一个女孩站在天台边缘，风吹起短发，手里拿着饮料，夜空中星星闪烁，霓虹灯的光打在她脸上';
    const res = convertPrompt(input, { useExt: false });
    const tags = extractCleanTags(res);
    assert.ok(tags.includes('1girl'));
    assert.ok(tags.includes('standing'));
    assert.ok(tags.includes('holding_drink'));
    assert.ok(tags.includes('rooftop'));
    assert.ok(tags.includes('wind'));
    assert.ok(tags.includes('starry sky'));
    assert.ok(tags.includes('short hair'));
    assert.ok(tags.includes('sparkle'));
    assert.ok(tags.includes('neon lights'));
    assert.ok(res.groups['动作姿势'].some((x) => x.tag === '1girl'));
    assert.ok(res.groups['场景背景'].some((x) => x.tag === 'rooftop'));
    assert.ok(res.groups['补充细节'].some((x) => x.tag === 'short hair'));
    assert.ok(res.misses.includes('边缘'));
});

test('扩展词库：严格 CSV 校验过滤死词，开启未校验模式时放行，最终标签不带 ~ 污染', () => {
    const fakeExtDb = {
        available: true,
        hasAnimaCsv: true,
        lookupBatch(words) {
            const out = {};
            if (words.includes('茶杯')) out['茶杯'] = [{ name: 'teacup', category: 0, post_count: 50000 }];
            if (words.includes('冷门词')) out['冷门词'] = [{ name: 'unknown_dead_tag', category: 0, post_count: 10 }];
            return out;
        },
        animaKnows(tag) {
            return tag === 'teacup';
        },
    };
    const res = convertPrompt('女孩，茶杯，冷门词', { useExt: true, extDb: fakeExtDb });
    const clean = extractCleanTags(res);
    assert.ok(clean.includes('1girl'));
    assert.ok(clean.includes('teacup'));
    assert.ok(!clean.includes('unknown dead tag'));
    assert.ok(clean.every((t) => !t.includes('~')));
    assert.ok(res.misses.includes('冷门词'));
    assert.equal(res.extMode, 'csv_verified');

    const unverifiedDb = { ...fakeExtDb, hasAnimaCsv: false };
    const strictNoCsv = convertPrompt('女孩，茶杯', { useExt: true, allowUnverifiedExt: false, extDb: unverifiedDb });
    assert.equal(strictNoCsv.usedExtDb, false);
    assert.ok(!extractCleanTags(strictNoCsv).includes('teacup'));

    const relaxedNoCsv = convertPrompt('女孩，茶杯', { useExt: true, allowUnverifiedExt: true, extDb: unverifiedDb });
    assert.equal(relaxedNoCsv.usedExtDb, true);
    assert.ok(extractCleanTags(relaxedNoCsv).includes('teacup'));
});

test('自定义词典与中英混输：英文已知标签自动归组，userDict 正确生效', () => {
    const res = convertPrompt('银狐耳，standing，custom_glow_tag', {
        useExt: false,
        userDict: { 银狐耳: ['补充细节', 'white fox ears'] },
    });
    assert.ok(res.groups['补充细节'].some((x) => x.tag === 'white fox ears'));
    assert.ok(res.groups['动作姿势'].some((x) => x.tag === 'standing'));
    assert.deepEqual(res.enTags, ['custom glow tag']);
    assert.equal(classifyTag('sitting_on_bed', 0), '动作姿势');
    assert.equal(classifyTag('classroom_window', 0), '场景背景');
});

test('常驻正负面 + 多套画师串 + 自然语言补充拼接与去重', () => {
    const state = createDefaultState();
    state.permanent.enablePrefix = true;
    state.permanent.enableSuffix = true;
    state.permanent.prefix = 'masterpiece, best quality';
    state.permanent.suffix = 'depth of field';
    state.permanent.enableNegative = true;
    state.permanent.negative = 'worst quality, low quality, blurry';
    state.presets = [
        {
            id: 'p1',
            name: '暗夜厚涂',
            prefix: 'best quality, (@ask \\(askzy\\):1.0)',
            suffix: 'dramatic rim light, depth of field',
            negative: 'blurry, overexposed',
        },
    ];
    state.activePresetId = 'p1';

    const assembled = assemblePrompts({
        convertedTags: ['1girl', 'standing', 'rooftop'],
        naturalEn: 'She gazes at the night skyline, leaning on the railing.',
        state,
    });
    assert.equal(
        assembled.positive,
        'masterpiece, best quality, (@ask \\(askzy\\):1.0), 1girl, standing, rooftop, dramatic rim light, depth of field, She gazes at the night skyline, leaning on the railing.',
    );
    assert.equal(assembled.negative, 'worst quality, low quality, blurry, overexposed');
    assert.deepEqual(splitAndDedupTags('A, b', 'b, C'), ['A', 'b', 'C']);
});

test('Nightmare Mobile 认证头与状态归一化兼容', () => {
    assert.equal(buildAuthHeader(''), null);
    assert.equal(buildAuthHeader('nm_token_999'), 'Bearer nm_token_999');
    assert.equal(buildAuthHeader('Bearer nm_token_999'), 'Bearer nm_token_999');
    assert.equal(buildAuthHeader('user:pass'), `Basic ${Buffer.from('user:pass').toString('base64')}`);

    const restored = normalizeState({
        version: 2,
        api: { baseUrl: 'http://127.0.0.1:8080', auth: 'my_token', steps: 6 },
        presets: [{ id: 'mine', name: '我的画师串', prefix: '@my_artist', suffix: '', negative: '' }],
        activePresetId: 'mine',
    });
    assert.equal(restored.api.baseUrl, 'http://127.0.0.1:8080');
    assert.equal(restored.api.auth, 'my_token');
    assert.equal(restored.api.steps, 6);
    assert.equal(restored.api.width, 1024);
    assert.equal(restored.presets.length, 1);
    assert.equal(restored.activePresetId, 'mine');
});

test('内置 8 套 Anima 画师串 + Turbo 默认参数及 v1 -> v2 无损升级迁移', () => {
    assert.deepEqual(
        [DEFAULT_API_CONFIG.steps, DEFAULT_API_CONFIG.cfgScale, DEFAULT_API_CONFIG.samplerName, DEFAULT_API_CONFIG.width, DEFAULT_API_CONFIG.height],
        [10, 1.0, 'Euler', 1024, 1024],
    );
    assert.equal(BUILTIN_ARTIST_PRESETS.length, 9); // 8 套风格 + 1 套原生均衡
    const names = BUILTIN_ARTIST_PRESETS.map((p) => p.name);
    for (const expected of ['暗夜电影厚涂', '清冷油画仙气', '半厚涂华丽光影', '锐利高对比御姐', '软萌通透肉感', '轻快日系漫感', '华丽幻想大场景', '潮流张力赛璐璐']) {
        assert.ok(names.includes(expected), expected);
    }

    // 模拟从 v1.0.0 升级到 v1.1.0：保留用户 API 令牌和自定义预设，清理旧占位并补全 8 套新预设
    const upgraded = normalizeState({
        version: 1,
        api: { baseUrl: 'http://127.0.0.1:7860', auth: 'nm_saved_token', model: 'WAI-Anima-Turbo' },
        presets: [
            { id: 'anima-clean', name: 'Anima 原生均衡（无画师）', prefix: '', suffix: '', negative: '' },
            { id: 'anima-sample-painterly', name: 'Anima 示例：暗调厚涂（待替换）', prefix: 'old', suffix: '', negative: '' },
            { id: 'user-1', name: '用户自建', prefix: '@custom', suffix: '', negative: '' },
        ],
        activePresetId: 'anima-clean',
    });
    assert.equal(upgraded.version, 3);
    assert.equal(upgraded.api.auth, 'nm_saved_token');
    assert.equal(upgraded.api.model, 'WAI-Anima-Turbo');
    assert.equal(upgraded.activePresetId, 'anima-dark-painterly');
    assert.ok(upgraded.presets.some((p) => p.id === 'user-1'));
    assert.ok(!upgraded.presets.some((p) => p.id === 'anima-sample-painterly'));
    assert.equal(upgraded.presets.length, 10); // 1 用户自建 + 9 内置
});

test('双端剪贴板互导画师串（兼容 st-ai-image 对象格式）、模型分组与可激活 LoRA 触发词拼接', () => {
    const fromStPlugin = parseImportedPresetsText(JSON.stringify({
        灵动暗夜厚涂: { prefix: '(ask:0.95)', suffix: 'painterly', negative: 'bad', group: 'illustrious' },
        '[Anima] 测试': { prefix: '@wlop', suffix: '', negative: '' },
    }));
    assert.equal(fromStPlugin.length, 2);
    assert.equal(inferPresetModelGroup(fromStPlugin[0]), 'illustrious');
    assert.equal(inferPresetModelGroup(fromStPlugin[1]), 'anima');

    const loras = parseImportedLorasText(JSON.stringify([
        { name: '银狐', trigger: 'white fox ears, fluffy tail', loraTag: '', position: 'prefix', enabled: true },
        { name: '光瓣', trigger: 'drifting petals', loraTag: '<lora:petals:0.8>', position: 'suffix', enabled: true },
        { name: '未勾选', trigger: 'hidden_word', loraTag: '', position: 'prefix', enabled: false },
    ]));
    const state = createDefaultState();
    state.permanent.enablePrefix = true;
    state.permanent.prefix = 'masterpiece';
    state.permanent.enableSuffix = false;
    state.presets = [{ id: 'p', name: 'A', group: 'anima', prefix: '@ask', suffix: 'depth of field', negative: 'blurry' }];
    state.activePresetId = 'p';
    state.loras = loras;

    const out = assemblePrompts({ convertedTags: ['1girl', 'smile'], naturalEn: 'She smiles softly.', state });
    assert.equal(
        out.positive,
        'masterpiece, @ask, white fox ears, fluffy tail, 1girl, smile, <lora:petals:0.8>, drifting petals, depth of field, She smiles softly.',
    );
    assert.doesNotMatch(out.positive, /hidden_word/);
});
