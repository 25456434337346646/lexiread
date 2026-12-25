# 词阅 · LexiRead

一款面向手机与桌面浏览器的**极简多格式沉浸式背词阅读器**（Web + Android Capacitor App）。

导入任意中文电子书或文档，系统自动按中国考研英语大纲（全量 4,800 词，支持「打基础 / 去中高考核心 / 冲刺高阶」三档切换）与你的真实词汇掌握度，将英文单词自然融入中文语境。读小说、读资料的同时完成语境记词、英/美双口音点播与艾宾浩斯间隔复现。

---

## 核心特性

### 1. 多格式导入与智能目录识别
- **EPUB3 / EPUB2**：完整解析 `nav.xhtml` 与 `toc.ncx` 多级目录树，自动按 `#锚点` 将单文件多篇合集（如 50 篇打包的章节文件）拆分为独立章节并保留卷/分组吸顶标题。
- **TXT**：自动检测编码（`UTF-8 / UTF-16 / GB18030 / GBK` 防乱码）；内置中英文常见章回识别，支持**实时预览的自定义正则表达式分章**与**按字数自然段边界智能切片**。
- **Markdown (`.md`) / Word (`.docx`) / HTML (`.html`) / 粘贴文本**：自动识别标题层级构建目录并清洗格式杂项。
- **PDF 双轨解析**：
  - **文字版 PDF**：基于 `pdf.js` 本地离线提取文字与书签目录，自动合并断行并去除页码页眉。
  - **扫描版 / 复杂排版 PDF**：自动检测无文字层并一键切换 **MinerU v4 云端高精度 OCR**（超过 180 页自动分卷上传、实时进度轮询、自动转章节入库）。

### 2. 沉浸背词与可控节奏
- **三态一键切换**：阅读页顶部随时切换「**替换**（英文直接替中文）/ **双语**（中文（英文））/ **纯中文**」。
- **保留已有 + 增量加词**：哪怕某章已经识别过，觉得词量不够可随时点「`+ 加词`」，选择 `+5 / +10 / +15 / +20` 或自定义词数（3–40 词），**原样保留已有词卡**，仅在剩余正文里继续增补不重复的新词。
- **艾宾浩斯间隔复现（SRS）**：自动按 `2 / 5 / 12` 章间隔调度生词与未掌握词自然复现；标为「已掌握」后自动退回纯中文。
- **英 / 美真人发音（仅点播不扰民）**：点词弹出底部词卡（含音标、大纲释义、语境助记、词根词源、易混辨析与真题例句），点击「英 / 美」按钮才播报，并通过 `Cache API` 自动离线缓存发音。
- **全离线词典 + Wi-Fi 预标**：内置 4,800 考研词库离线 JSON，支持 Wi-Fi 环境下「一键预标接下来 10 章」离线畅读。

### 3. 完整电子书阅读体验
- **四款护眼纸面主题**：暖纸 / 素白 / 护眼绿 / 暗墨，配合宋体 / 黑体 / 楷体、字号、行距、页边距精调。
- **单手点击上下边缘翻屏**、底部章节进度滑块、**书签收藏**、**全书正文检索直达段落**、每日阅读时长与连续打卡统计。
- **中英双语 Markdown 导出**与学习进度 JSON 导入/导出备份（导出自动脱敏，不含 API 密钥）。
- **双协议模型自由配置**：兼容 OpenAI `Responses API` 与 `Chat Completions API`（OpenAI / DeepSeek / 硅基流动 / OpenRouter / Gemini 中转 / Ollama 等），内置一键连通性测试。

---

## 快速开始

### 环境要求
- Node.js 20+
- 如需打包 Android APK：JDK 21 + Android SDK

### 1. 安装依赖并启动 Web 版
```bash
npm install
cp .env.example .env.local   # 可选：预填本地默认 API 配置（已加入 .gitignore）
npm run dev
```
启动后访问 `http://localhost:5178/`（同一局域网手机也可直接访问）。所有 API 地址、模型与 Key 均可在 App 右上角「设置」中随时修改，无需写入代码。

### 2. 打包 Android APK
```bash
npm run build
npx cap sync android
cd android
./gradlew assembleDebug      # 或配置 android/keystore.properties 后运行 assembleRelease
```

签名配置模板（请创建本地文件 `android/keystore.properties`，勿提交到仓库）：
```properties
storeFile=your-release.keystore
storePassword=your-store-password
keyAlias=your-alias
keyPassword=your-key-password
```

---

## 示例测试书籍（`examples/`）

仓库 `examples/` 目录附带了多格式示例文件，可直接导入体验：
- `examples/怎么办_青年难题1000解_上下册合集.epub`：用于演示多级分组目录与单文件多篇锚点自动拆章（共 901 章）。
- `examples/示例_TXT自定义正则测试.txt`：用于演示自定义正则表达式分章与实时目录预览。
- `examples/示例_Markdown阅读笔记.md`：用于演示 Markdown 分组目录解析。

> 示例电子书仅用于阅读器排版与多格式解析演示，如涉及版权问题请提交 Issue 告知，将第一时间移除。

---

## 隐私与安全说明
- 本项目完全运行在本地设备（IndexedDB + Cache API），无自建后端服务器，不收集任何阅读记录或个人数据。
- API Key 与 MinerU Token 仅保存在用户浏览器/手机本地存储中；导出学习进度备份时自动剔除所有密钥字段。

## License
MIT
