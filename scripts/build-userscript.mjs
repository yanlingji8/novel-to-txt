/**
 * Pure Node.js build script to generate the standalone Tampermonkey/Via UserScript
 * (`userscript/novel-to-txt.user.js`) directly from lib/extractor.js, lib/charset.js,
 * and lib/txt-builder.js so there is a single source of truth across Chrome Extension,
 * Mobile UserScript, and DSH Host Plugin.
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");

function stripModuleSyntax(code) {
	return code
		.replace(/^import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
		.replace(/^export\s+(?=(?:const|let|var|function|async\s+function|class)\b)/gm, "");
}

const header = `// ==UserScript==
// @name         小说整本下载器 (Novel to TXT)
// @namespace    https://github.com/local/novel-downloader
// @version      1.1.0
// @description  手机(Via/狐猴/Edge/Firefox+油猴)与电脑浏览器通用：打开任意小说/论坛连载页，一键整本抓包清洗并下载为干净的 UTF-8 TXT 文件。
// @author       novel-downloader
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
\t"use strict";
\tif (window.top !== window.self) return;
`;

const footer = `
	const STORAGE_RULE_PREFIX = "novel_txt_rule_";

	function getSiteRule() {
		try {
			if (typeof GM_getValue === "function") {
				return GM_getValue(STORAGE_RULE_PREFIX + location.origin, {}) || {};
			}
			return JSON.parse(localStorage.getItem(STORAGE_RULE_PREFIX + location.origin) || "{}");
		} catch {
			return {};
		}
	}

	function saveSiteRule(rule) {
		try {
			if (typeof GM_setValue === "function") {
				GM_setValue(STORAGE_RULE_PREFIX + location.origin, rule);
			} else {
				localStorage.setItem(STORAGE_RULE_PREFIX + location.origin, JSON.stringify(rule));
			}
		} catch {}
	}

	function fetchHtmlCrossCompat(url, retries = 2) {
		return new Promise((resolve, reject) => {
			let attempt = 0;
			const run = () => {
				if (typeof GM_xmlhttpRequest === "function") {
					GM_xmlhttpRequest({
						method: "GET",
						url,
						responseType: "arraybuffer",
						timeout: 20000,
						onload(res) {
							if (res.status >= 200 && res.status < 400) {
								const ctMatch = (res.responseHeaders || "").match(/content-type:\\s*([^\\r\\n]+)/i);
								resolve(decodeHtmlBuffer(res.response, ctMatch ? ctMatch[1] : ""));
							} else if (attempt < retries) {
								attempt++;
								setTimeout(run, 500 * attempt);
							} else {
								reject(new Error("HTTP " + res.status));
							}
						},
						onerror() {
							if (attempt < retries) {
								attempt++;
								setTimeout(run, 500 * attempt);
							} else {
								reject(new Error("网络请求失败"));
							}
						},
						ontimeout() {
							if (attempt < retries) {
								attempt++;
								setTimeout(run, 500 * attempt);
							} else {
								reject(new Error("请求超时"));
							}
						},
					});
				} else {
					fetch(url, { credentials: "include" })
						.then(async (r) => {
							if (!r.ok) throw new Error("HTTP " + r.status);
							const buf = await r.arrayBuffer();
							resolve(decodeHtmlBuffer(buf, r.headers.get("content-type") || ""));
						})
						.catch((err) => {
							if (attempt < retries) {
								attempt++;
								setTimeout(run, 500 * attempt);
							} else {
								reject(err);
							}
						});
				}
			};
			run();
		});
	}

	function parseHtmlString(html, url) {
		const doc = new DOMParser().parseFromString(html, "text/html");
		const base = doc.createElement("base");
		base.href = url;
		doc.head && doc.head.prepend(base);
		return doc;
	}

	function sleep(ms) {
		return new Promise((r) => setTimeout(r, ms));
	}

	function triggerTxtDownload(filename, content, withBom) {
		const blob = new Blob([(withBom ? "\\uFEFF" : "") + content], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = filename;
		a.style.display = "none";
		document.body.appendChild(a);
		a.click();
		setTimeout(() => {
			a.remove();
			URL.revokeObjectURL(url);
		}, 15000);
	}

	function forceOpenPanel() {
		const r = getSiteRule();
		const freshCtx = detectPageContext(document, location.href, r);
		mountUi(freshCtx);
		const panel = document.getElementById("ntx-panel");
		if (panel) panel.style.display = "block";
	}

	function mountUi(initialCtx) {
		if (document.getElementById("ntx-fab")) return;

		const style = document.createElement("style");
		style.textContent = \`
			#ntx-fab {
				position: fixed; right: 14px; bottom: 72px; z-index: 2147483646;
				background: #1d4ed8; color: #fff; border: none; border-radius: 999px;
				padding: 10px 14px; font-size: 13px; font-weight: 600;
				box-shadow: 0 4px 14px rgba(0,0,0,0.28); cursor: pointer;
				font-family: system-ui, -apple-system, sans-serif;
			}
			#ntx-panel {
				position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
				width: min(92vw, 380px); max-height: 85vh; overflow-y: auto;
				background: #fff; color: #0f172a; border-radius: 14px; padding: 14px;
				box-shadow: 0 12px 40px rgba(0,0,0,0.35); z-index: 2147483647;
				font-family: system-ui, -apple-system, sans-serif; font-size: 13px;
				display: none; box-sizing: border-box;
			}
			#ntx-panel * { box-sizing: border-box; }
			#ntx-panel h3 { margin: 0 0 10px; font-size: 15px; display: flex; justify-content: space-between; align-items: center; }
			#ntx-panel label { display: block; margin: 6px 0; font-size: 12px; color: #334155; }
			#ntx-panel input[type="text"], #ntx-panel input[type="number"] {
				width: 100%; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; margin-top: 2px;
			}
			#ntx-panel .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
			#ntx-panel .btn {
				width: 100%; padding: 9px 12px; border: none; border-radius: 8px;
				font-size: 13px; font-weight: 600; cursor: pointer; margin-top: 8px;
			}
			#ntx-panel .btn-primary { background: #1d4ed8; color: #fff; }
			#ntx-panel .btn-sec { background: #e2e8f0; color: #1e293b; }
			#ntx-panel .status { margin-top: 8px; font-size: 12px; color: #0369a1; word-break: break-all; }
		\`;
		document.head.appendChild(style);

		const fab = document.createElement("button");
		fab.id = "ntx-fab";
		fab.textContent = "下TXT";
		document.body.appendChild(fab);

		const panel = document.createElement("div");
		panel.id = "ntx-panel";
		panel.innerHTML = \`
			<h3><span>小说整本下载器</span><button id="ntx-close" style="border:none;background:none;font-size:18px;cursor:pointer;">✕</button></h3>
			<label>书名<input id="ntx-title" type="text" /></label>
			<label>作者<input id="ntx-author" type="text" /></label>
			<div class="row">
				<label>并发数<input id="ntx-conc" type="number" min="1" max="6" value="3" /></label>
				<label>间隔(ms)<input id="ntx-delay" type="number" min="0" max="5000" step="50" value="200" /></label>
			</div>
			<label><input id="ntx-noise" type="checkbox" checked /> 自动过滤广告杂行</label>
			<label><input id="ntx-indent" type="checkbox" checked /> 段落首行缩进</label>
			<details style="margin-top:6px;">
				<summary style="font-size:12px;color:#475569;cursor:pointer;">高级：自定义选择器</summary>
				<label>目录选择器<input id="ntx-toc-sel" type="text" placeholder="留空自动识别" /></label>
				<label>正文选择器<input id="ntx-cnt-sel" type="text" placeholder="留空自动识别" /></label>
			</details>
			<div id="ntx-status" class="status"></div>
			<button id="ntx-start" class="btn btn-primary">整本抓取并保存 TXT</button>
			<button id="ntx-stop" class="btn btn-sec" style="display:none;">停止并导出已抓章节</button>
		\`;
		document.body.appendChild(panel);

		let ctx = initialCtx;
		const rule = getSiteRule();
		panel.querySelector("#ntx-title").value = ctx.meta.title || "";
		panel.querySelector("#ntx-author").value = ctx.meta.author || "";
		panel.querySelector("#ntx-toc-sel").value = rule.tocSelector || "";
		panel.querySelector("#ntx-cnt-sel").value = rule.contentSelector || "";

		const statusEl = panel.querySelector("#ntx-status");
		const updateDetectInfo = () => {
			if (ctx.pageType === "toc") {
				statusEl.textContent = "已识别目录/章节列表：当前页 " + ctx.chapters.length + " 篇" + (ctx.tocNextPageUrl ? "（含分页目录）" : "");
			} else if (ctx.tocPageUrl) {
				statusEl.textContent = "已识别正文页，找到目录页，可抓全本";
			} else if (ctx.nextChapterUrl) {
				statusEl.textContent = "未见目录，将从当前章起沿「下一章」顺序抓到底";
			} else if (ctx.chapterPreview && ctx.chapterPreview.text.length >= 150) {
				statusEl.textContent = "已识别当前正文（约 " + ctx.chapterPreview.text.length + " 字），可直接保存单篇或填选择器抓多篇";
			} else {
				statusEl.textContent = "仅检测到常规页面，可直接点抓取或展开「高级」填正文选择器";
			}
		};
		updateDetectInfo();

		fab.addEventListener("click", () => {
			const r = {
				tocSelector: panel.querySelector("#ntx-toc-sel").value.trim(),
				contentSelector: panel.querySelector("#ntx-cnt-sel").value.trim(),
			};
			ctx = detectPageContext(document, location.href, r);
			updateDetectInfo();
			panel.style.display = panel.style.display === "block" ? "none" : "block";
		});
		panel.querySelector("#ntx-close").addEventListener("click", () => {
			panel.style.display = "none";
		});

		let aborted = false;
		panel.querySelector("#ntx-stop").addEventListener("click", () => {
			aborted = true;
		});

		panel.querySelector("#ntx-start").addEventListener("click", async () => {
			aborted = false;
			const startBtn = panel.querySelector("#ntx-start");
			const stopBtn = panel.querySelector("#ntx-stop");
			startBtn.disabled = true;
			stopBtn.style.display = "block";

			const tocSelector = panel.querySelector("#ntx-toc-sel").value.trim();
			const contentSelector = panel.querySelector("#ntx-cnt-sel").value.trim();
			saveSiteRule({ tocSelector, contentSelector });

			const concurrency = Math.max(1, Math.min(6, Number(panel.querySelector("#ntx-conc").value) || 3));
			const delayMs = Math.max(0, Math.min(5000, Number(panel.querySelector("#ntx-delay").value) || 200));
			const removeNoiseLines = panel.querySelector("#ntx-noise").checked;
			const indentParagraphs = panel.querySelector("#ntx-indent").checked;
			const book = {
				title: panel.querySelector("#ntx-title").value.trim() || "未命名小说",
				author: panel.querySelector("#ntx-author").value.trim() || "未知作者",
				sourceUrl: location.href,
			};

			const chapters = [];
			const seen = new Set();
			const pushCh = (c) => {
				if (!seen.has(c.url)) {
					seen.add(c.url);
					chapters.push({ title: c.title, url: c.url, status: "pending", text: "", error: "" });
				}
			};

			try {
				let nextToc = "";
				if (ctx.pageType === "toc") {
					ctx.chapters.forEach(pushCh);
					nextToc = ctx.tocNextPageUrl || "";
				} else if (ctx.tocPageUrl) {
					nextToc = ctx.tocPageUrl;
				}
				const visitedToc = new Set([location.href]);
				let guard = 0;
				while (nextToc && !visitedToc.has(nextToc) && !aborted && guard < 200) {
					guard++;
					visitedToc.add(nextToc);
					statusEl.textContent = "正在收集目录第 " + visitedToc.size + " 页（已收集 " + chapters.length + " 章）...";
					const html = await fetchHtmlCrossCompat(nextToc);
					const doc = parseHtmlString(html, nextToc);
					const t = extractTocChapters(doc, nextToc, tocSelector);
					t.chapters.forEach(pushCh);
					nextToc = findTocNextPageUrl(doc, nextToc);
					if (nextToc && delayMs > 0) await sleep(Math.min(delayMs, 300));
				}

				const downloadChapter = async (ch) => {
					const chunks = [];
					const vp = new Set();
					let pUrl = ch.url;
					let title = ch.title;
					let nextChUrl = "";
					let cnt = 0;
					while (pUrl && !vp.has(pUrl) && cnt < 30 && !aborted) {
						cnt++;
						vp.add(pUrl);
						const html = await fetchHtmlCrossCompat(pUrl);
						const doc = parseHtmlString(html, pUrl);
						const cRes = extractChapterContent(doc, { customContentSelector: contentSelector, removeNoiseLines });
						const nav = findChapterNavigation(doc, pUrl);
						if (cnt === 1 && (!title || title.length < 2) && cRes.title) title = cRes.title;
						if (cRes.text) chunks.push(cRes.text);
						nextChUrl = nav.nextChapterUrl || nextChUrl;
						pUrl = nav.nextPageUrl || "";
					}
					const text = chunks.join("\\n\\n").trim();
					if (!text) throw new Error("空正文");
					return { title, text, nextChUrl };
				};

				if (chapters.length === 0) {
					// Fast path: if current page already has clean extracted prose and no next chapter link,
					// save directly without re-fetching current URL (avoids session/anti-bot issues on forum pages).
					const freshPreview = extractChapterContent(document, {
						customContentSelector: contentSelector,
						removeNoiseLines,
					});
					const freshNav = findChapterNavigation(document, location.href);
					if (freshPreview.text.length >= 150 && !freshNav.nextChapterUrl && !freshNav.nextPageUrl) {
						chapters.push({
							title: freshPreview.title || book.title || "正文",
							url: location.href,
							status: "done",
							text: freshPreview.text,
							error: "",
						});
					} else {
						pushCh({ title: ctx.chapterPreview?.title || "第1章", url: location.href });
						let i = 0;
						while (i < chapters.length && !aborted && chapters.length < 15000) {
							const ch = chapters[i];
							try {
								const r = await downloadChapter(ch);
								ch.title = r.title || ch.title;
								ch.text = r.text;
								ch.status = "done";
								if (r.nextChUrl && !seen.has(r.nextChUrl)) {
									pushCh({ title: "第" + (chapters.length + 1) + "章", url: r.nextChUrl });
								}
							} catch (e) {
								ch.status = "failed";
								ch.error = e.message;
							}
							i++;
							statusEl.textContent = "顺序抓取：已完成 " + chapters.filter((c) => c.status === "done").length + " 章";
							if (delayMs > 0 && i < chapters.length) await sleep(delayMs);
						}
					}
				} else {
					let cursor = 0;
					const worker = async () => {
						while (!aborted) {
							const i = cursor++;
							if (i >= chapters.length) return;
							const ch = chapters[i];
							try {
								const r = await downloadChapter(ch);
								ch.title = ch.title || r.title;
								ch.text = r.text;
								ch.status = "done";
							} catch (e) {
								ch.status = "failed";
								ch.error = e.message;
							}
							const done = chapters.filter((c) => c.status === "done").length;
							const failed = chapters.filter((c) => c.status === "failed").length;
							statusEl.textContent = "正在下载 " + done + "/" + chapters.length + " 章" + (failed ? "（失败 " + failed + "）" : "");
							if (delayMs > 0 && cursor < chapters.length) await sleep(delayMs);
						}
					};
					await Promise.all(Array.from({ length: Math.min(concurrency, chapters.length) }, worker));
				}

				const txt = buildNovelTxt(book, chapters, { indentParagraphs, includeHeader: true, includeMissingPlaceholder: true });
				const filename = sanitizeFileName(book.title) + ".txt";
				triggerTxtDownload(filename, txt, false);
				statusEl.textContent = "已触发保存：" + filename + "（共 " + chapters.length + " 章）";
			} catch (err) {
				statusEl.textContent = "出错：" + (err && err.message ? err.message : String(err));
			} finally {
				startBtn.disabled = false;
				stopBtn.style.display = "none";
			}
		});
	}

	if (typeof GM_registerMenuCommand === "function") {
		GM_registerMenuCommand("打开小说整本下载器 (下TXT)", forceOpenPanel);
	}

	function shouldShowFab() {
		const fresh = detectPageContext(document, location.href, getSiteRule());
		if (fresh.pageType !== "unknown") return fresh;
		if (fresh.chapters.length >= 3) return fresh;
		if (fresh.chapterPreview && fresh.chapterPreview.text.length >= 150) return fresh;
		const bodyLen = ((document.body && (document.body.innerText || document.body.textContent)) || "").trim().length;
		if (bodyLen >= 400) return fresh;
		return null;
	}

	const initial = shouldShowFab();
	if (initial) {
		mountUi(initial);
	} else {
		setTimeout(() => {
			const retry = shouldShowFab();
			if (retry) mountUi(retry);
		}, 1500);
	}
})();
`;

async function main() {
	const charsetCode = stripModuleSyntax(await readFile(join(rootDir, "lib/charset.js"), "utf8"));
	const extractorCode = stripModuleSyntax(await readFile(join(rootDir, "lib/extractor.js"), "utf8"));
	const txtCode = stripModuleSyntax(await readFile(join(rootDir, "lib/txt-builder.js"), "utf8"));

	const bundle = [header, charsetCode, extractorCode, txtCode, footer].join("\n");
	const outDir = join(rootDir, "userscript");
	await mkdir(outDir, { recursive: true });
	const outPath = join(outDir, "novel-to-txt.user.js");
	await writeFile(outPath, bundle, "utf8");
	console.log("Generated:", outPath, "bytes:", Buffer.byteLength(bundle, "utf8"));
}

main();
