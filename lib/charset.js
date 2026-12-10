/**
 * Shared HTTP fetch + HTML charset decoding helper (UTF-8 / GBK / GB18030 / Big5).
 * Many Chinese novel websites serve pages in GBK/GB18030 without proper HTTP headers.
 */

export function detectCharsetFromBytes(bytes, contentType = "") {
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

export function normalizeCharset(raw) {
	const c = (raw || "utf-8").trim().toLowerCase();
	if (c === "gb2312" || c === "gbk" || c === "x-gbk" || c === "gb_2312-80") {
		return "gb18030";
	}
	if (c === "utf8") return "utf-8";
	return c;
}

export function decodeHtmlBuffer(arrayBuffer, contentType = "") {
	const bytes = new Uint8Array(arrayBuffer);
	const charset = detectCharsetFromBytes(bytes, contentType);
	try {
		return new TextDecoder(charset).decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}
