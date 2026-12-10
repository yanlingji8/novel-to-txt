import { decodeHtmlBuffer } from "./lib/charset.js";
import { buildNovelTxt, sanitizeFileName } from "./lib/txt-builder.js";

const STATE_KEY = "novelDownloaderJob";
const SITE_RULES_KEY = "novelDownloaderSiteRules";

let offscreenCreating = null;
let activeAbortController = null;
let isLoopRunning = false;

async function ensureOffscreen() {
	if (await chrome.offscreen.hasDocument()) return;
	if (offscreenCreating) {
		await offscreenCreating;
		return;
	}
	offscreenCreating = chrome.offscreen.createDocument({
		url: "offscreen.html",
		reasons: ["DOM_PARSER", "BLOBS"],
		justification: "Parse novel chapter HTML pages with DOMParser and generate UTF-8 TXT Blob URLs.",
	});
	try {
		await offscreenCreating;
	} finally {
		offscreenCreating = null;
	}
}

async function callOffscreen(payload) {
	await ensureOffscreen();
	return chrome.runtime.sendMessage({ target: "offscreen", ...payload });
}

async function getJob() {
	const data = await chrome.storage.local.get(STATE_KEY);
	return data[STATE_KEY] || null;
}

async function saveJob(job) {
	await chrome.storage.local.set({ [STATE_KEY]: job });
}

export async function getSiteRule(origin) {
	const data = await chrome.storage.local.get(SITE_RULES_KEY);
	const rules = data[SITE_RULES_KEY] || {};
	return rules[origin] || {};
}

async function saveSiteRule(origin, rule) {
	const data = await chrome.storage.local.get(SITE_RULES_KEY);
	const rules = data[SITE_RULES_KEY] || {};
	rules[origin] = rule;
	await chrome.storage.local.set({ [SITE_RULES_KEY]: rules });
}

function sleep(ms, signal) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException("Aborted", "AbortError"));
			return;
		}
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timer);
				reject(new DOMException("Aborted", "AbortError"));
			},
			{ once: true }
		);
	});
}

async function fetchHtml(url, signal, retries = 2) {
	let lastErr;
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			const res = await fetch(url, {
				method: "GET",
				credentials: "include",
				signal,
			});
			if (!res.ok) {
				throw new Error(`HTTP ${res.status}`);
			}
			const contentType = res.headers.get("content-type") || "";
			const buf = await res.arrayBuffer();
			return decodeHtmlBuffer(buf, contentType);
		} catch (err) {
			if (err?.name === "AbortError") throw err;
			lastErr = err;
			if (attempt < retries) {
				await sleep(600 * Math.pow(2, attempt), signal);
			}
		}
	}
	throw lastErr || new Error("Fetch failed");
}

/**
 * Resolve full chapter list:
 * 1. If user started on a chapter page with a TOC link, load TOC page first.
 * 2. Follow paginated TOC pages ("下一页") with loop detection.
 * 3. If no TOC page exists at all, fall back to sequential "下一章" crawl mode.
 */
async function collectFullChapterList(job, signal) {
	if (job.chapters && job.chapters.length > 0 && !job.tocPending) {
		return job;
	}

	const visitedTocUrls = new Set();
	const seenChapterUrls = new Set();
	const collected = [];
	let currentTocUrl = job.tocUrl || "";

	// If initial detection already grabbed page-1 chapters on current tab
	if (job.initialChapters?.length > 0 && currentTocUrl === job.book.sourceUrl) {
		visitedTocUrls.add(currentTocUrl);
		for (const ch of job.initialChapters) {
			if (!seenChapterUrls.has(ch.url)) {
				seenChapterUrls.add(ch.url);
				collected.push({ title: ch.title, url: ch.url, status: "pending", text: "", error: "" });
			}
		}
		currentTocUrl = job.initialTocNextPageUrl || "";
	}

	let pageGuard = 0;
	while (currentTocUrl && !visitedTocUrls.has(currentTocUrl) && pageGuard < 200) {
		pageGuard++;
		visitedTocUrls.add(currentTocUrl);

		job.phase = "collecting_toc";
		job.statusText = `正在扫描第 ${visitedTocUrls.size} 页目录...`;
		await saveJob(job);

		const html = await fetchHtml(currentTocUrl, signal);
		const parsed = await callOffscreen({
			type: "PARSE_TOC_HTML",
			html,
			url: currentTocUrl,
			customTocSelector: job.options.customTocSelector || "",
		});
		if (!parsed?.ok) break;

		if ((!job.book.title || job.book.title === "未命名小说") && parsed.meta?.title) {
			job.book.title = parsed.meta.title;
		}
		if ((!job.book.author || job.book.author === "未知作者") && parsed.meta?.author) {
			job.book.author = parsed.meta.author;
		}

		for (const ch of parsed.chapters || []) {
			if (!seenChapterUrls.has(ch.url)) {
				seenChapterUrls.add(ch.url);
				collected.push({ title: ch.title, url: ch.url, status: "pending", text: "", error: "" });
			}
		}

		currentTocUrl = parsed.nextPageUrl || "";
		if (currentTocUrl && job.options.delayMs > 0) {
			await sleep(Math.min(job.options.delayMs, 400), signal);
		}
	}

	if (collected.length > 0) {
		job.chapters = collected;
		job.tocPending = false;
		job.crawlMode = "toc";
		await saveJob(job);
		return job;
	}

	// Fallback: sequential crawl starting from current chapter URL
	job.crawlMode = "sequential";
	job.tocPending = false;
	if (!job.chapters || job.chapters.length === 0) {
		job.chapters = [
			{
				title: job.initialChapterTitle || "第1章",
				url: job.book.sourceUrl,
				status: "pending",
				text: "",
				error: "",
			},
		];
	}
	await saveJob(job);
	return job;
}

/**
 * Fetch a single chapter, automatically stitching intra-chapter pagination ("下一页").
 */
async function downloadSingleChapter(chapter, options, signal) {
	const chunks = [];
	const visitedPages = new Set();
	let pageUrl = chapter.url;
	let title = chapter.title;
	let nextChapterUrl = "";
	let pageCount = 0;

	while (pageUrl && !visitedPages.has(pageUrl) && pageCount < 30) {
		pageCount++;
		visitedPages.add(pageUrl);

		const html = await fetchHtml(pageUrl, signal);
		const parsed = await callOffscreen({
			type: "PARSE_CHAPTER_HTML",
			html,
			url: pageUrl,
			customContentSelector: options.customContentSelector || "",
			removeNoiseLines: options.removeNoiseLines !== false,
		});
		if (!parsed?.ok) {
			throw new Error(parsed?.error || "解析章节失败");
		}
		if (pageCount === 1 && (!title || title.length < 2) && parsed.title) {
			title = parsed.title;
		}
		if (parsed.text) {
			chunks.push(parsed.text);
		}
		nextChapterUrl = parsed.nextChapterUrl || nextChapterUrl;
		pageUrl = parsed.nextPageUrl || "";

		if (pageUrl && options.delayMs > 0) {
			await sleep(Math.min(options.delayMs, 350), signal);
		}
	}

	const merged = chunks.join("\n\n").trim();
	if (!merged) {
		throw new Error("未提取到正文内容");
	}
	return { title, text: merged, nextChapterUrl };
}

async function runSequentialCrawl(job, signal) {
	const seen = new Set(job.chapters.map((c) => c.url));
	let idx = job.chapters.findIndex((c) => c.status !== "done");
	if (idx === -1) idx = 0;

	while (idx < job.chapters.length && job.chapters.length < 15000) {
		const latest = await getJob();
		if (!latest || latest.state !== "running") return;

		const ch = job.chapters[idx];
		if (ch.status !== "done") {
			try {
				const res = await downloadSingleChapter(ch, job.options, signal);
				ch.title = res.title || ch.title;
				ch.text = res.text;
				ch.status = "done";
				ch.error = "";

				if (res.nextChapterUrl && !seen.has(res.nextChapterUrl)) {
					seen.add(res.nextChapterUrl);
					job.chapters.push({
						title: `第${job.chapters.length + 1}章`,
						url: res.nextChapterUrl,
						status: "pending",
						text: "",
						error: "",
					});
				}
			} catch (err) {
				if (err?.name === "AbortError") throw err;
				ch.status = "failed";
				ch.error = err?.message || "下载失败";
			}
			job.statusText = `顺序抓包中：已完成 ${countDone(job)} 章`;
			await saveJob(job);
		}
		idx++;
		if (job.options.delayMs > 0 && idx < job.chapters.length) {
			await sleep(job.options.delayMs, signal);
		}
	}
}

async function runTocQueueCrawl(job, signal) {
	const concurrency = Math.max(1, Math.min(8, Number(job.options.concurrency) || 3));
	const delayMs = Math.max(0, Math.min(5000, Number(job.options.delayMs) || 250));

	const pendingIndices = [];
	for (let i = 0; i < job.chapters.length; i++) {
		if (job.chapters[i].status !== "done") {
			pendingIndices.push(i);
		}
	}

	let cursor = 0;
	let flushCounter = 0;

	async function worker() {
		while (true) {
			if (signal.aborted) return;
			const myPos = cursor++;
			if (myPos >= pendingIndices.length) return;

			const chapterIndex = pendingIndices[myPos];
			const ch = job.chapters[chapterIndex];
			try {
				const res = await downloadSingleChapter(ch, job.options, signal);
				ch.title = ch.title || res.title;
				ch.text = res.text;
				ch.status = "done";
				ch.error = "";
			} catch (err) {
				if (err?.name === "AbortError") throw err;
				ch.status = "failed";
				ch.error = err?.message || "请求失败";
			}

			flushCounter++;
			const done = countDone(job);
			const failed = countFailed(job);
			job.statusText = `正在下载 ${done}/${job.chapters.length} 章${failed ? `（失败 ${failed}）` : ""}`;
			// Persist every 5 chapters or at the end to minimize storage overhead
			if (flushCounter % 5 === 0 || done + failed >= job.chapters.length) {
				await saveJob(job);
			}

			if (delayMs > 0 && cursor < pendingIndices.length) {
				await sleep(delayMs, signal);
			}
		}
	}

	const workers = Array.from({ length: Math.min(concurrency, pendingIndices.length || 1) }, () => worker());
	await Promise.all(workers);
	await saveJob(job);
}

function countDone(job) {
	return (job?.chapters || []).filter((c) => c.status === "done").length;
}

function countFailed(job) {
	return (job?.chapters || []).filter((c) => c.status === "failed").length;
}

async function exportJobToTxt(job) {
	const txtContent = buildNovelTxt(job.book, job.chapters, {
		indentParagraphs: job.options.indentParagraphs !== false,
		includeHeader: true,
		includeMissingPlaceholder: true,
	});

	const resp = await callOffscreen({
		type: "CREATE_TXT_BLOB_URL",
		text: txtContent,
		withBom: Boolean(job.options.withBom),
	});
	if (!resp?.ok || !resp.blobUrl) {
		throw new Error(resp?.error || "生成 TXT 文件失败");
	}

	const filename = `${sanitizeFileName(job.book.title)}.txt`;
	const downloadId = await chrome.downloads.download({
		url: resp.blobUrl,
		filename,
		saveAs: false,
		conflictAction: "uniquify",
	});

	// Revoke blob URL after download finishes or 60s timeout
	setTimeout(() => {
		callOffscreen({ type: "REVOKE_BLOB_URL", blobUrl: resp.blobUrl }).catch(() => {});
	}, 60000);

	return { downloadId, filename };
}

async function processJobLoop() {
	if (isLoopRunning) return;
	isLoopRunning = true;
	activeAbortController = new AbortController();
	const signal = activeAbortController.signal;

	try {
		let job = await getJob();
		if (!job || job.state !== "running") return;

		job = await collectFullChapterList(job, signal);
		if (signal.aborted) return;

		job.phase = "downloading";
		await saveJob(job);

		if (job.crawlMode === "sequential") {
			await runSequentialCrawl(job, signal);
		} else {
			await runTocQueueCrawl(job, signal);
		}

		if (signal.aborted) return;

		const failed = countFailed(job);
		job.phase = "done";
		job.state = failed > 0 ? "completed_with_errors" : "completed";
		job.statusText =
			failed > 0
				? `下载完成（成功 ${countDone(job)} 章，失败 ${failed} 章，可重试失败章节或直接导出）`
				: `全部 ${job.chapters.length} 章下载完成，正在保存 TXT...`;
		await saveJob(job);

		if (job.options.autoExport !== false) {
			const exported = await exportJobToTxt(job);
			job.statusText =
				failed > 0
					? `已导出 ${exported.filename}（成功 ${countDone(job)} / 失败 ${failed} 章）`
					: `已保存 ${exported.filename}（共 ${job.chapters.length} 章）`;
			await saveJob(job);
		}
	} catch (err) {
		if (err?.name === "AbortError") {
			const job = await getJob();
			if (job && job.state === "running") {
				job.state = "paused";
				job.statusText = "已暂停";
				await saveJob(job);
			}
		} else {
			const job = await getJob();
			if (job) {
				job.state = "error";
				job.statusText = `出错：${err?.message || String(err)}`;
				await saveJob(job);
			}
		}
	} finally {
		isLoopRunning = false;
		activeAbortController = null;
	}
}

// Keepalive alarm while job is running so MV3 worker wakes up if interrupted
chrome.alarms.onAlarm.addListener((alarm) => {
	if (alarm.name === "novel-downloader-keepalive") {
		getJob().then((job) => {
			if (job?.state === "running" && !isLoopRunning) {
				processJobLoop();
			}
		});
	}
});

function summarizeJob(job) {
	if (!job) return null;
	const done = countDone(job);
	const failed = countFailed(job);
	return {
		id: job.id,
		state: job.state,
		phase: job.phase,
		crawlMode: job.crawlMode,
		book: job.book,
		total: job.chapters?.length || 0,
		done,
		failed,
		statusText: job.statusText || "",
		options: job.options,
	};
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
	if (msg?.target === "offscreen") return false;

	(async () => {
		try {
			switch (msg?.type) {
				case "GET_JOB_STATUS": {
					const job = await getJob();
					sendResponse({ ok: true, job: summarizeJob(job) });
					break;
				}
				case "GET_SITE_RULE": {
					const rule = await getSiteRule(msg.origin);
					sendResponse({ ok: true, rule });
					break;
				}
				case "SAVE_SITE_RULE": {
					await saveSiteRule(msg.origin, msg.rule || {});
					sendResponse({ ok: true });
					break;
				}
				case "START_JOB": {
					if (activeAbortController) {
						activeAbortController.abort();
					}
					const payload = msg.payload;
					const newJob = {
						id: String(Date.now()),
						state: "running",
						phase: "init",
						crawlMode: payload.crawlMode || "toc",
						book: payload.book,
						tocUrl: payload.tocUrl || "",
						tocPending: Boolean(payload.tocPending),
						initialChapters: payload.initialChapters || [],
						initialTocNextPageUrl: payload.initialTocNextPageUrl || "",
						initialChapterTitle: payload.initialChapterTitle || "",
						chapters: (payload.initialChapters && !payload.tocPending && !payload.initialTocNextPageUrl)
							? payload.initialChapters.map((c) => ({
									title: c.title,
									url: c.url,
									status: "pending",
									text: "",
									error: "",
								}))
							: [],
						options: payload.options || {},
						statusText: "准备开始...",
					};
					await saveJob(newJob);
					chrome.alarms.create("novel-downloader-keepalive", { periodInMinutes: 0.5 });
					processJobLoop();
					sendResponse({ ok: true, job: summarizeJob(newJob) });
					break;
				}
				case "PAUSE_JOB": {
					const job = await getJob();
					if (job) {
						job.state = "paused";
						job.statusText = `已暂停（已完成 ${countDone(job)}/${job.chapters.length} 章）`;
						await saveJob(job);
					}
					if (activeAbortController) activeAbortController.abort();
					chrome.alarms.clear("novel-downloader-keepalive");
					sendResponse({ ok: true, job: summarizeJob(job) });
					break;
				}
				case "RESUME_JOB": {
					const job = await getJob();
					if (!job) {
						sendResponse({ ok: false, error: "没有可继续的任务" });
						return;
					}
					job.state = "running";
					job.statusText = "正在恢复下载...";
					await saveJob(job);
					chrome.alarms.create("novel-downloader-keepalive", { periodInMinutes: 0.5 });
					processJobLoop();
					sendResponse({ ok: true, job: summarizeJob(job) });
					break;
				}
				case "RETRY_FAILED": {
					const job = await getJob();
					if (!job) {
						sendResponse({ ok: false, error: "没有任务" });
						return;
					}
					for (const ch of job.chapters) {
						if (ch.status === "failed") {
							ch.status = "pending";
							ch.error = "";
						}
					}
					job.state = "running";
					job.statusText = "正在重试失败章节...";
					await saveJob(job);
					chrome.alarms.create("novel-downloader-keepalive", { periodInMinutes: 0.5 });
					processJobLoop();
					sendResponse({ ok: true, job: summarizeJob(job) });
					break;
				}
				case "EXPORT_TXT": {
					const job = await getJob();
					if (!job || !job.chapters?.length) {
						sendResponse({ ok: false, error: "暂无可导出的章节" });
						return;
					}
					const exported = await exportJobToTxt(job);
					sendResponse({ ok: true, ...exported });
					break;
				}
				case "CLEAR_JOB": {
					if (activeAbortController) activeAbortController.abort();
					chrome.alarms.clear("novel-downloader-keepalive");
					await chrome.storage.local.remove(STATE_KEY);
					sendResponse({ ok: true });
					break;
				}
				default:
					sendResponse({ ok: false, error: "未知指令" });
			}
		} catch (err) {
			sendResponse({ ok: false, error: err?.message || String(err) });
		}
	})();

	return true;
});
