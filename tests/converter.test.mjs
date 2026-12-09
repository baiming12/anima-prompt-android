import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTag, convertPrompt, extractCleanTags } from '../app/src/main/assets/www/converter.js';
import {
    assemblePrompts, buildAuthHeader, createDefaultState, normalizeState, splitAndDedupTags,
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
