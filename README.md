# Anima 提示词助手（Android 版）

基于 [laziji1201/anima-prompt-tool](https://github.com/laziji1201/anima-prompt-tool) 移植并扩展的离线 Android App，专为手机端配合 **Nightmare Mobile + WAI Anima v1 Turbo** 等 Anima 模型生图设计。

## 核心功能

1. **完全离线中文 → Anima Danbooru Tag 转换**
   - 内置 331 条手工精选核心词典 + 33.4 万条离线 SQLite 扩展词库（首次启动自动解压到本地）。
   - 按「动作姿势 / 场景背景 / 补充细节」三分类展示，显示「未消化原文比例」并支持一键添加自定义词典（`user_dict`）。
   - 支持手机端直接导入 `Anima-preview.csv`（GPL-3.0，需用户自备）开启官方校验过滤，也可手动开启未校验扩展词库开关。
   - 预留英文自然语言补充栏，契合 Anima 的 `Danbooru tag + 英文短句` 混写优势。
2. **多套画师串预设 + 常驻正面 / 负面提示词**
   - 全局常驻前置正面、后置正面与常驻负面提示词（各自支持一键开关）。
   - 多套画师串预设管理：新建、复制、编辑、删除、随机抽取、JSON 导入导出。
   - 最终正/负面自动去重拼接，支持一键复制。
3. **直连 Nightmare Mobile / SD WebUI 本地 API 生图**
   - 原生 Android HTTP 请求直连 `http://127.0.0.1`，无浏览器跨域限制。
   - 认证栏智能识别：不含 `:` 发送 `Authorization: Bearer <token>`（适配 Nightmare Mobile），含 `:` 发送 `Basic` 认证，留空不发。
   - 默认参数适配 **WAI Anima v1 Turbo**（1024×1024、8 步、CFG 2.0、Euler a），支持拉取模型列表、锁定种子、预览最近生成记录、一键保存至手机相册。

## 下载安装

在 GitHub 仓库的 [Releases](../../releases) 页面下载最新的 `AnimaPrompt-release.apk` 直接安装到 Android 手机（Android 8.0+）。

## 致谢

- [laziji1201/anima-prompt-tool](https://github.com/laziji1201/anima-prompt-tool)（MIT）
- [ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table](https://github.com/ffdkj/ffdkj-Danbooru_Tag-Chinese-English-Translation-Table)（MIT）
