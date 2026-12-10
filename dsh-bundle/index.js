/**
 * DSH Host plugin for novel-to-txt.
 * 1. Registers `download_novel_txt` agent tool (callable from Desktop & DSH-GO mobile sessions).
 * 2. Registers bundled `novel-to-txt` skill via `ctx.skills` when mounted (so single-URL install includes the skill).
 * 3. Registers `/novel-downloader` HTTP routes on `ctx.webServer` (if mounted) so LAN/mobile
 *    browsers can also submit novel URLs and download generated TXT files directly.
 */

import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { downloadNovelFromUrl } from "../lib/node-crawler.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = resolve(__dirname, "..", "skill");
const SKILL_FILE = join(SKILL_DIR, "SKILL.md");

export const name = "novel-downloader";
export const inject = {
	tools: { required: true },
	skills: { required: false },
	webServer: { required: false },
	workingDirectory: { required: false },
};

const DEFAULT_SAVE_DIR = join(homedir(), "Downloads", "Novels");
const WEB_JOBS = new Map();

function textContent(obj) {
	return [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }];
}

function escapeHtml(s) {
	return String(s || "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function renderMobileWebPage(saveDir) {
	return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
	<title>小说整本下载器 - 手机/PC通用</title>
	<style>
		* { box-sizing: border-box; }
		body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f1f5f9; color: #0f172a; padding: 14px; }
		.wrap { max-width: 520px; margin: 0 auto; display: flex; flex-direction: column; gap: 12px; }
		.card { background: #fff; border-radius: 12px; padding: 14px; box-shadow: 0 2px 10px rgba(15,23,42,0.06); }
		h1 { margin: 0 0 6px; font-size: 18px; }
		.sub { font-size: 12.5px; color: #475569; margin: 0; }
		label { display: block; margin-top: 10px; font-size: 13px; color: #334155; }
		input[type="text"], input[type="url"], input[type="number"] {
			width: 100%; padding: 9px 10px; margin-top: 4px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px;
		}
		.row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
		button {
			width: 100%; margin-top: 12px; padding: 11px; border: none; border-radius: 9px;
			background: #1d4ed8; color: #fff; font-size: 15px; font-weight: 600; cursor: pointer;
		}
		button:disabled { background: #94a3b8; }
		.status { margin-top: 10px; font-size: 13px; color: #0369a1; line-height: 1.5; word-break: break-all; }
		.file-item { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid #e2e8f0; gap: 8px; }
		.file-item:last-child { border-bottom: none; }
		.file-name { font-size: 13px; font-weight: 500; word-break: break-all; }
		.dl-link { flex-shrink: 0; background: #10b981; color: #fff; text-decoration: none; padding: 5px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; }
	</style>
</head>
<body>
	<div class="wrap">
		<div class="card">
			<h1>小说整本下载器</h1>
			<p class="sub">粘贴手机/电脑浏览的小说目录页或章节页网址，整本抓包转成干净 UTF-8 TXT 直接下载。</p>
			<label>小说网址（目录页或任意章节页）
				<input id="url" type="url" placeholder="https://..." required />
			</label>
			<div class="row">
				<label>书名（可选）<input id="title" type="text" placeholder="自动识别" /></label>
				<label>并发数<input id="conc" type="number" min="1" max="6" value="3" /></label>
			</div>
			<details style="margin-top:8px;">
				<summary style="font-size:12.5px;color:#475569;cursor:pointer;">高级：自定义选择器 / BOM</summary>
				<label>目录 CSS 选择器<input id="tocSel" type="text" placeholder="留空自动识别" /></label>
				<label>正文 CSS 选择器<input id="cntSel" type="text" placeholder="留空自动识别" /></label>
				<label><input id="bom" type="checkbox" /> 附加 UTF-8 BOM</label>
			</details>
			<button id="go">开始整本抓取</button>
			<div id="status" class="status"></div>
		</div>
		<div class="card">
			<h1 style="font-size:15px;">已生成的 TXT 书库</h1>
			<p class="sub">保存目录：${escapeHtml(saveDir)}</p>
			<div id="files" style="margin-top:8px;">加载中...</div>
		</div>
	</div>
	<script>
		const $ = (id) => document.getElementById(id);
		async function loadFiles() {
			try {
				const res = await fetch("/novel-downloader/api/files");
				const data = await res.json();
				const box = $("files");
				if (!data.files || data.files.length === 0) {
					box.textContent = "暂无已下载的小说。";
					return;
				}
				box.innerHTML = data.files.map(f =>
					'<div class="file-item"><span class="file-name">' + f.name.replace(/</g, "&lt;") + ' (' + (f.size / 1024).toFixed(0) + ' KB)</span>' +
					'<a class="dl-link" href="/novel-downloader/download?file=' + encodeURIComponent(f.name) + '" download>下载到手机</a></div>'
				).join("");
			} catch (e) {
				$("files").textContent = "加载文件列表失败";
			}
		}
		let timer = null;
		$("go").addEventListener("click", async () => {
			const url = $("url").value.trim();
			if (!url) return alert("请输入小说网址");
			$("go").disabled = true;
			$("status").textContent = "正在提交任务...";
			try {
				const res = await fetch("/novel-downloader/api/start", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						url,
						title: $("title").value.trim(),
						concurrency: Number($("conc").value) || 3,
						tocSelector: $("tocSel").value.trim(),
						contentSelector: $("cntSel").value.trim(),
						withBom: $("bom").checked,
					}),
				});
				const data = await res.json();
				if (!data.ok) throw new Error(data.error || "启动失败");
				if (timer) clearInterval(timer);
				timer = setInterval(async () => {
					const sr = await fetch("/novel-downloader/api/job?id=" + encodeURIComponent(data.jobId));
					const sj = await sr.json();
					if (!sj.ok) return;
					const j = sj.job;
					$("status").innerHTML = j.message + (j.filename ? ' <a href="/novel-downloader/download?file=' + encodeURIComponent(j.filename) + '" download>点此下载 TXT</a>' : "");
					if (j.state === "done" || j.state === "error") {
						clearInterval(timer);
						$("go").disabled = false;
						loadFiles();
					}
				}, 1000);
			} catch (e) {
				$("status").textContent = "失败：" + e.message;
				$("go").disabled = false;
			}
		});
		loadFiles();
	</script>
</body>
</html>`;
}

async function readJsonBody(req) {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const raw = Buffer.concat(chunks).toString("utf8");
	return raw ? JSON.parse(raw) : {};
}

function parseSkillMarkdown(raw) {
	const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw);
	if (!match) return null;
	const header = match[1];
	const readField = (key) => {
		const m = new RegExp(`^${key}\\s*:\\s*(.+)$`, "m").exec(header);
		if (!m) return "";
		return m[1].trim().replace(/^["']|["']$/g, "");
	};
	const skillName = readField("name") || "novel-to-txt";
	const description = readField("description");
	if (!description) return null;
	return {
		name: skillName,
		description,
		content: raw.slice(match[0].length).trim(),
	};
}

export function apply(ctx, config = {}) {
	const saveDir = config.outputDir ? resolve(config.outputDir) : DEFAULT_SAVE_DIR;

	if (ctx.skills) {
		ctx.effect(() =>
			ctx.skills.registerProvider((control) => ({
				name: "novel-downloader",
				async list(options) {
					try {
						const raw = await readFile(SKILL_FILE, { encoding: "utf8", signal: options?.signal });
						const parsed = parseSkillMarkdown(raw);
						if (!parsed) return { candidates: [], complete: true };
						return {
							candidates: [
								{
									name: parsed.name,
									description: parsed.description,
									invocation: { modelInvocable: true, userInvocable: true },
									provider: "novel-downloader",
									source: "bundled",
									rank: 600,
									resourceBase: { kind: "directory", path: SKILL_DIR.replace(/\\/g, "/") },
									locator: SKILL_FILE,
								},
							],
							complete: true,
						};
					} catch (error) {
						if (options?.signal?.aborted) throw error;
						ctx.logger?.warn?.(`novel-downloader: failed to load skill: ${error?.message || error}`);
						return { candidates: [], complete: true };
					}
				},
				async get(candidate, options) {
					const { rank: _rank, locator: _locator, ...summary } = candidate;
					try {
						const raw = await readFile(SKILL_FILE, { encoding: "utf8", signal: options?.signal });
						const parsed = parseSkillMarkdown(raw);
						if (!parsed) {
							control.invalidate();
							return undefined;
						}
						return { ...summary, content: parsed.content };
					} catch (error) {
						if (options?.signal?.aborted) throw error;
						control.invalidate();
						return undefined;
					}
				},
			}))
		);
	}

	ctx.effect(() =>
		ctx.tools.register({
			name: "download_novel_txt",
			description:
				"Download an entire web novel from a table-of-contents URL or chapter URL, strip ads/noise, " +
				"decode UTF-8/GBK/GB18030 automatically, and save as a clean UTF-8 TXT file ready for local readers. " +
				"Works from both Desktop DSH and DSH-GO mobile sessions. After saving, call `present` on the returned filePath " +
				"so the user can directly download/open the TXT in DSH or DSH-GO.",
			parameters: {
				type: "object",
				properties: {
					url: {
						type: "string",
						description: "Novel table-of-contents page URL or any chapter reading page URL (http/https).",
					},
					outputDir: {
						type: "string",
						description: "Optional directory to save the .txt file. Defaults to ~/Downloads/Novels or session workspace.",
					},
					title: { type: "string", description: "Optional book title override." },
					author: { type: "string", description: "Optional author override." },
					tocSelector: { type: "string", description: "Optional CSS selector for the chapter list container." },
					contentSelector: { type: "string", description: "Optional CSS selector for the chapter content container." },
					concurrency: { type: "number", description: "Parallel chapter fetch count (1-8, default 3)." },
					delayMs: { type: "number", description: "Delay between requests in milliseconds (default 200)." },
					withBom: { type: "boolean", description: "Include UTF-8 BOM for legacy readers (default false)." },
				},
				required: ["url"],
			},
			output: {
				schema: {},
				render: (_args, value) => textContent(value),
			},
			async execute(args, exec) {
				let targetUrl;
				try {
					targetUrl = new URL(String(args.url).trim());
				} catch {
					throw new Error(`Invalid URL: ${args.url}`);
				}
				if (!/^https?:$/i.test(targetUrl.protocol)) {
					throw new Error("Only http/https URLs are supported.");
				}

				let targetDir = saveDir;
				if (args.outputDir && String(args.outputDir).trim()) {
					const rawDir = String(args.outputDir).trim();
					if (ctx.workingDirectory && exec.agent) {
						const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
						targetDir = resolve(cwd, rawDir);
					} else {
						targetDir = resolve(rawDir);
					}
				}

				const result = await downloadNovelFromUrl(targetUrl.href, {
					outputDir: targetDir,
					customTitle: args.title || "",
					customAuthor: args.author || "",
					customTocSelector: args.tocSelector || "",
					customContentSelector: args.contentSelector || "",
					concurrency: args.concurrency || 3,
					delayMs: args.delayMs ?? 200,
					withBom: Boolean(args.withBom),
					signal: exec.signal,
				});

				return {
					ok: true,
					title: result.book.title,
					author: result.book.author,
					crawlMode: result.crawlMode,
					totalChapters: result.totalChapters,
					doneChapters: result.doneChapters,
					failedChapters: result.failedChapters,
					filename: result.filename,
					filePath: result.filePath,
					bytes: result.bytes,
				};
			},
		})
	);

	// Optional HTTP UI & file download routes when webServer is mounted
	if (ctx.webServer) {
		ctx.effect(() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/novel-downloader",
				handler(_req, res) {
					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
					res.end(renderMobileWebPage(saveDir));
				},
			})
		);

		ctx.effect(() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/novel-downloader/api/files",
				async handler(_req, res) {
					await mkdir(saveDir, { recursive: true });
					const names = (await readdir(saveDir).catch(() => [])).filter((n) => n.endsWith(".txt"));
					const files = await Promise.all(
						names.map(async (name) => {
							const st = await stat(join(saveDir, name));
							return { name, size: st.size, mtimeMs: st.mtimeMs };
						})
					);
					files.sort((a, b) => b.mtimeMs - a.mtimeMs);
					res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ ok: true, files }));
				},
			})
		);

		ctx.effect(() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/novel-downloader/api/start",
				async handler(req, res) {
					if (req.method !== "POST") {
						res.writeHead(405, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
						return;
					}
					try {
						const body = await readJsonBody(req);
						const targetUrl = new URL(String(body.url || "").trim()).href;
						const jobId = String(Date.now());
						const state = {
							id: jobId,
							state: "running",
							message: "正在解析目录与抓取章节...",
							filename: "",
						};
						WEB_JOBS.set(jobId, state);
						downloadNovelFromUrl(targetUrl, {
							outputDir: saveDir,
							customTitle: body.title || "",
							customTocSelector: body.tocSelector || "",
							customContentSelector: body.contentSelector || "",
							concurrency: body.concurrency || 3,
							withBom: Boolean(body.withBom),
							onProgress(p) {
								if (p.phase === "toc") {
									state.message = `正在扫描目录（已发现 ${p.total} 章）...`;
								} else {
									state.message = `正在下载 ${p.done}/${p.total} 章${p.failed ? `（失败 ${p.failed}）` : ""}`;
								}
							},
						})
							.then((r) => {
								state.state = "done";
								state.filename = r.filename;
								state.message = `完成：《${r.book.title}》共 ${r.doneChapters}/${r.totalChapters} 章`;
							})
							.catch((err) => {
								state.state = "error";
								state.message = `失败：${err?.message || String(err)}`;
							});

						res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
						res.end(JSON.stringify({ ok: true, jobId }));
					} catch (err) {
						res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
						res.end(JSON.stringify({ ok: false, error: err?.message || "Invalid request" }));
					}
				},
			})
		);

		ctx.effect(() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/novel-downloader/api/job",
				handler(req, res) {
					const u = new URL(req.url, "http://127.0.0.1");
					const job = WEB_JOBS.get(u.searchParams.get("id") || "");
					res.writeHead(job ? 200 : 404, { "Content-Type": "application/json; charset=utf-8" });
					res.end(JSON.stringify(job ? { ok: true, job } : { ok: false, error: "Not found" }));
				},
			})
		);

		ctx.effect(() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/novel-downloader/download",
				async handler(req, res) {
					const u = new URL(req.url, "http://127.0.0.1");
					const file = basename(u.searchParams.get("file") || "");
					if (!file || !file.endsWith(".txt")) {
						res.writeHead(400);
						res.end("Bad filename");
						return;
					}
					const fullPath = join(saveDir, file);
					try {
						const content = await readFile(fullPath);
						res.writeHead(200, {
							"Content-Type": "text/plain; charset=utf-8",
							"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file)}`,
						});
						res.end(content);
					} catch {
						res.writeHead(404);
						res.end("File not found");
					}
				},
			})
		);
	}
}
