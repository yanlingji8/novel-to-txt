import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { apply } from "../dsh-bundle/index.js";

test("dsh bundle registers download_novel_txt tool and bundled novel-to-txt skill", async () => {
	const registeredTools = [];
	const registeredProviders = [];
	const registeredRoutes = [];
	const disposes = [];

	const mockCtx = {
		effect(fn) {
			const dispose = fn();
			if (typeof dispose === "function") disposes.push(dispose);
			return dispose;
		},
		tools: {
			register(def) {
				registeredTools.push(def);
				return () => {};
			},
		},
		skills: {
			registerProvider(create) {
				const provider = create({
					signal: new AbortController().signal,
					invalidate() {},
				});
				registeredProviders.push(provider);
				return () => {};
			},
		},
		webServer: {
			register(route) {
				registeredRoutes.push(route);
				return () => {};
			},
		},
	};

	apply(mockCtx, {});

	assert.equal(registeredTools.length, 1);
	assert.equal(registeredTools[0].name, "download_novel_txt");
	assert.equal(registeredProviders.length, 1);
	assert.equal(registeredProviders[0].name, "novel-downloader");
	assert.ok(registeredRoutes.some((r) => r.path === "/novel-downloader"));

	const listed = await registeredProviders[0].list({});
	assert.equal(listed.complete, true);
	assert.equal(listed.candidates.length, 1);
	const candidate = listed.candidates[0];
	assert.equal(candidate.name, "novel-to-txt");
	assert.equal(candidate.provider, "novel-downloader");
	assert.equal(candidate.source, "bundled");
	assert.ok(candidate.description.includes("UTF-8 TXT"));

	const def = await registeredProviders[0].get(candidate, {});
	assert.equal(def.name, "novel-to-txt");
	assert.ok(def.content.includes("download_novel_txt"));

	const rootPkg = JSON.parse(await readFile(join(import.meta.dirname, "..", "package.json"), "utf8"));
	assert.equal(rootPkg.dsh?.bundle?.patch, "./cordis.patch.yml");
	assert.equal(rootPkg.exports?.["."], "./dsh-bundle/index.js");
});
