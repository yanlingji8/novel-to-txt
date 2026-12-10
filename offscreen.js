/**
 * Offscreen HTML document for two tasks that MV3 Service Workers cannot do:
 * 1. Parse fetched HTML strings with native DOMParser (handling charset decoding too).
 * 2. Build large UTF-8 Blob URLs for chrome.downloads.download().
 */

import {
	extractBookMeta,
	extractTocChapters,
	findTocNextPageUrl,
	extractChapterContent,
	findChapterNavigation,
} from "./extractor.js";

function parseHtmlToDoc(html, url) {
	const parser = new DOMParser();
	const doc = parser.parseFromString(html, "text/html");
	const base = doc.createElement("base");
	base.href = url;
	doc.head?.prepend(base);
	return doc;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	if (message?.target !== "offscreen") return false;

	try {
		if (message.type === "PARSE_TOC_HTML") {
			const doc = parseHtmlToDoc(message.html, message.url);
			const meta = extractBookMeta(doc, message.url);
			const toc = extractTocChapters(doc, message.url, message.customTocSelector || "");
			const nextPageUrl = findTocNextPageUrl(doc, message.url);
			sendResponse({ ok: true, meta, chapters: toc.chapters, nextPageUrl });
			return false;
		}

		if (message.type === "PARSE_CHAPTER_HTML") {
			const doc = parseHtmlToDoc(message.html, message.url);
			const content = extractChapterContent(doc, {
				customContentSelector: message.customContentSelector || "",
				removeNoiseLines: message.removeNoiseLines !== false,
			});
			const nav = findChapterNavigation(doc, message.url);
			sendResponse({
				ok: true,
				title: content.title,
				text: content.text,
				nextPageUrl: nav.nextPageUrl,
				nextChapterUrl: nav.nextChapterUrl,
			});
			return false;
		}

		if (message.type === "CREATE_TXT_BLOB_URL") {
			const bom = message.withBom ? "\uFEFF" : "";
			const blob = new Blob([bom + message.text], { type: "text/plain;charset=utf-8" });
			const blobUrl = URL.createObjectURL(blob);
			sendResponse({ ok: true, blobUrl });
			return false;
		}

		if (message.type === "REVOKE_BLOB_URL") {
			if (message.blobUrl) URL.revokeObjectURL(message.blobUrl);
			sendResponse({ ok: true });
			return false;
		}
	} catch (err) {
		sendResponse({ ok: false, error: err?.message || String(err) });
	}
	return false;
});
