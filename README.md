# 小说整本下载器 (Novel to TXT) — PC + 手机三端一体

同一套解析、编码自适应（UTF-8 / GBK / GB18030）与广告清洗核心，现在同时提供三种形态，覆盖 **DSH / DSH-GO、手机浏览器油猴脚本、PC 浏览器扩展**。

---

## 形态 1：DSH 插件（单个地址一键安装，自带工具 + Skill + Web 控制台）

在任意一台 **DeepSeek Harness (DSH)** 中，只需要直接告诉它下面这个仓库地址即可安装并自动激活（无需先 `git clone`，无需手工配置 `skill` 软链接）：

```text
安装这个 DSH 插件：https://github.com/yanlingji8/novel-to-txt
```

> 说明：仓库根目录即为标准自包含 DSH Bundle（`@yanlingji8/novel-to-txt`），插件激活时会自动：
> 1. 注册 `download_novel_txt` 工具；
> 2. 内置注册 `novel-to-txt` Skill；
> 3. 挂载 `/novel-downloader` 手机/电脑通用网页控制台。
>
> 如果目标机器因网络无法直连 GitHub，也可以在 GitHub Releases（或本地 `npm pack`）生成 `.tgz` 包后，把 `.tgz` 的链接或本地绝对路径直接交给 DSH 安装。

- **在手机 DSH-GO 里怎么用**：
  1. 手机浏览器看到小说，复制当前网址（目录页或任意一章）。
  2. 打开手机 **DSH-GO**，新开一个会话（老会话的工具表是锁定的，新会话才会加载新工具），发一句：
     `把这本小说下载成 TXT：<粘贴网址>`
  3. PC 端 DSH 会调用 `download_novel_txt` 自动抓全本、去广告、保存为 `.txt`（默认在 `~/Downloads/Novels/`），再用 `present` 推给你；你在 DSH-GO 里点文件卡片就能直接下载到手机，用本地阅读器打开。
- **电脑端网页控制台**：浏览器打开 `http://127.0.0.1:51913/novel-downloader`，可直接粘贴网址抓取、看书库并下载。

---

## 形态 2：手机/电脑通用单文件油猴脚本（脱离电脑也能在手机浏览器直抓）
- 脚本路径：[userscript/novel-to-txt.user.js](<userscript/novel-to-txt.user.js>)（改过 `lib/` 源码后可跑 `node scripts/build-userscript.mjs` 重新打包）
- **手机端怎么装**：
  - Android：装 **Edge（支持扩展）/ Firefox / 狐猴浏览器（Lemur）+ Tampermonkey**，或原生支持脚本的 **Via / X浏览器 / 雨见**，导入 `novel-to-txt.user.js` 启用即可。
  - iOS Safari：装 **Userscripts** 或 **Stay** 扩展导入即可。
- **怎么用**：
  - 在手机浏览器打开任意小说目录页或阅读页，右下角会出现蓝色 **「下TXT」** 悬浮按钮，点击 → **「整本抓取并保存 TXT」**，抓完直接保存到手机本地下载目录，导入阅读器即可。

---

## 形态 3：PC Chrome / Edge 浏览器扩展
- 扩展目录：`novel-downloader/`（含 `manifest.json`，Chrome/Edge 会自动忽略插件用 `package.json`）
- 安装方法：
  1. Edge 打开 `edge://extensions/`（Chrome 打开 `chrome://extensions/`）。
  2. 打开右上角 **「开发人员模式」**。
  3. 点击 **「加载解压缩的扩展」**，选中仓库根目录。
  4. 在小说网页点击工具栏插件图标即可一键整本下载为 `.txt`。

---

## 本地开发与打包（维护者）
- 运行全部测试：`npm test`
- 修改 `lib/` 后同步油猴脚本：`npm run build:userscript`
- 打出自包含 `.tgz` 安装包（供离线或镜像分发）：`npm pack`

---

## 核心能力与局限
- **智能入口**：支持目录页直接抓全本（含分页目录翻页）、也支持阅读页反查「目录」、无目录时沿「下一章」顺序抓到底。
- **自动防乱码与去广告**：自动识别 `UTF-8` / `GBK` / `GB18030` / `Big5`；过滤 `<script>`、广告块、「请记住本站域名」「本章完」等杂讯；支持章内分页（「下一页」）自动拼接。
- **局限说明**：针对纯免费 HTML 网页小说；如果是**加密字体反爬**、**Canvas 绘图渲染正文**或**未购买的付费 VIP 章节**，无法直接抓出纯文本。
