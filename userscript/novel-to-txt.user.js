// ==UserScript==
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
	"use strict";
	if (window.top !== window.self) return;

/**
 * Shared HTTP fetch + HTML charset decoding helper (UTF-8 / GBK / GB18030 / Big5).
 * Many Chinese novel websites serve pages in GBK/GB18030 without proper HTTP headers.
 */

function detectCharsetFromBytes(bytes, contentType = "") {
	const headerMatch = contentType.match(/charset\s*=\s*["']?([a-zA-Z0-9_-]+)/i);
	if (headerMatch) {
		return normalizeCharset(headerMatch[1]);
	}

	// Scan first 4KB ASCII for <meta charset="..."> or <meta http-equiv="Content-Type" content="...charset=...">
	const headSlice = bytes.subarray(0, Math.min(bytes.length, 4096));
	let headAscii = "";
	for (let i = 0; i < headSlice.length; i++) {
		headAscii += String.fromCharCode(headSlice[i] & 0x7f);
	}

	const metaCharset = headAscii.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9_-]+)/i);
	if (metaCharset) {
		return normalizeCharset(metaCharset[1]);
	}
	return "utf-8";
}

function normalizeCharset(raw) {
	const c = (raw || "utf-8").trim().toLowerCase();
	if (c === "gb2312" || c === "gbk" || c === "x-gbk" || c === "gb_2312-80") {
		return "gb18030";
	}
	if (c === "utf8") return "utf-8";
	return c;
}

function decodeHtmlBuffer(arrayBuffer, contentType = "") {
	const bytes = new Uint8Array(arrayBuffer);
	const charset = detectCharsetFromBytes(bytes, contentType);
	try {
		return new TextDecoder(charset).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

/**
 * Core novel metadata, chapter list, and chapter content extraction engine.
 * Works both inside browser DOM (content.js / offscreen) and under Node tests
 * with a lightweight DOM or jsdom-like document object.
 */

const CHAPTER_TITLE_RE =
	/^(?:第[0-9一二三四五六七八九十百千万零〇两]+[章节回卷集部篇话]|Chapter\s*\d+|Ch\.?\s*\d+|\d{1,5}[.、\s:：-]+\S|楔子|序章|序言|引子|前言|尾声|终章|番外|后记)/i;

const NEXT_PAGE_TEXT_RE = /^(?:下一页|下页|下一节|下一段|Next\s*Page)$/i;
const NEXT_CHAPTER_TEXT_RE = /^(?:下一章|下章|Next\s*Chapter)$/i;
const TOC_LINK_TEXT_RE = /^(?:目录|章节目录|返回目录|查看目录|全部章节|全文阅读|展开全部|Table of Contents)$/i;

const DEFAULT_NOISE_PATTERNS = [
	/^(?:请记住本站域名|本站最新域名|天才一秒记住|手机版阅读网址|推荐阅读|相关推荐|热门小说|最新章节|上一章|下一章|下一页|下页|返回目录|加入书签|投推荐票|章节报错|温馨提示|求收藏|求推荐|求月票)$/i,
	/^(?:请记住本站域名|本站最新域名|天才一秒记住|手机版阅读网址|请收藏本站|浏览器搜索|点击下一页继续阅读)[:：\s]*.*$/i,
	/(?:笔趣阁|biquge|顶点小说|飘天文学|新笔趣阁|思路客|求书网).{0,20}(?:最快更新|最新章节|无弹窗|全文阅读|记住域名)/i,
	/^(?:https?:\/\/|www\.)\S{4,}$/i,
	/^\(?(?:本章完|未完待续|求订阅|求打赏|ps[:：].{0,5})\)?$/i,
	/^(?:天才一秒记住|一秒记住).{0,30}(?:地址|域名|网址)/i,
];

const AD_CLASS_ID_RE =
	/(?:^|[-_])(ad|ads|advert|banner|comment|comments|footer|header|nav|navbar|sidebar|aside|menu|recommend|related|share|social|popup|modal|toolbar|copyright|breadcrumb|pagination|pager|btn|button|tips)(?:$|[-_])/i;

const KNOWN_CONTENT_SELECTORS = [
	"#chaptercontent",
	"#content",
	"#txt",
	"#BookText",
	"#booktext",
	"#nr1",
	"#nr",
	"#chapter-content",
	"#read-content",
	"#article",
	'[id^="postmessage_"]',
	".t_f",
	".read-content",
	".chapter-content",
	".content-body",
	".showtxt",
	".novel-content",
	".txtnav",
	".reader-content",
	"article .content",
	"article",
	"pre",
];

const KNOWN_TOC_CONTAINERS = [
	"#list",
	"#chapterlist",
	"#chapters",
	"#catalog",
	"#dir",
	".listmain",
	".chapter-list",
	".chapters",
	".catalog",
	".volume-list",
	".book-list",
	"#ul_all_chapters",
	".mulu",
];

const BAD_LINK_HREF_RE = /^(?:javascript:|mailto:|tel:|#$)/i;
const BAD_LINK_TEXT_RE =
	/^(?:首页|书架|登录|注册|搜索|排行|分类|全本|完本|推荐|书库|留言|报错|举报|加入书签|投推荐票|打赏|评论|上一页|下一页|尾页|首页|末页|返回顶部|展开|收起|更多|阅读|开始阅读|立即阅读|txt下载|下载txt)$/i;

/**
 * Normalize whitespace and clean invisible control chars.
 */
function normalizeText(str) {
	if (!str) return "";
	return str
		.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
		.replace(/\u00A0/g, " ")
		.replace(/\r\n?/g, "\n")
		.trim();
}

/**
 * Resolve potentially relative URL safely against baseUrl.
 */
function resolveUrl(href, baseUrl) {
	if (!href) return "";
	const trimmed = href.trim();
	if (!trimmed || BAD_LINK_HREF_RE.test(trimmed)) return "";
	try {
		return new URL(trimmed, baseUrl).href;
	} catch {
		return "";
	}
}

/**
 * Strip hash and normalize URL for deduplication.
 */
function canonicalUrl(rawUrl) {
	try {
		const u = new URL(rawUrl);
		u.hash = "";
		return u.href;
	} catch {
		return rawUrl || "";
	}
}

/**
 * Check if two URLs share the same origin (or same site host).
 */
function isSameOrigin(urlA, urlB) {
	try {
		return new URL(urlA).origin === new URL(urlB).origin;
	} catch {
		return false;
	}
}

/**
 * Extract book metadata (title, author, cover/intro if present) from a page Document.
 */
function extractBookMeta(doc, pageUrl) {
	const metaTitle =
		doc.querySelector('meta[property="og:novel:book_name"]')?.getAttribute("content") ||
		doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ||
		"";
	const metaAuthor =
		doc.querySelector('meta[property="og:novel:author"]')?.getAttribute("content") ||
		doc.querySelector('meta[name="author"]')?.getAttribute("content") ||
		"";

	let title = normalizeText(metaTitle);
	if (!title) {
		const h1 = doc.querySelector("h1");
		title = normalizeText(h1?.textContent || "");
	}
	if (!title) {
		title = normalizeText(doc.title || "")
			.replace(/\s*[-_|–—]\s*(?:最新章节|全文阅读|无弹窗|笔趣阁|起点|小说).*$/i, "")
			.replace(/(?:最新章节|目录|全文阅读).*$/i, "")
			.trim();
	}
	// Strip chapter suffix if user is on a chapter reading page and title has "书名 - 第X章"
	if (title && CHAPTER_TITLE_RE.test(title)) {
		const docTitle = normalizeText(doc.title || "");
		const parts = docTitle.split(/\s*[-_|–—]\s*/).filter(Boolean);
		const bookPart = parts.find((p) => !CHAPTER_TITLE_RE.test(p) && p.length >= 2 && p.length <= 40);
		if (bookPart) title = bookPart;
	}

	let author = normalizeText(metaAuthor);
	if (!author) {
		const authorEl = doc.querySelector(
			'[class*="author"], [id*="author"], .book-info p, #info p, .info span'
		);
		const raw = normalizeText(authorEl?.textContent || "");
		const m = raw.match(/(?:作\s*者|Author)\s*[:：]\s*([^\s/|｜,，\n]{1,30})/i);
		if (m) author = m[1];
	}
	if (!author) {
		const bodyText = normalizeText(doc.body?.textContent || "").slice(0, 1500);
		const m = bodyText.match(/(?:作\s*者|Author)\s*[:：]\s*([^\s/|｜,，\n]{1,30})/i);
		if (m) author = m[1];
	}

	return {
		title: title || "未命名小说",
		author: author || "未知作者",
		sourceUrl: pageUrl,
	};
}

/**
 * Score a candidate link list as a novel table-of-contents container.
 */
function scoreLinkGroup(links, baseUrl) {
	if (!links || links.length < 3) return null;
	const seen = new Set();
	const chapters = [];
	let chapterTitleHits = 0;

	for (const a of links) {
		const text = normalizeText(a.textContent || "");
		if (!text || text.length > 90 || BAD_LINK_TEXT_RE.test(text)) continue;
		const url = resolveUrl(a.getAttribute("href"), baseUrl);
		if (!url || !isSameOrigin(url, baseUrl)) continue;
		const key = canonicalUrl(url);
		if (key === canonicalUrl(baseUrl)) continue;
		if (seen.has(key)) continue;
		seen.add(key);

		if (CHAPTER_TITLE_RE.test(text)) {
			chapterTitleHits++;
		}
		chapters.push({ title: text, url: key });
	}

	if (chapters.length < 3) return null;
	const chapterRatio = chapterTitleHits / chapters.length;
	// Require chapter-style titles if link group is small (3-4 links) so random 3-link nav bars don't match
	if (chapters.length < 5 && chapterTitleHits < 2) return null;
	// Prefer longer lists with higher chapter title match ratio
	const score = chapters.length * (0.4 + chapterRatio * 1.6);
	return { score, chapters, chapterRatio };
}

/**
 * Check whether links belong to navigation/header/footer areas we should skip.
 */
function isInChromeContainer(el) {
	let cur = el;
	while (cur && cur.tagName) {
		const tag = cur.tagName.toLowerCase();
		if (tag === "nav" || tag === "header" || tag === "footer") return true;
		const idClass = `${cur.id || ""} ${typeof cur.className === "string" ? cur.className : ""}`;
		if (/(?:^|\s)(?:nav|navbar|header|footer|breadcrumb|recommend|hot-books)(?:\s|$)/i.test(idClass)) {
			return true;
		}
		cur = cur.parentElement;
	}
	return false;
}

/**
 * Extract table-of-contents chapters from the current document.
 * Supports optional custom CSS selector override.
 */
function extractTocChapters(doc, baseUrl, customTocSelector = "") {
	if (customTocSelector) {
		const el = doc.querySelector(customTocSelector);
		if (el) {
			const res = scoreLinkGroup(Array.from(el.querySelectorAll("a[href]")), baseUrl);
			if (res) return { chapters: res.chapters, matchedSelector: customTocSelector };
		}
	}

	// 1. Try known TOC container selectors first
	let best = null;
	for (const sel of KNOWN_TOC_CONTAINERS) {
		const nodes = doc.querySelectorAll(sel);
		for (const node of nodes) {
			const links = Array.from(node.querySelectorAll("a[href]"));
			const res = scoreLinkGroup(links, baseUrl);
			if (res && (!best || res.score > best.score)) {
				best = { ...res, matchedSelector: sel };
			}
		}
	}
	if (best && best.chapters.length >= 10) {
		return { chapters: best.chapters, matchedSelector: best.matchedSelector };
	}

	// 2. Generic heuristic: inspect all containers (ul, ol, dl, div, section, table, td, pre)
	const containers = doc.querySelectorAll("ul, ol, dl, div, section, table, td, pre");
	for (const container of containers) {
		if (isInChromeContainer(container)) continue;
		const links = Array.from(container.querySelectorAll("a[href]")).filter(
			(a) => !isInChromeContainer(a)
		);
		if (links.length < 3) continue;

		// Penalize giant wrapper containers like <body> or main page shell by checking link-to-text density
		const res = scoreLinkGroup(links, baseUrl);
		if (!res) continue;

		// Prefer the tightest container that still holds the bulk of the chapter links
		const totalTextLen = normalizeText(container.textContent || "").length || 1;
		const linkTextLen = links.reduce((sum, a) => sum + normalizeText(a.textContent || "").length, 0);
		const density = linkTextLen / totalTextLen;
		const adjustedScore = res.score * (0.5 + Math.min(1, density));

		if (!best || adjustedScore > best.score) {
			best = { ...res, score: adjustedScore, matchedSelector: "" };
		}
	}

	// 3. Fallback: page-wide chapter-title matching links
	if (!best) {
		const allLinks = Array.from(doc.querySelectorAll("a[href]")).filter((a) => {
			if (isInChromeContainer(a)) return false;
			return CHAPTER_TITLE_RE.test(normalizeText(a.textContent || ""));
		});
		const res = scoreLinkGroup(allLinks, baseUrl);
		if (res) {
			best = { ...res, matchedSelector: "" };
		}
	}

	return {
		chapters: best ? best.chapters : [],
		matchedSelector: best ? best.matchedSelector : "",
	};
}

/**
 * Find pagination link on a TOC page (e.g. "下一页" for paginated chapter lists).
 */
function findTocNextPageUrl(doc, baseUrl) {
	const links = Array.from(doc.querySelectorAll("a[href]"));
	for (const a of links) {
		const text = normalizeText(a.textContent || "");
		if (NEXT_PAGE_TEXT_RE.test(text) || /^下[一]?页$/i.test(text)) {
			const url = resolveUrl(a.getAttribute("href"), baseUrl);
			if (url && isSameOrigin(url, baseUrl) && canonicalUrl(url) !== canonicalUrl(baseUrl)) {
				return canonicalUrl(url);
			}
		}
	}
	// Check <select> pagination or rel="next"
	const relNext = doc.querySelector('link[rel="next"], a[rel="next"]');
	if (relNext) {
		const url = resolveUrl(relNext.getAttribute("href"), baseUrl);
		if (url && isSameOrigin(url, baseUrl) && canonicalUrl(url) !== canonicalUrl(baseUrl)) {
			return canonicalUrl(url);
		}
	}
	return "";
}

/**
 * Locate TOC URL if user opened a chapter reading page instead of the TOC page.
 */
function findTocPageUrl(doc, baseUrl) {
	const links = Array.from(doc.querySelectorAll("a[href]"));
	for (const a of links) {
		const text = normalizeText(a.textContent || "");
		if (TOC_LINK_TEXT_RE.test(text)) {
			const url = resolveUrl(a.getAttribute("href"), baseUrl);
			if (url && isSameOrigin(url, baseUrl) && canonicalUrl(url) !== canonicalUrl(baseUrl)) {
				return canonicalUrl(url);
			}
		}
	}
	return "";
}

/**
 * Find "next page within the same chapter" vs "next chapter" URLs.
 */
function findChapterNavigation(doc, baseUrl) {
	let nextPageUrl = "";
	let nextChapterUrl = "";

	const links = Array.from(doc.querySelectorAll("a[href]"));
	for (const a of links) {
		const text = normalizeText(a.textContent || "");
		const href = a.getAttribute("href");
		const url = resolveUrl(href, baseUrl);
		if (!url || !isSameOrigin(url, baseUrl)) continue;
		const clean = canonicalUrl(url);
		if (clean === canonicalUrl(baseUrl)) continue;

		if (!nextPageUrl && NEXT_PAGE_TEXT_RE.test(text)) {
			nextPageUrl = clean;
		} else if (!nextChapterUrl && NEXT_CHAPTER_TEXT_RE.test(text)) {
			nextChapterUrl = clean;
		}
	}

	// Some sites use URL suffix like 12345_2.html for multi-page chapters even if labeled "下一章" or "下一页"
	if (!nextPageUrl && nextChapterUrl) {
		const curPath = new URL(baseUrl).pathname;
		const nextPath = new URL(nextChapterUrl).pathname;
		const curBase = curPath.replace(/(?:_\d+)?(\.\w+)?$/, "");
		if (nextPath.startsWith(curBase + "_")) {
			nextPageUrl = nextChapterUrl;
			nextChapterUrl = "";
		}
	}

	return { nextPageUrl, nextChapterUrl };
}

/**
 * Clean HTML element into clean paragraphs, stripping scripts/ads/hidden nodes/noise lines.
 */
function cleanContentElement(rootEl, options = {}) {
	const { removeNoiseLines = true, customNoisePatterns = [] } = options;
	if (!rootEl) return "";

	const clone = rootEl.cloneNode(true);
	const trashSelectors = [
		"script",
		"style",
		"noscript",
		"iframe",
		"ins",
		"svg",
		"button",
		"input",
		"select",
		"textarea",
		"form",
		"nav",
		"aside",
		'[style*="display:none"]',
		'[style*="display: none"]',
		'[hidden]',
	];
	for (const sel of trashSelectors) {
		clone.querySelectorAll(sel).forEach((el) => el.remove());
	}

	// Remove elements whose class/id strongly indicates ads/navigation
	clone.querySelectorAll("*").forEach((el) => {
		const idClass = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
		if (AD_CLASS_ID_RE.test(idClass)) {
			// Guard: do not drop if it holds huge amounts of paragraph text unless clearly a nav bar
			const textLen = normalizeText(el.textContent || "").length;
			const linkTextLen = Array.from(el.querySelectorAll("a")).reduce(
				(s, a) => s + normalizeText(a.textContent || "").length,
				0
			);
			if (textLen < 200 || linkTextLen / (textLen || 1) > 0.5) {
				el.remove();
			}
		}
	});

	// Remove link-heavy blocks (e.g. related posts, reply link lists, nav bars) inside the content container
	clone.querySelectorAll("div, ul, ol, table, p").forEach((el) => {
		const textLen = normalizeText(el.textContent || "").length;
		if (textLen === 0) return;
		const links = Array.from(el.querySelectorAll("a"));
		if (links.length < 3) return;
		const linkTextLen = links.reduce((s, a) => s + normalizeText(a.textContent || "").length, 0);
		if (linkTextLen / textLen > 0.65 && textLen - linkTextLen < 120) {
			el.remove();
		}
	});

	// Convert <br> and block tags to explicit line breaks
	clone.querySelectorAll("br").forEach((br) => {
		br.replaceWith(clone.ownerDocument.createTextNode("\n"));
	});
	const blockTags = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "blockquote", "section", "tr"]);
	clone.querySelectorAll("*").forEach((el) => {
		if (blockTags.has(el.tagName.toLowerCase())) {
			el.appendChild(clone.ownerDocument.createTextNode("\n"));
		}
	});

	const rawText = clone.textContent || "";
	const noiseMatchers = [...DEFAULT_NOISE_PATTERNS, ...customNoisePatterns];

	const lines = rawText
		.replace(/\r\n?/g, "\n")
		.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
		.replace(/\u00A0/g, " ")
		.split("\n")
		.map((line) => {
			let s = line.replace(/[ \t\u3000]+/g, " ").trim();
			if (removeNoiseLines && s) {
				s = s
					.replace(/[\(（]?(?:本章完|未完待续|求订阅|求月票|求推荐)[\)）]?\s*$/gi, "")
					.replace(/(?:请记住本站域名|本站最新域名|天才一秒记住)[^。！？\n]{0,40}$/gi, "")
					.trim();
			}
			return s;
		})
		.filter((line) => {
			if (!line) return false;
			if (removeNoiseLines && noiseMatchers.some((re) => re.test(line))) return false;
			return true;
		});

	// Collapse accidental repeated blank/duplicate consecutive lines
	const deduped = [];
	for (const line of lines) {
		if (deduped.length > 0 && deduped[deduped.length - 1] === line && line.length < 60) {
			continue;
		}
		deduped.push(line);
	}

	return deduped.join("\n\n");
}

/**
 * Calculate prose density score for a DOM element (Readability-inspired).
 */
function scoreContentCandidate(el) {
	if (!el) return -1;
	const tag = el.tagName ? el.tagName.toLowerCase() : "";
	if (["script", "style", "nav", "header", "footer", "aside", "ul", "ol"].includes(tag)) {
		return -1;
	}
	const idClass = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
	if (AD_CLASS_ID_RE.test(idClass) && !/(?:content|article|txt|chapter|postmessage)/i.test(idClass)) {
		return -1;
	}

	const text = normalizeText(el.textContent || "");
	if (text.length < 15) return -1;

	const links = Array.from(el.querySelectorAll("a"));
	const linkTextLen = links.reduce((sum, a) => sum + normalizeText(a.textContent || "").length, 0);
	const nonLinkLen = Math.max(0, text.length - linkTextLen);
	const linkDensity = linkTextLen / (text.length || 1);
	// Reject link lists unless there is a large body of prose alongside links (common in BBS/forum threads)
	if (linkDensity > 0.45 && nonLinkLen < 500) return -1;

	// Count Chinese/English punctuation marks as strong signal of prose paragraphs
	const punctuationCount = (text.match(/[，。！？；：“”‘’,.!?;:"']/g) || []).length;
	const brCount = el.querySelectorAll("br, p").length;

	let score = nonLinkLen + punctuationCount * 12 + brCount * 15 - linkTextLen * 0.4;
	if (/(?:content|chapter|txt|article|read|nr|postmessage|t_f)/i.test(idClass)) {
		score *= 1.35;
	}
	if (tag === "pre") score *= 1.25;
	// Prefer tighter inner containers over outer <body> / <table> wrappers
	if (tag === "body") score *= 0.25;
	if (tag === "table") score *= 0.6;
	return score;
}

/**
 * Extract chapter title and cleaned prose text from a chapter page Document.
 */
function extractChapterContent(doc, options = {}) {
	const { customContentSelector = "", removeNoiseLines = true } = options;

	let title = "";
	const h1 = doc.querySelector("h1, .bookname h1, .chapter-title, #chapter-title, .title, #thread_subject");
	if (h1) title = normalizeText(h1.textContent || "");
	if (!title) {
		title = normalizeText(doc.title || "").split(/\s*[-_|–—]\s*/)[0] || "";
	}

	let contentEl = null;
	if (customContentSelector) {
		contentEl = doc.querySelector(customContentSelector);
	}

	if (!contentEl) {
		for (const sel of KNOWN_CONTENT_SELECTORS) {
			const candidate = doc.querySelector(sel);
			if (candidate && scoreContentCandidate(candidate) > 20) {
				contentEl = candidate;
				break;
			}
		}
	}

	if (!contentEl) {
		let bestScore = -1;
		const candidates = doc.querySelectorAll("article, main, section, pre, td, div, p");
		for (const el of candidates) {
			const s = scoreContentCandidate(el);
			if (s > bestScore) {
				bestScore = s;
				contentEl = el;
			}
		}
	}

	let text = cleanContentElement(contentEl, { removeNoiseLines });

	// Remove duplicated chapter title at the very beginning of content
	if (title && text) {
		const firstLineEnd = text.indexOf("\n");
		const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
		if (normalizeText(firstLine) === title) {
			text = firstLineEnd === -1 ? "" : text.slice(firstLineEnd + 1).trim();
		}
	}

	return { title, text };
}

/**
 * Classify what kind of page the user is currently viewing.
 */
function detectPageContext(doc, pageUrl, customSelectors = {}) {
	const meta = extractBookMeta(doc, pageUrl);
	const tocResult = extractTocChapters(doc, pageUrl, customSelectors.tocSelector || "");
	const tocNextPageUrl = findTocNextPageUrl(doc, pageUrl);
	const tocPageUrl = findTocPageUrl(doc, pageUrl);
	const chapterContent = extractChapterContent(doc, {
		customContentSelector: customSelectors.contentSelector || "",
	});
	const nav = findChapterNavigation(doc, pageUrl);

	let pageType = "unknown";
	if (tocResult.chapters.length >= 10) {
		pageType = "toc";
	} else if (chapterContent.text.length >= 300) {
		pageType = "chapter";
	} else if (tocResult.chapters.length >= 3) {
		pageType = "toc";
	}

	return {
		pageType,
		meta,
		chapters: tocResult.chapters,
		matchedTocSelector: tocResult.matchedSelector,
		tocNextPageUrl,
		tocPageUrl,
		chapterPreview: chapterContent,
		nextChapterUrl: nav.nextChapterUrl,
		nextPageUrl: nav.nextPageUrl,
	};
}

/**
 * Assemble downloaded chapters into a clean, reader-friendly UTF-8 TXT file.
 */

const CHINESE_NUM_CHAPTER_RE = /^第[0-9一二三四五六七八九十百千万零〇两]+[章节回卷集部篇话]/;
const EN_CHAPTER_RE = /^(?:Chapter|Ch\.?)\s*\d+/i;

/**
 * Sanitize filename for Windows/macOS/Linux filesystems.
 */
function sanitizeFileName(name) {
	const cleaned = (name || "未命名小说")
		.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/[. ]+$/, "");
	return cleaned.slice(0, 80) || "未命名小说";
}

/**
 * Ensure chapter heading is cleanly recognizable by local TXT readers
 * (e.g. 静读天下, Legado, 多看, Calibre, iReader) for automatic TOC splitting.
 */
function formatChapterHeading(rawTitle, index) {
	const title = (rawTitle || "").replace(/\s+/g, " ").trim();
	if (!title) return `第${index + 1}章`;
	if (
		CHINESE_NUM_CHAPTER_RE.test(title) ||
		EN_CHAPTER_RE.test(title) ||
		/^(?:楔子|序章|序言|引子|前言|尾声|终章|番外|后记)/.test(title)
	) {
		return title;
	}
	const numMatch = title.match(/^(\d{1,5})[.、:\s-]+(.+)$/);
	if (numMatch) {
		return `第${numMatch[1]}章 ${numMatch[2].trim()}`;
	}
	return `第${index + 1}章 ${title}`;
}

/**
 * Build complete TXT content string from book metadata and ordered chapters.
 */
function buildNovelTxt(book, chapters, options = {}) {
	const {
		indentParagraphs = true,
		includeHeader = true,
		includeMissingPlaceholder = true,
		lineEnding = "\r\n",
	} = options;

	const parts = [];
	if (includeHeader) {
		parts.push(
			`《${book.title || "未命名小说"}》`,
			`作者：${book.author || "未知作者"}`,
			`来源：${book.sourceUrl || ""}`,
			`导出时间：${formatLocalTime(new Date())}`,
			`章节数：${chapters.length}`,
			"========================================",
			""
		);
	}

	chapters.forEach((ch, idx) => {
		const heading = formatChapterHeading(ch.title, idx);
		parts.push(heading, "");

		if (ch.status === "done" && ch.text) {
			const paras = ch.text
				.split(/\n{2,}/)
				.map((p) => p.replace(/\n+/g, " ").trim())
				.filter(Boolean);
			for (const p of paras) {
				parts.push(indentParagraphs ? `　　${p}` : p);
				parts.push("");
			}
		} else if (includeMissingPlaceholder) {
			parts.push(
				`[本章下载失败或内容为空${ch.error ? `：${ch.error}` : ""}${ch.url ? ` (${ch.url})` : ""}]`,
				""
			);
		}
		parts.push("");
	});

	return parts.join(lineEnding);
}

function formatLocalTime(date) {
	const pad = (n) => String(n).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
		date.getHours()
	)}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}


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
								const ctMatch = (res.responseHeaders || "").match(/content-type:\s*([^\r\n]+)/i);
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
		const blob = new Blob([(withBom ? "\uFEFF" : "") + content], { type: "text/plain;charset=utf-8" });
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
		style.textContent = `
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
		`;
		document.head.appendChild(style);

		const fab = document.createElement("button");
		fab.id = "ntx-fab";
		fab.textContent = "下TXT";
		document.body.appendChild(fab);

		const panel = document.createElement("div");
		panel.id = "ntx-panel";
		panel.innerHTML = `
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
		`;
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
					const text = chunks.join("\n\n").trim();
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
