/**
 * Core novel metadata, chapter list, and chapter content extraction engine.
 * Works both inside browser DOM (content.js / offscreen) and under Node tests
 * with a lightweight DOM or jsdom-like document object.
 */

export const CHAPTER_TITLE_RE =
	/^(?:第[0-9一二三四五六七八九十百千万零〇两]+[章节回卷集部篇话]|Chapter\s*\d+|Ch\.?\s*\d+|\d{1,5}[.、\s:：-]+\S|楔子|序章|序言|引子|前言|尾声|终章|番外|后记)/i;

export const NEXT_PAGE_TEXT_RE = /^(?:下一页|下页|下一节|下一段|Next\s*Page)$/i;
export const NEXT_CHAPTER_TEXT_RE = /^(?:下一章|下章|Next\s*Chapter)$/i;
export const TOC_LINK_TEXT_RE = /^(?:目录|章节目录|返回目录|查看目录|全部章节|全文阅读|展开全部|Table of Contents)$/i;

export const DEFAULT_NOISE_PATTERNS = [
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
export function normalizeText(str) {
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
export function resolveUrl(href, baseUrl) {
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
export function canonicalUrl(rawUrl) {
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
export function isSameOrigin(urlA, urlB) {
	try {
		return new URL(urlA).origin === new URL(urlB).origin;
	} catch {
		return false;
	}
}

/**
 * Extract book metadata (title, author, cover/intro if present) from a page Document.
 */
export function extractBookMeta(doc, pageUrl) {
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
export function extractTocChapters(doc, baseUrl, customTocSelector = "") {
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
export function findTocNextPageUrl(doc, baseUrl) {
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
export function findTocPageUrl(doc, baseUrl) {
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
export function findChapterNavigation(doc, baseUrl) {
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
export function cleanContentElement(rootEl, options = {}) {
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
export function extractChapterContent(doc, options = {}) {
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
export function detectPageContext(doc, pageUrl, customSelectors = {}) {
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
