#!/usr/bin/env node
/**
 * CLI entry point for downloading a novel URL to UTF-8 TXT.
 * Used as fallback if an older session doesn't have the download_novel_txt tool loaded.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { downloadNovelFromUrl } from "../lib/node-crawler.js";

function parseArgs(argv) {
	const args = {
		url: "",
		out: join(homedir(), "Downloads", "Novels"),
		title: "",
		author: "",
		toc: "",
		content: "",
		concurrency: 3,
		delayMs: 200,
		bom: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith("--") && !args.url) {
			args.url = a;
		} else if (a === "--out" && argv[i + 1]) {
			args.out = argv[++i];
		} else if (a === "--title" && argv[i + 1]) {
			args.title = argv[++i];
		} else if (a === "--author" && argv[i + 1]) {
			args.author = argv[++i];
		} else if (a === "--toc" && argv[i + 1]) {
			args.toc = argv[++i];
		} else if (a === "--content" && argv[i + 1]) {
			args.content = argv[++i];
		} else if (a === "--concurrency" && argv[i + 1]) {
			args.concurrency = Number(argv[++i]) || 3;
		} else if (a === "--delay" && argv[i + 1]) {
			args.delayMs = Number(argv[++i]) || 200;
		} else if (a === "--bom") {
			args.bom = true;
		}
	}
	return args;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!opts.url) {
		console.error("Usage: node cli.mjs <novel-url> [--out dir] [--title name] [--toc sel] [--content sel] [--bom]");
		process.exit(1);
	}
	const res = await downloadNovelFromUrl(opts.url, {
		outputDir: opts.out,
		customTitle: opts.title,
		customAuthor: opts.author,
		customTocSelector: opts.toc,
		customContentSelector: opts.content,
		concurrency: opts.concurrency,
		delayMs: opts.delayMs,
		withBom: opts.bom,
	});
	console.log(JSON.stringify(res, null, 2));
}

main().catch((err) => {
	console.error("ERROR:", err?.message || err);
	process.exit(1);
});
