import assert from "node:assert/strict";
import { test } from "node:test";
import { buildNovelTxt, formatChapterHeading, sanitizeFileName } from "../lib/txt-builder.js";
import { decodeHtmlBuffer, detectCharsetFromBytes } from "../lib/charset.js";
import {
	detectPageContext,
	extractBookMeta,
	extractChapterContent,
	extractTocChapters,
	findChapterNavigation,
} from "../lib/extractor.js";

/**
 * Minimal DOM implementation sufficient to exercise all DOM traversal,
 * querySelector / querySelectorAll, cloneNode, remove, replaceWith in Node.
 */
class MiniTextNode {
	constructor(text, ownerDocument) {
		this.nodeType = 3;
		this.data = text;
		this.ownerDocument = ownerDocument;
		this.parentElement = null;
	}
	get textContent() {
		return this.data;
	}
	cloneNode() {
		return new MiniTextNode(this.data, this.ownerDocument);
	}
	remove() {
		if (!this.parentElement) return;
		this.parentElement.childNodes = this.parentElement.childNodes.filter((n) => n !== this);
		this.parentElement = null;
	}
}

class MiniElement {
	constructor(tagName, attrs = {}, ownerDocument = null) {
		this.nodeType = 1;
		this.tagName = tagName.toUpperCase();
		this.attrs = { ...attrs };
		this.ownerDocument = ownerDocument;
		this.childNodes = [];
		this.parentElement = null;
	}
	get id() {
		return this.attrs.id || "";
	}
	get className() {
		return this.attrs.class || "";
	}
	getAttribute(name) {
		return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
	}
	appendChild(node) {
		node.parentElement = this;
		this.childNodes.push(node);
		return node;
	}
	prepend(node) {
		node.parentElement = this;
		this.childNodes.unshift(node);
	}
	remove() {
		if (!this.parentElement) return;
		this.parentElement.childNodes = this.parentElement.childNodes.filter((n) => n !== this);
		this.parentElement = null;
	}
	replaceWith(newNode) {
		if (!this.parentElement) return;
		const idx = this.parentElement.childNodes.indexOf(this);
		if (idx !== -1) {
			newNode.parentElement = this.parentElement;
			this.parentElement.childNodes[idx] = newNode;
			this.parentElement = null;
		}
	}
	get textContent() {
		return this.childNodes.map((c) => c.textContent).join("");
	}
	cloneNode(deep = false) {
		const copy = new MiniElement(this.tagName, this.attrs, this.ownerDocument);
		if (deep) {
			for (const c of this.childNodes) {
				copy.appendChild(c.cloneNode(true));
			}
		}
		return copy;
	}
	querySelectorAll(selectorStr) {
		const selectors = selectorStr.split(",").map((s) => s.trim()).filter(Boolean);
		const results = [];
		const walk = (node) => {
			for (const child of node.childNodes) {
				if (child.nodeType === 1) {
					if (selectors.some((sel) => matchSelector(child, sel))) {
						results.push(child);
					}
					walk(child);
				}
			}
		};
		walk(this);
		return results;
	}
	querySelector(selectorStr) {
		return this.querySelectorAll(selectorStr)[0] || null;
	}
}

function matchSinglePart(el, part) {
	if (part === "*") return true;
	let remaining = part;

	// Attribute selectors like [property="og:title"], [style*="display:none"], [href], [hidden]
	const attrMatches = [...remaining.matchAll(/\[([^\]=*]+)(?:([*^]?)=["']?([^"'\]]*)["']?)?\]/g)];
	remaining = remaining.replace(/\[[^\]]+\]/g, "");
	for (const [, attrName, op, expected] of attrMatches) {
		const val = el.getAttribute(attrName);
		if (val === null) return false;
		if (op === "" && expected !== undefined && val !== expected) return false;
		if (op === "*" && !val.includes(expected)) return false;
	}

	const idMatch = remaining.match(/#([a-zA-Z0-9_-]+)/);
	if (idMatch) {
		if (el.id !== idMatch[1]) return false;
		remaining = remaining.replace(/#[a-zA-Z0-9_-]+/, "");
	}

	const classMatches = [...remaining.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
	remaining = remaining.replace(/\.[a-zA-Z0-9_-]+/g, "");
	const clsList = el.className.split(/\s+/).filter(Boolean);
	for (const [, cls] of classMatches) {
		if (!clsList.includes(cls)) return false;
	}

	if (remaining && el.tagName.toLowerCase() !== remaining.toLowerCase()) {
		return false;
	}
	return true;
}

function matchSelector(el, selector) {
	const parts = selector.trim().split(/\s+/);
	if (parts.length === 1) return matchSinglePart(el, parts[0]);
	if (!matchSinglePart(el, parts[parts.length - 1])) return false;
	let cur = el.parentElement;
	for (let i = parts.length - 2; i >= 0; i--) {
		while (cur && !matchSinglePart(cur, parts[i])) {
			cur = cur.parentElement;
		}
		if (!cur) return false;
		cur = cur.parentElement;
	}
	return true;
}

function parseMiniHtml(html) {
	const doc = {
		title: "",
		head: null,
		body: null,
		createTextNode(t) {
			return new MiniTextNode(t, doc);
		},
		createElement(tag) {
			return new MiniElement(tag, {}, doc);
		},
		querySelector(sel) {
			return root.querySelector(sel);
		},
		querySelectorAll(sel) {
			return root.querySelectorAll(sel);
		},
	};
	const root = new MiniElement("html", {}, doc);
	const stack = [root];
	const voidTags = new Set(["meta", "link", "br", "hr", "img", "input"]);

	const tokenRe = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
	let m;
	while ((m = tokenRe.exec(html)) !== null) {
		if (m[4] !== undefined) {
			stack[stack.length - 1].appendChild(new MiniTextNode(m[4], doc));
			continue;
		}
		const isClose = m[1] === "/";
		const tag = m[2].toLowerCase();
		const attrStr = m[3] || "";

		if (isClose) {
			for (let i = stack.length - 1; i > 0; i--) {
				if (stack[i].tagName.toLowerCase() === tag) {
					if (tag === "title") {
						doc.title = stack[i].textContent;
					}
					stack.length = i;
					break;
				}
			}
			continue;
		}

		const attrs = {};
		const attrRe = /([a-zA-Z0-9:_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
		let am;
		while ((am = attrRe.exec(attrStr)) !== null) {
			attrs[am[1]] = am[2] ?? am[3] ?? am[4] ?? "";
		}
		const el = new MiniElement(tag, attrs, doc);
		stack[stack.length - 1].appendChild(el);
		if (tag === "head") doc.head = el;
		if (tag === "body") doc.body = el;

		const selfClosing = attrStr.trim().endsWith("/") || voidTags.has(tag);
		if (!selfClosing) {
			stack.push(el);
		}
	}
	return doc;
}

test("charset detection decodes GBK / GB18030 meta tag correctly", () => {
	const metaHtml = '<html><head><meta charset="gbk"><title>Test</title></head></html>';
	const bytes = new TextEncoder().encode(metaHtml);
	assert.equal(detectCharsetFromBytes(bytes, "text/html"), "gb18030");

	const utf8Html = decodeHtmlBuffer(bytes.buffer, "text/html; charset=utf-8");
	assert.ok(utf8Html.includes("Test"));
});

test("extractBookMeta and extractTocChapters parse typical novel TOC page", () => {
	const html = `
	<html>
	<head>
		<title>凡人修仙传最新章节 - 笔趣阁</title>
		<meta property="og:novel:book_name" content="凡人修仙传" />
		<meta property="og:novel:author" content="忘语" />
	</head>
	<body>
		<header><nav><a href="/home">首页</a><a href="/rank">排行</a></nav></header>
		<div id="list">
			<dl>
				<dd><a href="/book/1/1.html">第一章 山边小村</a></dd>
				<dd><a href="/book/1/2.html">第二章 青牛镇</a></dd>
				<dd><a href="/book/1/3.html">第三章 七玄门</a></dd>
				<dd><a href="/book/1/4.html">第四章 墨大夫</a></dd>
				<dd><a href="/book/1/5.html">第五章 长春功</a></dd>
				<dd><a href="/book/1/6.html">第六章 神秘小瓶</a></dd>
			</dl>
		</div>
		<div class="page"><a href="/book/1/index_2.html">下一页</a></div>
	</body>
	</html>`;
	const baseUrl = "https://example.com/book/1/";
	const doc = parseMiniHtml(html);

	const meta = extractBookMeta(doc, baseUrl);
	assert.equal(meta.title, "凡人修仙传");
	assert.equal(meta.author, "忘语");

	const toc = extractTocChapters(doc, baseUrl);
	assert.equal(toc.chapters.length, 6);
	assert.equal(toc.chapters[0].title, "第一章 山边小村");
	assert.equal(toc.chapters[0].url, "https://example.com/book/1/1.html");

	const ctx = detectPageContext(doc, baseUrl);
	assert.equal(ctx.pageType, "toc");
	assert.equal(ctx.tocNextPageUrl, "https://example.com/book/1/index_2.html");
});

test("extractChapterContent strips ads/scripts/noise and keeps clean prose", () => {
	const html = `
	<html>
	<head><title>第一章 山边小村 - 凡人修仙传</title></head>
	<body>
		<h1>第一章 山边小村</h1>
		<div class="nav"><a href="/book/1/">章节目录</a><a href="/book/1/2.html">下一章</a></div>
		<div id="content">
			<script>console.log("ad")</script>
			<div class="ad-banner">广告文字不应该出现</div>
			请记住本站域名：www.example.com<br><br>
			二愣子睁大着双眼，直直望着茅草屋顶，神色有些恍惚。<br><br>
			“我是韩立，今年十岁。”他心里默念了一声，翻身坐了起来。<br><br>
			天才一秒记住本站地址：https://example.com<br>
			<p>窗外阳光正好，山村里传来了鸡鸣犬吠。</p>
			(本章完)
		</div>
	</body>
	</html>`;
	const doc = parseMiniHtml(html);
	const res = extractChapterContent(doc);
	assert.equal(res.title, "第一章 山边小村");
	assert.ok(res.text.includes("二愣子睁大着双眼"));
	assert.ok(res.text.includes("窗外阳光正好"));
	assert.ok(!res.text.includes("广告文字"));
	assert.ok(!res.text.includes("请记住本站域名"));
	assert.ok(!res.text.includes("天才一秒记住"));
	assert.ok(!res.text.includes("本章完"));

	const nav = findChapterNavigation(doc, "https://example.com/book/1/1.html");
	assert.equal(nav.nextChapterUrl, "https://example.com/book/1/2.html");
});

test("buildNovelTxt formats headings, paragraphs, and handles failed chapters cleanly", () => {
	assert.equal(sanitizeFileName('凡人:修仙/传?*<>|'), "凡人_修仙_传_____");
	assert.equal(formatChapterHeading("12 初入江湖", 11), "第12章 初入江湖");
	assert.equal(formatChapterHeading("序章 风起", 0), "序章 风起");

	const txt = buildNovelTxt(
		{ title: "测试小说", author: "测试作者", sourceUrl: "https://example.com/1" },
		[
			{ title: "第一章 启程", status: "done", text: "第一段内容。\n\n第二段内容。" },
			{ title: "第二章 遇险", status: "failed", url: "https://example.com/1/2.html", error: "HTTP 503" },
		],
		{ indentParagraphs: true, lineEnding: "\n" }
	);

	assert.ok(txt.includes("《测试小说》"));
	assert.ok(txt.includes("作者：测试作者"));
	assert.ok(txt.includes("第一章 启程"));
	assert.ok(txt.includes("　　第一段内容。"));
	assert.ok(txt.includes("[本章下载失败或内容为空：HTTP 503 (https://example.com/1/2.html)]"));
});

test("extracts BBS/forum style thread page with <pre>/<td>/related-links noise", () => {
	const html = `
	<html>
	<head><title>长篇连载故事 - 留园论坛 cool18</title></head>
	<body>
		<table>
			<tr>
				<td class="show_content">
					<pre>
						这是论坛连载小说的第一段正文内容，主角走进了山谷之中，四周雾气弥漫，远方传来隐隐约约的钟声。

						第二段继续讲述他在客栈歇脚的经历，夜色渐深，窗外下起了细雨，一切都显得格外静谧。
					</pre>
					<div class="related">
						<a href="/bbs4/index.php?act=threadview&tid=1">相关帖子1</a>
						<a href="/bbs4/index.php?act=threadview&tid=2">相关帖子2</a>
						<a href="/bbs4/index.php?act=threadview&tid=3">相关帖子3</a>
						<a href="/bbs4/index.php?act=threadview&tid=4">相关帖子4</a>
					</div>
				</td>
			</tr>
		</table>
	</body>
	</html>`;
	const doc = parseMiniHtml(html);
	const res = extractChapterContent(doc);
	assert.ok(res.text.includes("这是论坛连载小说的第一段正文内容"));
	assert.ok(res.text.includes("第二段继续讲述他在客栈歇脚的经历"));
	assert.ok(!res.text.includes("相关帖子1"));
});
