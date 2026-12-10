/**
 * Lightweight zero-dependency HTML-to-DOM parser in pure JavaScript.
 * Supports document.title, head, body, querySelector, querySelectorAll,
 * cloneNode, remove, replaceWith, textContent, getAttribute — enough to run
 * lib/extractor.js in Node.js (DSH Host plugin) without jsdom/cheerio.
 */

const VOID_TAGS = new Set([
	"area", "base", "br", "col", "embed", "hr", "img", "input",
	"link", "meta", "param", "source", "track", "wbr",
]);

const HTML_ENTITIES = {
	"&nbsp;": "\u00A0",
	"&lt;": "<",
	"&gt;": ">",
	"&amp;": "&",
	"&quot;": '"',
	"&#39;": "'",
	"&apos;": "'",
	"&ldquo;": "“",
	"&rdquo;": "”",
	"&lsquo;": "‘",
	"&rsquo;": "’",
	"&hellip;": "…",
	"&mdash;": "—",
	"&ndash;": "–",
};

export function decodeHtmlEntities(str) {
	if (!str || !str.includes("&")) return str || "";
	return str.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|[a-zA-Z0-9]+);/g, (full, hex, dec) => {
		if (hex) {
			const code = parseInt(hex, 16);
			return Number.isFinite(code) ? String.fromCodePoint(code) : full;
		}
		if (dec) {
			const code = parseInt(dec, 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : full;
		}
		return HTML_ENTITIES[full] || full;
	});
}

class TextNode {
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
		return new TextNode(this.data, this.ownerDocument);
	}
	remove() {
		if (!this.parentElement) return;
		this.parentElement.childNodes = this.parentElement.childNodes.filter((n) => n !== this);
		this.parentElement = null;
	}
}

class ElementNode {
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
		const key = name.toLowerCase();
		return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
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
		const copy = new ElementNode(this.tagName, this.attrs, this.ownerDocument);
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

	const attrMatches = [...remaining.matchAll(/\[([^\]=*]+)(?:([*^]?)=["']?([^"'\]]*)["']?)?\]/g)];
	remaining = remaining.replace(/\[[^\]]+\]/g, "");
	for (const [, attrName, op, expected] of attrMatches) {
		const val = el.getAttribute(attrName);
		if (val === null) return false;
		if (op === "" && expected !== undefined && val !== expected) return false;
		if (op === "*" && !val.includes(expected)) return false;
		if (op === "^" && !val.startsWith(expected)) return false;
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

export function parseHtml(html) {
	const doc = {
		title: "",
		head: null,
		body: null,
		createTextNode(t) {
			return new TextNode(t, doc);
		},
		createElement(tag) {
			return new ElementNode(tag, {}, doc);
		},
		querySelector(sel) {
			return root.querySelector(sel);
		},
		querySelectorAll(sel) {
			return root.querySelectorAll(sel);
		},
	};
	const root = new ElementNode("html", {}, doc);
	const stack = [root];

	// Strip HTML comments and raw script/style bodies so '<' inside JS doesn't confuse tag parser
	const cleaned = (html || "")
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "<script></script>")
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "<style></style>");

	const tokenRe = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
	let m;
	while ((m = tokenRe.exec(cleaned)) !== null) {
		if (m[4] !== undefined) {
			const decoded = decodeHtmlEntities(m[4]);
			stack[stack.length - 1].appendChild(new TextNode(decoded, doc));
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
			const rawVal = am[2] ?? am[3] ?? am[4] ?? "";
			attrs[am[1].toLowerCase()] = decodeHtmlEntities(rawVal);
		}
		const el = new ElementNode(tag, attrs, doc);
		stack[stack.length - 1].appendChild(el);
		if (tag === "head") doc.head = el;
		if (tag === "body") doc.body = el;

		const selfClosing = attrStr.trim().endsWith("/") || VOID_TAGS.has(tag);
		if (!selfClosing) {
			stack.push(el);
		}
	}
	return doc;
}
