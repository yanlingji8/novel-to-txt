# Novel to TXT Extension (`novel-downloader`)

## 项目结构
- `manifest.json` — Chrome/Edge Manifest V3 扩展清单
- `background.js` — Service Worker，负责维护下载队列、并发控制、断点续传状态（`chrome.storage.local`）、以及基于 `chrome.offscreen` 或下载 URL 触发 `.txt` 文件保存
- `content.js` — 注入页面，自动识别目录页/阅读页、章节列表、分页目录、正文容器与章节翻页结构（通用启发式 + 可扩展站点规则）
- `popup.html` / `popup.js` / `popup.css` — 扩展弹窗 UI：检测当前页面小说信息、控制开始/暂停/继续/取消、并发/间隔/清洗选项、站点自定义选择器覆写、导出 TXT
- `lib/extractor.js` — 纯 JS 核心解析与清洗引擎（同时在页面 DOM 和单元测试中复用）：目录识别、正文章节抽取（Readability 风格文本密度启发式）、乱码/广告噪声过滤、章内分页（`下一页`）识别
- `lib/txt-builder.js` — 纯 JS TXT 格式化组装器：UTF-8 输出、书名/作者头、章节排序去重、缺失章节占位、阅读器兼容章节标题规范化
- `lib/html-dom.js` / `lib/node-crawler.js` — 无依赖纯 JS HTML 解析器与 Node 端全本抓取引擎
- `package.json` / `cordis.patch.yml` — 仓库根目录自包含 DSH Bundle 清单（`@yanlingji8/novel-to-txt`），支持用 GitHub URL / `.tgz` 直接安装
- `dsh-bundle/` — DSH 插件实现（`index.js` 注册 `download_novel_txt` 工具、`novel-to-txt` Skill 与 `/novel-downloader` Web 控制台；另保留兼容本地子目录挂载的元数据）
- `scripts/build-userscript.mjs` / `userscript/novel-to-txt.user.js` — 从 `lib/` 单源生成手机/PC 通用的单文件油猴/Via 脚本
- `icons/` — 16/48/128 PNG 图标
- `tests/` — Node.js 自动化测试（覆盖核心解析、清洗、目录识别、TXT 组装、Node 端整本模拟抓取）

## 开发与校验约定
- 纯原生 ES Module / Manifest V3 JavaScript，无第三方 npm 运行时依赖
- 改动 `lib/` 后须重新运行 `node scripts/build-userscript.mjs` 同步生成 `userscript/novel-to-txt.user.js`
- 任何代码改动后必须运行 `tests/` 下的所有 Node 测试验证通过
