/**
 * Assemble downloaded chapters into a clean, reader-friendly UTF-8 TXT file.
 */

const CHINESE_NUM_CHAPTER_RE = /^第[0-9一二三四五六七八九十百千万零〇两]+[章节回卷集部篇话]/;
const EN_CHAPTER_RE = /^(?:Chapter|Ch\.?)\s*\d+/i;

/**
 * Sanitize filename for Windows/macOS/Linux filesystems.
 */
export function sanitizeFileName(name) {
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
export function formatChapterHeading(rawTitle, index) {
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
export function buildNovelTxt(book, chapters, options = {}) {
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
