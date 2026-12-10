/**
 * Shared Node.js novel crawling engine used by DSH Host plugin (and CLI/tests).
 * Reuses lib/extractor.js, lib/txt-builder.js, lib/charset.js, and lib/html-dom.js.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeHtmlBuffer } from "./charset.js";
import { parseHtml } from "./html-dom.js";
import {
	detectPageContext,
	extractBookMeta,
	extractChapterContent,
	extractTocChapters,
	findChapterNavigation,
	findTocNextPageUrl,
	findTocPageUrl,
} from "./extractor.js";
import { buildNovelTxt, sanitizeFileName } from "./txt-builder.js";

function sleep(ms, signal) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Aborted"));
			return;
		}
		const t = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(t);
				reject(new Error("Aborted"));
			},
			{ once: true }
		);
	});
}

export async function fetchDecodedHtml(url, signal, retries = 2) {
	let lastErr;
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const res = await fetch(url, {
				method: "GET",
				headers: {
					"User-Agent":
						"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
					Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
					"Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
				},
				signal,
			});
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const contentType = res.headers.get("content-type") || "";
			const buf = await res.arrayBuffer();
			return decodeHtmlBuffer(buf, contentType);
		} catch (err) {
			if (signal?.aborted) throw err;
			lastErr = err;
			if (attempt < retries) {
				await sleep(500 * Math.pow(2, attempt), signal);
			}
		}
	}
	throw lastErr || new Error("Fetch failed");
}

async function fetchChapterFull(chapterUrl, initialTitle, options, signal) {
	const chunks = [];
	const visited = new Set();
	let pageUrl = chapterUrl;
	let title = initialTitle || "";
	let nextChapterUrl = "";
	let count = 0;

	while (pageUrl && !visited.has(pageUrl) && count < 30) {
		count++;
		visited.add(pageUrl);
		const html = await fetchDecodedHtml(pageUrl, signal);
		const doc = parseHtml(html);
		const parsed = extractChapterContent(doc, {
			customContentSelector: options.customContentSelector || "",
			removeNoiseLines: options.removeNoiseLines !== false,
		});
		const nav = findChapterNavigation(doc, pageUrl);
		if (count === 1 && (!title || title.length < 2) && parsed.title) {
			title = parsed.title;
		}
		if (parsed.text) chunks.push(parsed.text);
		nextChapterUrl = nav.nextChapterUrl || nextChapterUrl;
		pageUrl = nav.nextPageUrl || "";
		if (pageUrl && options.delayMs > 0) {
			await sleep(Math.min(options.delayMs, 300), signal);
		}
	}

	const text = chunks.join("\n\n").trim();
	if (!text) throw new Error("未提取到正文内容");
	return { title, text, nextChapterUrl };
}

/**
 * Download an entire novel from either a TOC URL or a chapter URL and save as UTF-8 TXT.
 */
export async function downloadNovelFromUrl(entryUrl, options = {}) {
	const {
		outputDir = process.cwd(),
		customTitle = "",
		customAuthor = "",
		customTocSelector = "",
		customContentSelector = "",
		concurrency = 3,
		delayMs = 200,
		removeNoiseLines = true,
		indentParagraphs = true,
		withBom = false,
		maxChapters = 15000,
		onProgress = null,
		signal = null,
	} = options;

	const firstHtml = await fetchDecodedHtml(entryUrl, signal);
	const firstDoc = parseHtml(firstHtml);
	const ctxInfo = detectPageContext(firstDoc, entryUrl, {
		tocSelector: customTocSelector,
		contentSelector: customContentSelector,
	});

	const book = {
		title: customTitle.trim() || ctxInfo.meta.title || "未命名小说",
		author: customAuthor.trim() || ctxInfo.meta.author || "未知作者",
		sourceUrl: entryUrl,
	};

	const chapters = [];
	const seenChapterUrls = new Set();

	const addChapter = (ch) => {
		if (!seenChapterUrls.has(ch.url)) {
			seenChapterUrls.add(ch.url);
			chapters.push({
				title: ch.title,
				url: ch.url,
				status: "pending",
				text: "",
				error: "",
			});
		}
	};

	let tocUrl = "";
	if (ctxInfo.pageType === "toc") {
		ctxInfo.chapters.forEach(addChapter);
		tocUrl = ctxInfo.tocNextPageUrl || "";
	} else {
		const foundToc = findTocPageUrl(firstDoc, entryUrl);
		tocUrl = foundToc || "";
	}

	const visitedToc = new Set([entryUrl]);
	let tocGuard = 0;
	while (tocUrl && !visitedToc.has(tocUrl) && tocGuard < 200) {
		tocGuard++;
		visitedToc.add(tocUrl);
		onProgress?.({ phase: "toc", pagesScanned: visitedToc.size, total: chapters.length, done: 0, failed: 0 });
		const html = await fetchDecodedHtml(tocUrl, signal);
		const doc = parseHtml(html);
		const meta = extractBookMeta(doc, tocUrl);
		if (book.title === "未命名小说" && meta.title) book.title = meta.title;
		if (book.author === "未知作者" && meta.author) book.author = meta.author;
		const toc = extractTocChapters(doc, tocUrl, customTocSelector);
		toc.chapters.forEach(addChapter);
		tocUrl = findTocNextPageUrl(doc, tocUrl);
		if (tocUrl && delayMs > 0) await sleep(Math.min(delayMs, 350), signal);
	}

	let crawlMode = "toc";
	if (chapters.length === 0) {
		crawlMode = "sequential";
		addChapter({
			title: ctxInfo.chapterPreview?.title || "第1章",
			url: entryUrl,
		});
		let idx = 0;
		while (idx < chapters.length && chapters.length < maxChapters) {
			const ch = chapters[idx];
			try {
				const res = await fetchChapterFull(
					ch.url,
					ch.title,
					{ customContentSelector, removeNoiseLines, delayMs },
					signal
				);
				ch.title = res.title || ch.title;
				ch.text = res.text;
				ch.status = "done";
				if (res.nextChapterUrl && !seenChapterUrls.has(res.nextChapterUrl)) {
					addChapter({
						title: `第${chapters.length + 1}章`,
						url: res.nextChapterUrl,
					});
				}
			} catch (err) {
				if (signal?.aborted) throw err;
				ch.status = "failed";
				ch.error = err?.message || "下载失败";
			}
			idx++;
			onProgress?.({
				phase: "downloading",
				total: chapters.length,
				done: chapters.filter((c) => c.status === "done").length,
				failed: chapters.filter((c) => c.status === "failed").length,
			});
			if (delayMs > 0 && idx < chapters.length) await sleep(delayMs, signal);
		}
	} else {
		const capped = chapters.slice(0, maxChapters);
		chapters.length = 0;
		chapters.push(...capped);

		let cursor = 0;
		const workersCount = Math.max(1, Math.min(8, Number(concurrency) || 3));
		async function worker() {
			while (true) {
				if (signal?.aborted) return;
				const i = cursor++;
				if (i >= chapters.length) return;
				const ch = chapters[i];
				try {
					const res = await fetchChapterFull(
						ch.url,
						ch.title,
						{ customContentSelector, removeNoiseLines, delayMs },
						signal
					);
					ch.title = ch.title || res.title;
					ch.text = res.text;
					ch.status = "done";
				} catch (err) {
					if (signal?.aborted) throw err;
					ch.status = "failed";
					ch.error = err?.message || "请求失败";
				}
				onProgress?.({
					phase: "downloading",
					total: chapters.length,
					done: chapters.filter((c) => c.status === "done").length,
					failed: chapters.filter((c) => c.status === "failed").length,
				});
				if (delayMs > 0 && cursor < chapters.length) await sleep(delayMs, signal);
			}
		}
		await Promise.all(Array.from({ length: Math.min(workersCount, chapters.length) }, () => worker()));
	}

	const txtContent = buildNovelTxt(book, chapters, {
		indentParagraphs,
		includeHeader: true,
		includeMissingPlaceholder: true,
	});
	await mkdir(outputDir, { recursive: true });
	const filename = `${sanitizeFileName(book.title)}.txt`;
	const filePath = join(outputDir, filename);
	const output = (withBom ? "\uFEFF" : "") + txtContent;
	await writeFile(filePath, output, "utf8");

	const done = chapters.filter((c) => c.status === "done").length;
	const failed = chapters.filter((c) => c.status === "failed").length;
	return {
		book,
		crawlMode,
		totalChapters: chapters.length,
		doneChapters: done,
		failedChapters: failed,
		filename,
		filePath,
		bytes: Buffer.byteLength(output, "utf8"),
	};
}
