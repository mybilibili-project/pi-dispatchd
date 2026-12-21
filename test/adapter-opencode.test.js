// adapter-opencode.test.js —— OpenCode 侧车：hello 注册 → nudge → POST /api/session/{id}/prompt。
// mock 掉 OpenCode server，不启真 OpenCode。
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { bootDaemon, get, post, waitFor } from "./helpers/server.js";
import { spawnNode, stopChild, stopAll, ROOT } from "./helpers/spawn.js";

const SCRIPT = "plugins/opencode/dispatchd-prompt.mjs";
after(stopAll);

function startOpencode() {
	const prompts = [];
	const srv = http.createServer((req, res) => {
		if (req.url.startsWith("/api/session")) {
			if (req.method === "GET") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ data: [{ id: "ses_1", location: { directory: ROOT }, time: { updated: Date.now() } }] }));
				return;
			}
			if (req.method === "POST") {
				let b = "";
				req.on("data", (c) => {
					b += c;
				});
				req.on("end", () => {
					prompts.push(JSON.parse(b));
					res.writeHead(200, { "content-type": "application/json" });
					res.end("{}");
				});
				return;
			}
		}
		res.writeHead(404);
		res.end();
	});
	return { srv, prompts, listen: () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))) };
}

describe("opencode 侧车", () => {
	test("hello 注册 → nudge → 会话 prompt", async () => {
		const d = await bootDaemon();
		const oc = startOpencode();
		const port = await oc.listen();
		const child = spawnNode(SCRIPT, {
			DISPATCHD_URL: d.base,
			DISPATCHD_NAME: "oc-a",
			DISPATCHD_POLL_MS: "30",
			OPENCODE_URL: `http://127.0.0.1:${port}`,
			OPENCODE_CWD: ROOT,
		});

		try {
			await waitFor(
				async () => (await get(d.base, "/api/tasks/oc-a")).status === 200,
				{ label: "hello" },
			);
			await post(d.base, "/api/tasks/oc-a/answer", { body: "接手：修 operators" });
			await waitFor(() => oc.prompts.length > 0, { label: "prompt" });
			assert.equal(oc.prompts[0].prompt.text, "接手：修 operators");
			assert.equal(oc.prompts[0].delivery, "queue");
		} finally {
			await stopChild(child);
			await new Promise((r) => oc.srv.close(r));
			await d.close();
		}
	});
});
