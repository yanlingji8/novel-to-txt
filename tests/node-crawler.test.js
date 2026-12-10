import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { downloadNovelFromUrl } from "../lib/node-crawler.js";

test("node-crawler downloads full novel from local mock HTTP server to UTF-8 TXT", async () => {
	const pages = {
		"/book/": `<!doctype html><html><head>
			<title>测试修仙传 - 目录</title>
			<meta property="og:novel:book_name" content="测试修仙传" />
			<meta property="og:novel:author" content="测试君" />
		</head><body>
			<div id="list">
				<a href="/book/1.html">第一章 灵根初现</a>
				<a href="/book/2.html">第二章 踏入仙途</a>
				<a href="/book/3.html">第三章 宗门大比</a>
				<a href="/book/4.html">第四章 秘境开启</a>
				<a href="/book/5.html">第五章 筑基丹成</a>
			</div>
		</body></html>`,
		"/book/1.html": `<html><body><h1>第一章 灵根初现</h1><div id="content">这是第一章正文，山风吹过青石板路，少年睁开了双眼。<p>他决定离开山村。</p><a href="/book/1_2.html">下一页</a></div></body></html>`,
		"/book/1_2.html": `<html><body><h1>第一章 灵根初现</h1><div id="content">这是第一章第二页续文，远方钟声悠扬，修仙之路正式开启。</div></body></html>`,
		"/book/2.html": `<html><body><h1>第二章 踏入仙途</h1><div id="content">第二章内容非常丰富，他一路向东，走过了千山万水，终于看见了云雾缭绕的仙山。请记住本站域名：www.test.com</div></body></html>`,
		"/book/3.html": `<html><body><h1>第三章 宗门大比</h1><div id="content">第三章内容同样精彩，擂台之上剑光闪烁，众人惊叹不已，纷纷叫好。</div></body></html>`,
		"/book/4.html": `<html><body><h1>第四章 秘境开启</h1><div id="content">第四章秘境之中灵气充沛，奇珍异宝随处可见，正是机缘所在。</div></body></html>`,
		"/book/5.html": `<html><body><h1>第五章 筑基丹成</h1><div id="content">第五章丹炉轻震，九转筑基丹终于出炉，香气四溢，直冲云霄。(本章完)</div></body></html>`,
	};

	const server = createServer((req, res) => {
		const html = pages[req.url];
		if (!html) {
			res.writeHead(404);
			res.end("Not found");
			return;
		}
		res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
		res.end(html);
	});

	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	const outDir = await mkdtemp(join(tmpdir(), "novel-dl-test-"));

	try {
		const res = await downloadNovelFromUrl(`http://127.0.0.1:${port}/book/`, {
			outputDir: outDir,
			concurrency: 2,
			delayMs: 0,
		});

		assert.equal(res.book.title, "测试修仙传");
		assert.equal(res.book.author, "测试君");
		assert.equal(res.totalChapters, 5);
		assert.equal(res.doneChapters, 5);
		assert.equal(res.failedChapters, 0);

		const txt = await readFile(res.filePath, "utf8");
		assert.ok(txt.includes("《测试修仙传》"));
		assert.ok(txt.includes("这是第一章正文"));
		assert.ok(txt.includes("这是第一章第二页续文"));
		assert.ok(txt.includes("第五章 筑基丹成"));
		assert.ok(!txt.includes("请记住本站域名"));
		assert.ok(!txt.includes("本章完"));
	} finally {
		server.close();
		await rm(outDir, { recursive: true, force: true });
	}
});
