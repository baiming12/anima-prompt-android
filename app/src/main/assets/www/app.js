import { GROUP_ORDER, convertPrompt, extractCleanTags } from './converter.js';
import {
    DEFAULT_PERMANENT, MODEL_GROUPS, assemblePrompts, buildAuthHeader, countTags,
    inferPresetModelGroup, normalizeLoraList, normalizeState, parseImportedLorasText,
    parseImportedPresetsText, resolveActivePreset,
} from './presets.js';

const STORAGE_KEY = 'anima_prompt_android_state_v1';
const bridge = typeof window !== 'undefined' ? window.AndroidBridge || null : null;

const $ = (id) => document.getElementById(id);

let state = loadInitialState();
let lastResult = null;
let currentImageDataUrl = '';
let currentSeed = null;
let genHistory = [];
let generating = false;
let groupsExpanded = false;
let missExpanded = false;
let presetModelFilter = 'all';
let toastTimer = null;

function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function loadInitialState() {
    try {
        const raw = bridge?.loadState ? bridge.loadState() : localStorage.getItem(STORAGE_KEY);
        if (raw) return normalizeState(JSON.parse(raw));
    } catch { /* fallback to defaults */ }
    return normalizeState(null);
}

let saveTimer = null;
function persistState(immediate = false) {
    const run = () => {
        const json = JSON.stringify(state);
        try {
            if (bridge?.saveState) bridge.saveState(json);
            else localStorage.setItem(STORAGE_KEY, json);
        } catch { /* ignore */ }
    };
    clearTimeout(saveTimer);
    if (immediate) run();
    else saveTimer = setTimeout(run, 250);
}

function copyText(text, label = '内容') {
    const content = String(text || '').trim();
    if (!content) return showToast(`${label}为空`);
    if (bridge?.copyToClipboard) {
        bridge.copyToClipboard(content);
        showToast(`已复制${label}`);
        return;
    }
    navigator.clipboard?.writeText(content)
        .then(() => showToast(`已复制${label}`))
        .catch(() => showToast('复制失败'));
}

async function readClipboardText() {
    if (bridge?.readClipboard) {
        try { return String(bridge.readClipboard() || ''); }
        catch { return ''; }
    }
    try {
        if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
    } catch { /* fallback to manual paste */ }
    return '';
}

/** 构造传给 convertPrompt 的扩展词库适配器。 */
function getExtDbAdapter() {
    if (!bridge?.getDbStatus) return null;
    try {
        const status = JSON.parse(bridge.getDbStatus());
        return {
            available: Boolean(status.available),
            hasAnimaCsv: Number(status.csvCount || 0) > 0,
            lookupBatch(words) {
                if (!words.length) return {};
                try { return JSON.parse(bridge.lookupBatch(JSON.stringify(words))); }
                catch { return {}; }
            },
            animaKnows(tag) {
                try { return Boolean(bridge.animaKnows(tag)); }
                catch { return false; }
            },
        };
    } catch {
        return null;
    }
}

function refreshDbStatus() {
    if (!bridge?.getDbStatus) {
        $('dbStatusBadge').textContent = '浏览器预览模式 · 核心 331 词';
        $('extDbStat').textContent = '仅 APK';
        $('csvTagStat').textContent = '未导入';
        return;
    }
    try {
        const st = JSON.parse(bridge.getDbStatus());
        const extLabel = st.available ? '33.4万 ✓' : (st.loading ? '解压中…' : '未就绪');
        $('extDbStat').textContent = extLabel;
        $('csvTagStat').textContent = st.csvCount > 0 ? `${st.csvCount} 条 ✓` : '未导入';
        if (!st.available && st.loading) {
            $('dbStatusBadge').textContent = '首次启动，正在解压 33 万离线词库…';
        } else if (st.csvCount > 0) {
            $('dbStatusBadge').textContent = `离线就绪 · 核心 331 + 校验词库 ${st.csvCount}`;
        } else if (state.dictSettings.useExt && state.dictSettings.allowUnverifiedExt && st.available) {
            $('dbStatusBadge').textContent = '离线就绪 · 核心 331 + 33万扩展词库';
        } else {
            $('dbStatusBadge').textContent = '离线就绪 · 核心 331 词（导入 CSV 可解锁校验扩展）';
        }
    } catch {
        $('dbStatusBadge').textContent = '离线就绪 · 核心 331 词';
    }
}

/* ==================== Tab 切换 ==================== */
function switchTab(name) {
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.tab === name));
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.target === name));
}

/* ==================== 转换 & 渲染 ==================== */
function runConversion({ randomize = false } = {}) {
    const raw = $('cnInput').value;
    const naturalEn = $('naturalEnInput').value;
    state.lastInput = raw;
    state.lastNaturalEn = naturalEn;
    persistState();

    const extDb = getExtDbAdapter();
    lastResult = convertPrompt(raw, {
        userDict: state.userDict,
        useExt: state.dictSettings.useExt,
        allowUnverifiedExt: state.dictSettings.allowUnverifiedExt,
        extDb,
    });

    const preset = randomize
        ? resolveActivePreset({ ...state, randomPreset: true })
        : resolveActivePreset(state);

    if (randomize && preset) {
        state.activePresetId = preset.id;
        renderQuickPresetSelect();
        renderPresetList();
    }

    const tags = extractCleanTags(lastResult);
    const assembled = assemblePrompts({
        convertedTags: tags,
        naturalEn,
        state,
        presetOverride: preset,
    });

    $('posOutput').value = assembled.positive;
    $('negOutput').value = assembled.negative;
    updateOutputStats();
    renderMisses(lastResult);
    renderGroups(lastResult);
    return assembled;
}

function updateOutputStats() {
    const pos = $('posOutput').value;
    const neg = $('negOutput').value;
    $('posStat').textContent = `${countTags(pos)} tag · ${pos.length} 字`;
    $('negStat').textContent = `${countTags(neg)} tag · ${neg.length} 字`;
}

function renderMisses(result) {
    const card = $('missCard');
    if (!result || !result.misses.length) {
        card.classList.add('hidden');
        return;
    }
    card.classList.remove('hidden');
    $('missSummary').textContent = `未消化原文 ${result.missRatio}%（${result.misses.length} 处）`;
    $('missSummary').style.color = result.missRatio >= 40 ? '#fbbf24' : '#f2f0fa';

    const list = $('missList');
    list.innerHTML = '';
    for (const word of result.misses) {
        const pill = document.createElement('span');
        pill.className = 'miss-pill';
        const label = document.createElement('span');
        label.textContent = word;
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'miss-add';
        addBtn.textContent = '+';
        addBtn.title = '添加到自定义词典';
        addBtn.onclick = () => {
            $('udCnInput').value = word;
            $('udTagInput').value = '';
            switchTab('dict');
            $('udTagInput').focus();
            showToast(`已填入「${word}」，填写英文 tag 后添加`);
        };
        pill.append(label, addBtn);
        list.append(pill);
    }
    list.classList.toggle('hidden', !missExpanded);
    $('toggleMissDetailBtn').textContent = missExpanded ? '收起' : '展开';
}

function renderGroups(result) {
    const container = $('groupsContainer');
    container.innerHTML = '';
    if (!result) return;

    const entries = [
        ...GROUP_ORDER.map((g) => [g, result.groups[g] || []]),
        ...(result.enTags.length ? [['直接输入的英文 tag', result.enTags.map((t) => ({ tag: t, source: 'core' }))]] : []),
    ].filter(([, arr]) => arr.length > 0);

    if (!entries.length) {
        container.innerHTML = '<div class="muted">暂无命中标签</div>';
        return;
    }

    for (const [title, items] of entries) {
        const box = document.createElement('div');
        box.className = 'group-box';

        const head = document.createElement('div');
        head.className = 'group-head';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = `${title}（${items.length}）`;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'mini-btn';
        copyBtn.textContent = '复制本组';
        copyBtn.onclick = () => copyText(items.map((x) => x.tag).join(', '), title);
        head.append(titleSpan, copyBtn);

        const chips = document.createElement('div');
        chips.className = 'tag-chips';
        for (const item of items) {
            const chip = document.createElement('span');
            chip.className = `tag-chip mono ${item.source === 'ext' ? 'ext' : ''}`;
            chip.textContent = item.tag;
            if (item.source === 'ext') {
                const mark = document.createElement('span');
                mark.className = 'src-mark';
                mark.textContent = '~';
                chip.append(mark);
            }
            chips.append(chip);
        }
        box.append(head, chips);
        container.append(box);
    }
}

/* ==================== 画师串 & 常驻词 & LoRA ==================== */
function renderPresetModelTabs() {
    const box = $('presetModelTabs');
    if (!box) return;
    const counts = { all: state.presets.length, anima: 0, illustrious: 0, other: 0 };
    for (const p of state.presets) counts[inferPresetModelGroup(p)]++;
    box.innerHTML = '';
    for (const [key, label] of MODEL_GROUPS) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `model-tab ${presetModelFilter === key ? 'active' : ''}`;
        btn.textContent = `${label} (${counts[key] ?? 0})`;
        btn.onclick = () => {
            presetModelFilter = key;
            renderPresetModelTabs();
            renderPresetList();
        };
        box.append(btn);
    }
}

function renderQuickPresetSelect() {
    const sel = $('quickPresetSelect');
    sel.innerHTML = '';
    for (const p of state.presets) {
        const opt = document.createElement('option');
        opt.value = p.id;
        const g = inferPresetModelGroup(p);
        const tag = g === 'anima' ? 'Anima' : (g === 'illustrious' ? 'Illustrious' : '其他');
        opt.textContent = `[${tag}] ${p.name}`;
        sel.append(opt);
    }
    sel.value = state.activePresetId;
}

function renderPresetList() {
    const list = $('presetList');
    list.innerHTML = '';
    const visible = presetModelFilter === 'all'
        ? state.presets
        : state.presets.filter((p) => inferPresetModelGroup(p) === presetModelFilter);
    if (!visible.length) {
        list.innerHTML = '<div class="muted">该模型分组下暂无画师串，可新建或通过剪贴板导入</div>';
        return;
    }
    for (const p of visible) {
        const row = document.createElement('div');
        row.className = `preset-item ${p.id === state.activePresetId ? 'active' : ''}`;
        const info = document.createElement('div');
        const name = document.createElement('div');
        name.className = 'preset-item-name';
        name.textContent = p.name;
        const sub = document.createElement('div');
        sub.className = 'preset-item-sub mono';
        sub.textContent = p.prefix.trim() || '（无画师前置）';
        info.append(name, sub);

        const tag = document.createElement('span');
        tag.className = 'badge';
        tag.textContent = p.id === state.activePresetId ? '当前' : '选用';
        row.append(info, tag);

        row.onclick = () => {
            state.activePresetId = p.id;
            persistState();
            renderQuickPresetSelect();
            renderPresetList();
            fillPresetEditor();
            if ($('cnInput').value.trim() || $('naturalEnInput').value.trim()) runConversion();
        };
        list.append(row);
    }
}

function fillPresetEditor() {
    const current = state.presets.find((p) => p.id === state.activePresetId) || state.presets[0];
    if (!current) return;
    $('presetNameInput').value = current.name;
    $('presetGroupSelect').value = inferPresetModelGroup(current);
    $('presetPrefixInput').value = current.prefix;
    $('presetSuffixInput').value = current.suffix;
    $('presetNegativeInput').value = current.negative;
    $('delPresetBtn').disabled = state.presets.length <= 1;
}

function toggleLoraById(id) {
    state.loras = normalizeLoraList(state.loras).map((item) => (
        item.id === id ? { ...item, enabled: !item.enabled } : item
    ));
    persistState(true);
    renderLoras();
    runConversion();
}

function renderLoras() {
    const list = normalizeLoraList(state.loras);
    state.loras = list;

    // 转换页快捷 LoRA 芯片
    const quickWrap = $('quickLoraWrap');
    const quickChips = $('quickLoraChips');
    quickWrap.classList.toggle('hidden', list.length === 0);
    quickChips.innerHTML = '';
    for (const item of list) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `lora-chip ${item.enabled ? 'active' : ''}`;
        btn.textContent = `${item.enabled ? '✓ ' : ''}${item.name}`;
        btn.onclick = () => toggleLoraById(item.id);
        quickChips.append(btn);
    }

    // 画师串页 LoRA 芯片与管理列表
    const manageChips = $('manageLoraChips');
    manageChips.innerHTML = '';
    if (!list.length) {
        manageChips.innerHTML = '<span class="muted">暂无 LoRA 触发词，展开下方添加；勾选后转换与生图会自动插入触发词。</span>';
    } else {
        for (const item of list) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = `lora-chip ${item.enabled ? 'active' : ''}`;
            btn.textContent = `${item.enabled ? '✓ ' : ''}${item.name}`;
            btn.onclick = () => toggleLoraById(item.id);
            manageChips.append(btn);
        }
    }

    const manageList = $('loraManageList');
    manageList.innerHTML = '';
    for (const item of list) {
        const row = document.createElement('div');
        row.className = 'ud-row';
        const left = document.createElement('div');
        const detail = [item.loraTag, item.trigger].filter(Boolean).join(', ');
        left.innerHTML = `<strong>${escapeHtml(item.name)}</strong> <span class="badge">${item.position === 'suffix' ? '后置' : '前置'}</span><div class="mono muted">${escapeHtml(detail)}</div>`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'mini-btn danger';
        del.textContent = '删除';
        del.onclick = () => {
            state.loras = state.loras.filter((x) => x.id !== item.id);
            persistState(true);
            renderLoras();
            runConversion();
        };
        row.append(left, del);
        manageList.append(row);
    }
}

function importPresetsFromText(text) {
    let incoming;
    try { incoming = parseImportedPresetsText(text); }
    catch (e) { return showToast(e.message || '画师串 JSON 解析失败'); }
    let added = 0;
    const existingNames = new Set(state.presets.map((p) => p.name));
    for (const item of incoming) {
        let name = item.name;
        if (existingNames.has(name)) {
            let i = 2;
            while (existingNames.has(`${name} ${i}`)) i++;
            name = `${name} ${i}`;
        }
        const id = `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        state.presets.push({ ...item, id, name });
        existingNames.add(name);
        added++;
    }
    if (!added) return showToast('未找到可导入的画师串');
    state.activePresetId = state.presets[state.presets.length - 1].id;
    persistState(true);
    renderPresetModelTabs();
    renderQuickPresetSelect();
    renderPresetList();
    fillPresetEditor();
    runConversion();
    showToast(`已导入 ${added} 套画师串`);
}

function importLorasFromText(text) {
    let incoming;
    try { incoming = parseImportedLorasText(text); }
    catch (e) { return showToast(e.message || 'LoRA JSON 解析失败'); }
    const existingNames = new Set(state.loras.map((l) => l.name));
    let added = 0;
    for (const item of incoming) {
        if (existingNames.has(item.name)) continue;
        state.loras.push({ ...item, id: `lora-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` });
        existingNames.add(item.name);
        added++;
    }
    persistState(true);
    renderLoras();
    runConversion();
    showToast(`已导入 ${added} 条 LoRA 触发词`);
}

function syncPermanentInputs() {
    $('permEnablePrefix').checked = state.permanent.enablePrefix;
    $('permEnableSuffix').checked = state.permanent.enableSuffix;
    $('permEnableNegative').checked = state.permanent.enableNegative;
    $('permPrefixInput').value = state.permanent.prefix;
    $('permSuffixInput').value = state.permanent.suffix;
    $('permNegativeInput').value = state.permanent.negative;

    $('toggleArtistPreset').checked = state.enableArtistPreset;
    $('togglePermPrefix').checked = state.permanent.enablePrefix;
    $('togglePermSuffix').checked = state.permanent.enableSuffix;
    $('togglePermNegative').checked = state.permanent.enableNegative;
    $('randomPresetToggle').checked = state.randomPreset;
}

/* ==================== 生图（Nightmare Mobile / SD WebUI） ==================== */
function syncApiInputs() {
    $('apiBaseInput').value = state.api.baseUrl;
    $('apiAuthInput').value = state.api.auth;
    $('apiModelInput').value = state.api.model;
    $('apiWidthInput').value = state.api.width;
    $('apiHeightInput').value = state.api.height;
    $('apiStepsInput').value = state.api.steps;
    $('apiCfgInput').value = state.api.cfgScale;
    $('apiSamplerInput').value = state.api.samplerName;
    $('apiSeedInput').value = state.api.seed;
    $('apiExtraJsonInput').value = state.api.extraJson;
    highlightSizeChip();
}

function highlightSizeChip() {
    const current = `${state.api.width}x${state.api.height}`;
    document.querySelectorAll('.size-chip').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.size === current);
    });
}

function buildTxt2ImgPayload() {
    const prompt = $('posOutput').value.trim();
    const negative_prompt = $('negOutput').value.trim();
    if (!prompt) throw new Error('正面提示词为空，请先输入或转换提示词');

    let extra = {};
    const extraRaw = String(state.api.extraJson || '').trim();
    if (extraRaw) {
        try { extra = JSON.parse(extraRaw); }
        catch { throw new Error('高级额外参数不是合法 JSON 对象'); }
        if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
            throw new Error('高级额外参数必须是 JSON 对象');
        }
    }

    const body = {
        prompt,
        negative_prompt,
        width: Number(state.api.width) || 1024,
        height: Number(state.api.height) || 1024,
        steps: Number(state.api.steps) || 10,
        cfg_scale: Number(state.api.cfgScale) || 1.0,
        sampler_name: state.api.samplerName || 'Euler',
        seed: Number.isFinite(Number(state.api.seed)) ? Number(state.api.seed) : -1,
        n_iter: 1,
        batch_size: 1,
        ...extra,
    };
    if (String(state.api.model || '').trim()) {
        body.override_settings = {
            ...(body.override_settings || {}),
            sd_model_checkpoint: String(state.api.model).trim(),
        };
    }
    return {
        baseUrl: String(state.api.baseUrl || 'http://127.0.0.1:7860').trim().replace(/\/+$/, ''),
        auth: String(state.api.auth || '').trim(),
        body,
    };
}

let pendingGenerateCallback = null;
let pendingModelsCallback = null;

window.__onAndroidGenerateResult = (payload) => {
    const cb = pendingGenerateCallback;
    pendingGenerateCallback = null;
    if (cb) cb(payload);
};

window.__onAndroidModelsResult = (payload) => {
    const cb = pendingModelsCallback;
    pendingModelsCallback = null;
    if (cb) cb(payload);
};

window.__onAndroidDbReady = () => {
    refreshDbStatus();
};

window.__onAndroidCsvImported = (res) => {
    refreshDbStatus();
    if (res?.ok) showToast(`已导入 Anima 校验表：${res.count} 条`);
    else showToast(res?.error || '导入 CSV 失败');
};

window.__onAndroidJsonImported = (res) => {
    if (!res?.ok) {
        if (res?.error) showToast(res.error);
        return;
    }
    handleImportedJson(res.kind, res.content);
};

window.__onAndroidSaveImageResult = (res) => {
    if (res?.ok) showToast('已保存到手机相册');
    else showToast(res?.error || '保存相册失败');
};

async function triggerGenerateImage() {
    if (generating) return;
    if (!$('posOutput').value.trim() && ($('cnInput').value.trim() || $('naturalEnInput').value.trim())) {
        runConversion();
    }
    let req;
    try { req = buildTxt2ImgPayload(); }
    catch (e) { return showToast(e.message); }

    generating = true;
    const started = Date.now();
    $('generateNowBtn').disabled = true;
    $('genStatusText').textContent = '正在请求 Nightmare Mobile 生图…';
    $('previewBox').innerHTML = '<span class="muted">生图中，请稍候…</span>';
    switchTab('generate');

    try {
        let res;
        if (bridge?.generateImage) {
            res = await new Promise((resolve) => {
                pendingGenerateCallback = resolve;
                bridge.generateImage(JSON.stringify(req));
            });
        } else {
            const authHeader = buildAuthHeader(req.auth);
            const resp = await fetch(`${req.baseUrl}/sdapi/v1/txt2img`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(authHeader ? { Authorization: authHeader } : {}) },
                body: JSON.stringify(req.body),
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 180)}`);
            const data = await resp.json();
            const img = Array.isArray(data?.images) ? data.images[0] : '';
            let seed = null;
            try { seed = JSON.parse(data?.info || '{}').seed ?? null; } catch { /* ignore */ }
            res = img ? { ok: true, imageBase64: img, seed } : { ok: false, error: '服务端未返回图片' };
        }

        if (!res?.ok || !res.imageBase64) throw new Error(res?.error || '生图失败');
        const elapsed = ((Date.now() - started) / 1000).toFixed(1);
        const dataUrl = res.imageBase64.startsWith('data:') ? res.imageBase64 : `data:image/png;base64,${res.imageBase64}`;
        showGeneratedImage(dataUrl, res.seed, elapsed);
        showToast(`生图完成（${elapsed}s）`);
    } catch (e) {
        $('genStatusText').textContent = '生图失败';
        $('previewBox').innerHTML = `<span class="muted" style="padding:12px;text-align:center;">${escapeHtml(e.message || String(e))}</span>`;
        showToast(e.message || '生图失败');
    } finally {
        generating = false;
        $('generateNowBtn').disabled = false;
    }
}

function showGeneratedImage(dataUrl, seed, elapsed = '') {
    currentImageDataUrl = dataUrl;
    currentSeed = seed;
    $('previewBox').innerHTML = '';
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'Generated Image';
    $('previewBox').append(img);
    $('saveGalleryBtn').classList.remove('hidden');
    if (elapsed) $('genStatusText').textContent = `完成 · ${elapsed}s`;

    if (seed !== null && seed !== undefined && seed !== '') {
        $('genSeedInfo').textContent = `Seed: ${seed}`;
        $('genMetaRow').classList.remove('hidden');
    } else {
        $('genMetaRow').classList.add('hidden');
    }

    if (!genHistory.some((h) => h.dataUrl === dataUrl)) {
        genHistory.unshift({ dataUrl, seed });
        if (genHistory.length > 8) genHistory.pop();
    }
    renderHistoryStrip();
}

function renderHistoryStrip() {
    const strip = $('historyStrip');
    if (genHistory.length <= 1) {
        strip.classList.add('hidden');
        return;
    }
    strip.classList.remove('hidden');
    strip.innerHTML = '';
    for (const item of genHistory) {
        const thumb = document.createElement('img');
        thumb.src = item.dataUrl;
        thumb.className = `history-thumb ${item.dataUrl === currentImageDataUrl ? 'active' : ''}`;
        thumb.onclick = () => showGeneratedImage(item.dataUrl, item.seed);
        strip.append(thumb);
    }
}

async function fetchModels() {
    const baseUrl = String(state.api.baseUrl || 'http://127.0.0.1:7860').trim().replace(/\/+$/, '');
    const auth = String(state.api.auth || '').trim();
    $('fetchModelsBtn').disabled = true;
    try {
        let res;
        if (bridge?.fetchModels) {
            res = await new Promise((resolve) => {
                pendingModelsCallback = resolve;
                bridge.fetchModels(JSON.stringify({ baseUrl, auth }));
            });
        } else {
            const authHeader = buildAuthHeader(auth);
            const resp = await fetch(`${baseUrl}/sdapi/v1/sd-models`, {
                headers: authHeader ? { Authorization: authHeader } : {},
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const list = await resp.json();
            res = { ok: true, models: (Array.isArray(list) ? list : []).map((m) => m.title || m.model_name || m.name || m).filter(Boolean) };
        }
        if (!res?.ok) throw new Error(res?.error || '读取模型列表失败');
        const sel = $('apiModelSelect');
        sel.innerHTML = '<option value="">（留空使用 Nightmare Mobile 当前模型）</option>';
        for (const m of res.models || []) {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m;
            sel.append(opt);
        }
        sel.classList.remove('hidden');
        showToast(`已拉取 ${(res.models || []).length} 个模型`);
    } catch (e) {
        showToast(e.message || '拉取模型失败');
    } finally {
        $('fetchModelsBtn').disabled = false;
    }
}

/* ==================== 自定义词典 ==================== */
function renderUserDict() {
    const list = $('userDictList');
    list.innerHTML = '';
    const entries = Object.entries(state.userDict);
    if (!entries.length) {
        list.innerHTML = '<div class="muted">暂无自定义词条</div>';
        return;
    }
    for (const [cn, val] of entries) {
        const group = Array.isArray(val) ? val[0] : '补充细节';
        const tag = Array.isArray(val) ? val[1] : String(val);
        const row = document.createElement('div');
        row.className = 'ud-row';
        const left = document.createElement('div');
        left.innerHTML = `<strong>${escapeHtml(cn)}</strong> <span class="badge">${escapeHtml(group)}</span><div class="mono muted">${escapeHtml(tag)}</div>`;
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'mini-btn danger';
        del.textContent = '删除';
        del.onclick = () => {
            delete state.userDict[cn];
            persistState(true);
            renderUserDict();
            if ($('cnInput').value.trim()) runConversion();
        };
        row.append(left, del);
        list.append(row);
    }
}

/* ==================== JSON 导入导出 ==================== */
function exportJson(filename, obj) {
    const text = JSON.stringify(obj, null, 2);
    if (bridge?.exportJson) {
        bridge.exportJson(filename, text);
        return;
    }
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    showToast(`已导出 ${filename}`);
}

function requestImportJson(kind) {
    if (bridge?.importJson) {
        bridge.importJson(kind);
        return;
    }
    const input = $('browserFileInput');
    input.accept = '.json,application/json';
    input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        handleImportedJson(kind, await file.text());
        input.value = '';
    };
    input.click();
}

function handleImportedJson(kind, content) {
    if (kind === 'presets') {
        importPresetsFromText(content);
        return;
    }
    let data;
    try { data = JSON.parse(content); }
    catch { return showToast('文件不是合法 JSON'); }
    if (kind === 'userDict') {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return showToast('自定义词典格式无效');
        let added = 0;
        for (const [cn, val] of Object.entries(data)) {
            if (!cn.trim()) continue;
            if (typeof val === 'string' || (Array.isArray(val) && val.length >= 2)) {
                state.userDict[cn.trim()] = val;
                added++;
            }
        }
        persistState(true);
        renderUserDict();
        showToast(`已导入 ${added} 条自定义词`);
    }
}

function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ==================== 事件绑定与初始化 ==================== */
function bindEvents() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchTab(btn.dataset.target));
    });

    $('cnInput').addEventListener('input', () => {
        $('inputCharCount').textContent = `${$('cnInput').value.length} 字`;
    });
    $('clearInputBtn').addEventListener('click', () => {
        $('cnInput').value = '';
        $('naturalEnInput').value = '';
        $('inputCharCount').textContent = '0 字';
        runConversion();
    });

    $('convertBtn').addEventListener('click', () => {
        runConversion();
        showToast('转换完成');
    });
    $('convertAndGenBtn').addEventListener('click', () => {
        runConversion();
        triggerGenerateImage();
    });
    $('quickGenTopBtn').addEventListener('click', () => triggerGenerateImage());

    $('quickPresetSelect').addEventListener('change', (e) => {
        state.activePresetId = e.target.value;
        persistState();
        renderPresetList();
        fillPresetEditor();
        runConversion();
    });
    $('quickRandomBtn').addEventListener('click', () => {
        runConversion({ randomize: true });
        const p = state.presets.find((x) => x.id === state.activePresetId);
        if (p) showToast(`已抽中：${p.name}`);
    });

    $('toggleArtistPreset').addEventListener('change', (e) => {
        state.enableArtistPreset = e.target.checked;
        persistState();
        runConversion();
    });
    $('togglePermPrefix').addEventListener('change', (e) => {
        state.permanent.enablePrefix = e.target.checked;
        $('permEnablePrefix').checked = e.target.checked;
        persistState();
        runConversion();
    });
    $('togglePermSuffix').addEventListener('change', (e) => {
        state.permanent.enableSuffix = e.target.checked;
        $('permEnableSuffix').checked = e.target.checked;
        persistState();
        runConversion();
    });
    $('togglePermNegative').addEventListener('change', (e) => {
        state.permanent.enableNegative = e.target.checked;
        $('permEnableNegative').checked = e.target.checked;
        persistState();
        runConversion();
    });

    $('posOutput').addEventListener('input', updateOutputStats);
    $('negOutput').addEventListener('input', updateOutputStats);
    $('copyPosBtn').addEventListener('click', () => copyText($('posOutput').value, '正面提示词'));
    $('copyNegBtn').addEventListener('click', () => copyText($('negOutput').value, '负面提示词'));

    $('toggleGroupsBtn').addEventListener('click', () => {
        groupsExpanded = !groupsExpanded;
        $('groupsContainer').classList.toggle('hidden', !groupsExpanded);
        $('toggleGroupsBtn').textContent = groupsExpanded ? '收起' : '展开';
    });
    $('toggleMissDetailBtn').addEventListener('click', () => {
        missExpanded = !missExpanded;
        $('missList').classList.toggle('hidden', !missExpanded);
        $('toggleMissDetailBtn').textContent = missExpanded ? '收起' : '展开';
    });

    // 常驻提示词
    const bindPerm = (id, key, isCheck = false) => {
        $(id).addEventListener(isCheck ? 'change' : 'input', (e) => {
            state.permanent[key] = isCheck ? e.target.checked : e.target.value;
            syncPermanentInputs();
            persistState();
        });
    };
    bindPerm('permEnablePrefix', 'enablePrefix', true);
    bindPerm('permEnableSuffix', 'enableSuffix', true);
    bindPerm('permEnableNegative', 'enableNegative', true);
    bindPerm('permPrefixInput', 'prefix');
    bindPerm('permSuffixInput', 'suffix');
    bindPerm('permNegativeInput', 'negative');

    $('resetPermBtn').addEventListener('click', () => {
        state.permanent = { ...DEFAULT_PERMANENT };
        syncPermanentInputs();
        persistState(true);
        showToast('已恢复 Anima 默认常驻词');
    });

    // 画师串 CRUD
    $('randomPresetToggle').addEventListener('change', (e) => {
        state.randomPreset = e.target.checked;
        persistState();
    });

    $('addPresetBtn').addEventListener('click', () => {
        const id = `preset-${Date.now()}`;
        const defaultGroup = presetModelFilter === 'all' ? 'anima' : presetModelFilter;
        state.presets.push({ id, name: `新画师串 ${state.presets.length + 1}`, group: defaultGroup, prefix: '', suffix: '', negative: '' });
        state.activePresetId = id;
        persistState(true);
        renderPresetModelTabs();
        renderQuickPresetSelect();
        renderPresetList();
        fillPresetEditor();
        $('presetNameInput').focus();
    });
    $('dupPresetBtn').addEventListener('click', () => {
        const cur = state.presets.find((p) => p.id === state.activePresetId);
        if (!cur) return;
        const id = `preset-${Date.now()}`;
        state.presets.push({ ...cur, id, name: `${cur.name} 副本` });
        state.activePresetId = id;
        persistState(true);
        renderPresetModelTabs();
        renderQuickPresetSelect();
        renderPresetList();
        fillPresetEditor();
        showToast('已复制当前画师串');
    });
    $('delPresetBtn').addEventListener('click', () => {
        if (state.presets.length <= 1) return showToast('至少保留一套画师串');
        state.presets = state.presets.filter((p) => p.id !== state.activePresetId);
        state.activePresetId = state.presets[0].id;
        persistState(true);
        renderPresetModelTabs();
        renderQuickPresetSelect();
        renderPresetList();
        fillPresetEditor();
        showToast('已删除');
    });

    const bindPresetField = (id, key) => {
        $(id).addEventListener('input', (e) => {
            const cur = state.presets.find((p) => p.id === state.activePresetId);
            if (!cur) return;
            cur[key] = e.target.value;
            persistState();
            renderQuickPresetSelect();
            renderPresetList();
        });
    };
    bindPresetField('presetNameInput', 'name');
    bindPresetField('presetPrefixInput', 'prefix');
    bindPresetField('presetSuffixInput', 'suffix');
    bindPresetField('presetNegativeInput', 'negative');

    $('presetGroupSelect').addEventListener('change', (e) => {
        const cur = state.presets.find((p) => p.id === state.activePresetId);
        if (!cur) return;
        cur.group = e.target.value;
        persistState(true);
        renderPresetModelTabs();
        renderQuickPresetSelect();
        renderPresetList();
    });

    // 画师串剪贴板互导
    $('clipCopyOnePresetBtn').addEventListener('click', () => {
        const cur = state.presets.find((p) => p.id === state.activePresetId);
        if (!cur) return;
        const obj = { [cur.name]: { prefix: cur.prefix, suffix: cur.suffix, negative: cur.negative, group: inferPresetModelGroup(cur) } };
        copyText(JSON.stringify(obj, null, 2), `画师串「${cur.name}」`);
    });
    $('clipCopyAllPresetsBtn').addEventListener('click', () => {
        const map = {};
        for (const p of state.presets) {
            map[p.name] = { prefix: p.prefix, suffix: p.suffix, negative: p.negative, group: inferPresetModelGroup(p) };
        }
        copyText(JSON.stringify(map, null, 2), `全部 ${state.presets.length} 套画师串`);
    });
    $('clipImportPresetsToggleBtn').addEventListener('click', () => {
        $('presetClipPanel').classList.toggle('hidden');
        if (!$('presetClipPanel').classList.contains('hidden')) $('presetClipInput').focus();
    });
    $('closePresetClipBtn').addEventListener('click', () => $('presetClipPanel').classList.add('hidden'));
    $('readPresetClipBtn').addEventListener('click', async () => {
        const txt = await readClipboardText();
        if (!txt) return showToast('剪贴板为空或无法读取，请手动粘贴');
        $('presetClipInput').value = txt;
        showToast('已读取剪贴板');
    });
    $('confirmPresetClipBtn').addEventListener('click', () => {
        importPresetsFromText($('presetClipInput').value);
        $('presetClipInput').value = '';
        $('presetClipPanel').classList.add('hidden');
    });

    // LoRA 触发词管理与剪贴板互导
    $('toggleLoraManageBtn').addEventListener('click', () => {
        const hidden = $('loraManagePanel').classList.toggle('hidden');
        $('toggleLoraManageBtn').textContent = hidden ? '添加 / 管理 LoRA 触发词 ▾' : '收起 LoRA 管理 ▴';
    });
    $('toggleExtraJsonBtn').addEventListener('click', () => {
        const hidden = $('extraJsonPanel').classList.toggle('hidden');
        $('toggleExtraJsonBtn').textContent = hidden ? '高级额外参数（JSON，可选）▾' : '收起高级额外参数 ▴';
    });
    $('addLoraBtn').addEventListener('click', () => {
        const name = $('loraNameInput').value.trim();
        const trigger = $('loraTriggerInput').value.trim();
        const loraTag = $('loraTagInput').value.trim();
        const position = $('loraPosSelect').value === 'suffix' ? 'suffix' : 'prefix';
        if (!name || (!trigger && !loraTag)) return showToast('请填写 LoRA 名称和触发词');
        state.loras.push({ id: `lora-${Date.now()}`, name, trigger, loraTag, position, enabled: true });
        $('loraNameInput').value = '';
        $('loraTriggerInput').value = '';
        $('loraTagInput').value = '';
        persistState(true);
        renderLoras();
        runConversion();
        showToast(`已添加并激活 LoRA「${name}」`);
    });
    $('clipCopyLorasBtn').addEventListener('click', () => {
        copyText(JSON.stringify(state.loras, null, 2), `${state.loras.length} 条 LoRA`);
    });
    $('clipImportLorasToggleBtn').addEventListener('click', () => {
        $('loraClipPanel').classList.toggle('hidden');
        if (!$('loraClipPanel').classList.contains('hidden')) $('loraClipInput').focus();
    });
    $('closeLoraClipBtn').addEventListener('click', () => $('loraClipPanel').classList.add('hidden'));
    $('readLoraClipBtn').addEventListener('click', async () => {
        const txt = await readClipboardText();
        if (!txt) return showToast('剪贴板为空或无法读取，请手动粘贴');
        $('loraClipInput').value = txt;
        showToast('已读取剪贴板');
    });
    $('confirmLoraClipBtn').addEventListener('click', () => {
        importLorasFromText($('loraClipInput').value);
        $('loraClipInput').value = '';
        $('loraClipPanel').classList.add('hidden');
    });

    $('exportPresetsBtn').addEventListener('click', () => exportJson('anima-artist-presets.json', state.presets));
    $('importPresetsBtn').addEventListener('click', () => requestImportJson('presets'));

    // 生图配置
    const bindApiField = (id, key, num = false) => {
        $(id).addEventListener(num ? 'change' : 'input', (e) => {
            state.api[key] = num ? Number(e.target.value) : e.target.value;
            highlightSizeChip();
            persistState();
        });
    };
    bindApiField('apiBaseInput', 'baseUrl');
    bindApiField('apiAuthInput', 'auth');
    bindApiField('apiModelInput', 'model');
    bindApiField('apiWidthInput', 'width', true);
    bindApiField('apiHeightInput', 'height', true);
    bindApiField('apiStepsInput', 'steps', true);
    bindApiField('apiCfgInput', 'cfgScale', true);
    bindApiField('apiSamplerInput', 'samplerName');
    bindApiField('apiSeedInput', 'seed', true);
    bindApiField('apiExtraJsonInput', 'extraJson');

    $('apiModelSelect').addEventListener('change', (e) => {
        state.api.model = e.target.value;
        $('apiModelInput').value = e.target.value;
        persistState();
    });

    document.querySelectorAll('.size-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
            const [w, h] = btn.dataset.size.split('x').map(Number);
            state.api.width = w;
            state.api.height = h;
            $('apiWidthInput').value = w;
            $('apiHeightInput').value = h;
            highlightSizeChip();
            persistState();
        });
    });

    $('fetchModelsBtn').addEventListener('click', fetchModels);
    $('generateNowBtn').addEventListener('click', triggerGenerateImage);
    $('saveGalleryBtn').addEventListener('click', () => {
        if (!currentImageDataUrl) return;
        const filename = `anima_${Date.now()}.png`;
        if (bridge?.saveImageToGallery) {
            bridge.saveImageToGallery(currentImageDataUrl, filename);
        } else {
            const a = document.createElement('a');
            a.href = currentImageDataUrl;
            a.download = filename;
            a.click();
        }
    });
    $('lockSeedBtn').addEventListener('click', () => {
        if (currentSeed === null || currentSeed === undefined) return;
        state.api.seed = Number(currentSeed);
        $('apiSeedInput').value = state.api.seed;
        persistState();
        showToast(`已锁定种子 ${currentSeed}`);
    });

    // 词库
    $('dictUseExtToggle').checked = state.dictSettings.useExt;
    $('dictAllowUnverifiedToggle').checked = state.dictSettings.allowUnverifiedExt;
    $('dictUseExtToggle').addEventListener('change', (e) => {
        state.dictSettings.useExt = e.target.checked;
        persistState();
        refreshDbStatus();
    });
    $('dictAllowUnverifiedToggle').addEventListener('change', (e) => {
        state.dictSettings.allowUnverifiedExt = e.target.checked;
        persistState();
        refreshDbStatus();
    });

    $('importCsvBtn').addEventListener('click', () => {
        if (bridge?.pickCsvFile) bridge.pickCsvFile();
        else showToast('请在手机 APK 中导入 Anima-preview.csv');
    });
    $('clearCsvBtn').addEventListener('click', () => {
        if (bridge?.clearCsvFile) {
            bridge.clearCsvFile();
            refreshDbStatus();
            showToast('已清除 Anima 校验表');
        }
    });

    $('addUserDictBtn').addEventListener('click', () => {
        const cn = $('udCnInput').value.trim();
        const group = $('udGroupSelect').value;
        const tag = $('udTagInput').value.trim();
        if (!cn || !tag) return showToast('请填写中文词和英文 tag');
        state.userDict[cn] = [group, tag];
        $('udCnInput').value = '';
        $('udTagInput').value = '';
        persistState(true);
        renderUserDict();
        showToast(`已添加：${cn} → ${tag}`);
    });
    $('exportUserDictBtn').addEventListener('click', () => exportJson('user_dict.json', state.userDict));
    $('importUserDictBtn').addEventListener('click', () => requestImportJson('userDict'));
}

function init() {
    $('cnInput').value = state.lastInput;
    $('naturalEnInput').value = state.lastNaturalEn;
    $('inputCharCount').textContent = `${state.lastInput.length} 字`;

    syncPermanentInputs();
    renderPresetModelTabs();
    renderQuickPresetSelect();
    renderPresetList();
    fillPresetEditor();
    renderLoras();
    syncApiInputs();
    renderUserDict();
    bindEvents();
    refreshDbStatus();

    // 默认填充初始正负面提示词
    runConversion();
}

init();
