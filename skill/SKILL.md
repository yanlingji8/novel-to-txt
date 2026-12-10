---
name: novel-to-txt
description: 将网页小说（目录页或任意阅读页/连载帖）整本抓取、清洗广告并保存为本地 UTF-8 TXT 文件。当用户发送小说网址并要求下载、转成 TXT、离线阅读，或在 DSH-GO 手机端发链接求抓小说时使用。
---

# 小说整本下载为 TXT (novel-to-txt)

## 核心原则（不要自己重造解析脚本）
本机已安装启用 `@local/novel-downloader` 插件（提供 `download_novel_txt` 工具）与配套脚本，**优先直接调用工具**，不要临时写一套脆弱的爬虫。

## 执行步骤

1. **检查工具是否可用**：
   - 优先调用 `download_novel_txt` 工具：
     - `url`: 用户提供的完整 `http://` 或 `https://` 小说网址（目录页或任意章节页均可）
     - `outputDir`: 如在特定工作区或用户指定目录可传入；否则不传（默认保存到 `~/Downloads/Novels/`）
     - 可选参数：`title`、`author`、`tocSelector`、`contentSelector`、`concurrency`（默认 3）、`delayMs`（默认 200）、`withBom`
2. **如果当前会话未加载 `download_novel_txt` 工具**（极端情况 / 旧会话）：
   - 直接用命令行调用本仓库根目录下的同一套 Node 引擎脚本（相对本 `SKILL.md` 上一级即项目根）：
     ```bash
     node "<skill-dir>/../scripts/cli.mjs" "<URL>"
     ```
     （该脚本同样调用 `lib/node-crawler.js`，支持 `--out <dir>`、`--title`、`--author`、`--toc`、`--content`、`--bom`）
3. **返回文件给手机 / 桌面用户**：
   - 抓取成功后，拿到返回的 `filePath`，立即调用 `present` 工具（`files: [{ path: filePath, description: ... }]`），这样无论用户在桌面端还是手机 **DSH-GO**，都可以直接点文件卡片把 `.txt` 下载到设备本地并导入阅读器。
4. **异常处理与网络受限提示**：
   - 若报错 `UND_ERR_CONNECT_TIMEOUT` / `HTTP 403` / 被墙或需要登录态：先如实告知用户是网络出口不可达还是目标站反爬/需登录；若本机无法访问但用户手机浏览器能直接打开该网页，建议用户使用配套的浏览器端方案（仓库内 `userscript/novel-to-txt.user.js`）或在手机把网页源码/内容复制进来。
   - 若抓出正文有残余广告或抓错容器：根据页面结构传入 `tocSelector` / `contentSelector` 参数重跑即可。
