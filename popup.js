const $ = (id) => document.getElementById(id);

let currentTab = null;
let detected = null;
let pollTimer = null;

async function getActiveTab() {
	const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
	return tabs[0] || null;
}

async function loadSavedPreferences() {
	const data = await chrome.storage.local.get("novelDownloaderPrefs");
	const prefs = data.novelDownloaderPrefs || {};
	if (prefs.concurrency) $("optConcurrency").value = prefs.concurrency;
	if (prefs.delayMs !== undefined) $("optDelay").value = prefs.delayMs;
	if (prefs.removeNoiseLines !== undefined) $("optRemoveNoise").checked = prefs.removeNoiseLines;
	if (prefs.indentParagraphs !== undefined) $("optIndent").checked = prefs.indentParagraphs;
	if (prefs.withBom !== undefined) $("optWithBom").checked = prefs.withBom;
}

async function savePreferences() {
	await chrome.storage.local.set({
		novelDownloaderPrefs: {
			concurrency: Number($("optConcurrency").value) || 3,
			delayMs: Number($("optDelay").value) || 200,
			removeNoiseLines: $("optRemoveNoise").checked,
			indentParagraphs: $("optIndent").checked,
			withBom: $("optWithBom").checked,
		},
	});
}

async function scanActivePage() {
	$("detectLoading").classList.remove("hidden");
	$("detectResult").classList.add("hidden");
	$("detectError").classList.add("hidden");
	$("btnStart").disabled = true;

	try {
		currentTab = await getActiveTab();
		if (!currentTab?.id || !currentTab.url || !/^https?:\/\//i.test(currentTab.url)) {
			throw new Error("请在普通网页（http/https）的小说目录页或阅读页打开本插件。");
		}

		const origin = new URL(currentTab.url).origin;
		const ruleResp = await chrome.runtime.sendMessage({ type: "GET_SITE_RULE", origin });
		const rule = ruleResp?.rule || {};
		$("optTocSelector").value = rule.tocSelector || "";
		$("optContentSelector").value = rule.contentSelector || "";

		const results = await chrome.scripting.executeScript({
			target: { tabId: currentTab.id },
			func: async (customSelectors) => {
				const { detectPageContext } = await import(chrome.runtime.getURL("lib/extractor.js"));
				return detectPageContext(document, window.location.href, customSelectors);
			},
			args: [rule],
		});

		detected = results?.[0]?.result;
		if (!detected) {
			throw new Error("页面解析无返回，请刷新网页后重试。");
		}

		$("bookTitle").value = detected.meta?.title || "未命名小说";
		$("bookAuthor").value = detected.meta?.author || "未知作者";

		const pill = $("pageTypePill");
		const countText = $("chapterCountText");
		const hint = $("tocHint");
		hint.classList.add("hidden");
		pill.className = "pill";

		if (detected.pageType === "toc") {
			pill.textContent = "已识别：小说目录页";
			pill.classList.add("ok");
			countText.textContent = detected.tocNextPageUrl
				? `当前页 ${detected.chapters.length} 章（检测到分页目录，下载时自动全抓）`
				: `共识别 ${detected.chapters.length} 章`;
			$("btnStart").disabled = false;
		} else if (detected.pageType === "chapter") {
			pill.textContent = "已识别：正文阅读页";
			if (detected.tocPageUrl) {
				countText.textContent = "已找到目录页链接，将自动抓全本目录后下载";
				hint.textContent = `目录页地址：${detected.tocPageUrl}`;
				hint.classList.remove("hidden");
				$("btnStart").disabled = false;
			} else if (detected.nextChapterUrl) {
				pill.classList.add("warn");
				countText.textContent = "未找到目录页，将从当前章起沿「下一章」顺序抓到底";
				hint.textContent = "提示：若你想从第一章开始整本下载，建议先切到本书目录页或第一章。";
				hint.classList.remove("hidden");
				$("btnStart").disabled = false;
			} else {
				pill.classList.add("warn");
				countText.textContent = "仅检测到当前单章正文（未找到目录或下一章）";
				hint.textContent = "可尝试打开小说目录页，或在下方高级设置中填写目录/正文 CSS 选择器。";
				hint.classList.remove("hidden");
				$("btnStart").disabled = false;
			}
		} else {
			pill.textContent = "未识别为小说页";
			pill.classList.add("warn");
			countText.textContent = "未自动发现目录或长正文";
			hint.textContent = "如果是目录页但没识别到，请在下方「高级」填写目录容器选择器后点击保存并重新识别。";
			hint.classList.remove("hidden");
			$("btnStart").disabled = true;
		}

		$("detectLoading").classList.add("hidden");
		$("detectResult").classList.remove("hidden");
	} catch (err) {
		$("detectLoading").classList.add("hidden");
		$("detectError").textContent = err?.message || String(err);
		$("detectError").classList.remove("hidden");
	}
}

function renderJobState(job) {
	if (!job) {
		$("progressArea").classList.add("hidden");
		$("runningControls").classList.add("hidden");
		$("pausedControls").classList.add("hidden");
		$("btnStart").classList.remove("hidden");
		return;
	}

	$("progressArea").classList.remove("hidden");
	const total = job.total || 0;
	const finished = (job.done || 0) + (job.failed || 0);
	const pct = total > 0 ? Math.min(100, Math.round((finished / total) * 100)) : 0;

	$("statusText").textContent = job.statusText || `${job.book?.title || ""} (${job.done}/${total})`;
	$("progressPct").textContent = `${pct}%`;
	$("progressFill").style.width = `${pct}%`;

	if (job.state === "running") {
		$("btnStart").classList.add("hidden");
		$("runningControls").classList.remove("hidden");
		$("pausedControls").classList.add("hidden");
	} else {
		$("btnStart").classList.remove("hidden");
		$("runningControls").classList.add("hidden");
		$("pausedControls").classList.remove("hidden");
		const canResume = job.state === "paused" || job.state === "error";
		$("btnResume").classList.toggle("hidden", !canResume);
		$("btnRetryFailed").classList.toggle("hidden", !(job.failed > 0));
	}
}

async function refreshJobStatus() {
	const resp = await chrome.runtime.sendMessage({ type: "GET_JOB_STATUS" });
	if (resp?.ok) {
		renderJobState(resp.job);
	}
}

$("btnRescan").addEventListener("click", scanActivePage);

$("btnSaveRule").addEventListener("click", async () => {
	if (!currentTab?.url) return;
	const origin = new URL(currentTab.url).origin;
	await chrome.runtime.sendMessage({
		type: "SAVE_SITE_RULE",
		origin,
		rule: {
			tocSelector: $("optTocSelector").value.trim(),
			contentSelector: $("optContentSelector").value.trim(),
		},
	});
	await scanActivePage();
});

$("btnStart").addEventListener("click", async () => {
	if (!detected || !currentTab?.url) return;
	await savePreferences();

	const title = $("bookTitle").value.trim() || detected.meta?.title || "未命名小说";
	const author = $("bookAuthor").value.trim() || detected.meta?.author || "未知作者";
	const options = {
		concurrency: Math.max(1, Math.min(8, Number($("optConcurrency").value) || 3)),
		delayMs: Math.max(0, Math.min(5000, Number($("optDelay").value) || 200)),
		removeNoiseLines: $("optRemoveNoise").checked,
		indentParagraphs: $("optIndent").checked,
		withBom: $("optWithBom").checked,
		customTocSelector: $("optTocSelector").value.trim(),
		customContentSelector: $("optContentSelector").value.trim(),
		autoExport: true,
	};

	let payload;
	if (detected.pageType === "toc") {
		payload = {
			crawlMode: "toc",
			book: { title, author, sourceUrl: currentTab.url },
			tocUrl: currentTab.url,
			tocPending: Boolean(detected.tocNextPageUrl),
			initialChapters: detected.chapters,
			initialTocNextPageUrl: detected.tocNextPageUrl || "",
			options,
		};
	} else if (detected.tocPageUrl) {
		payload = {
			crawlMode: "toc",
			book: { title, author, sourceUrl: detected.tocPageUrl },
			tocUrl: detected.tocPageUrl,
			tocPending: true,
			initialChapters: [],
			options,
		};
	} else {
		payload = {
			crawlMode: "sequential",
			book: { title, author, sourceUrl: currentTab.url },
			tocUrl: "",
			tocPending: false,
			initialChapters: [],
			initialChapterTitle: detected.chapterPreview?.title || "第1章",
			options,
		};
	}

	const resp = await chrome.runtime.sendMessage({ type: "START_JOB", payload });
	if (resp?.ok) {
		renderJobState(resp.job);
	}
});

$("btnPause").addEventListener("click", async () => {
	const resp = await chrome.runtime.sendMessage({ type: "PAUSE_JOB" });
	if (resp?.ok) renderJobState(resp.job);
});

$("btnResume").addEventListener("click", async () => {
	const resp = await chrome.runtime.sendMessage({ type: "RESUME_JOB" });
	if (resp?.ok) renderJobState(resp.job);
});

$("btnRetryFailed").addEventListener("click", async () => {
	const resp = await chrome.runtime.sendMessage({ type: "RETRY_FAILED" });
	if (resp?.ok) renderJobState(resp.job);
});

$("btnExportNow").addEventListener("click", async () => {
	await chrome.runtime.sendMessage({ type: "EXPORT_TXT" });
});

$("btnExport").addEventListener("click", async () => {
	await chrome.runtime.sendMessage({ type: "EXPORT_TXT" });
});

$("btnClear").addEventListener("click", async () => {
	await chrome.runtime.sendMessage({ type: "CLEAR_JOB" });
	renderJobState(null);
});

document.addEventListener("DOMContentLoaded", async () => {
	await loadSavedPreferences();
	await refreshJobStatus();
	await scanActivePage();
	pollTimer = setInterval(refreshJobStatus, 600);
});

window.addEventListener("unload", () => {
	if (pollTimer) clearInterval(pollTimer);
});
