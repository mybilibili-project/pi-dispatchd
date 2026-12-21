// adapter-dsh.test.js —— DSH 侧车：hello 注册 → nudge → /connect token→cookie → session/prompt。
// mock 掉 DSH web host，不启真 DSH。
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { bootDaemon, get, post, waitFor } from "./helpers/server.js";
import { spawnNode, stopChild, stopAll, ROOT } from "./helpers/spawn.js";

const SCRIPT = "plugins/dsh/dispatchd-prompt.mjs";
after(stopAll);

function startDsh() {
	const prompts = [];
	let cookieIssued = 0;
	const srv = http.createServer((req, res) => {
		if (req.url.startsWith("/connect")) {
			cookieIssued += 1;
			res.writeHead(302, { "set-cookie": "dsh-auth=abc; Path=/; HttpOnly" });
			res.end();
			return;
		}
		let b = "";
		req.on("data", (c) => {
			b += c;
		});
		req.on("end", () => {
			let body = {};
			try {
				body = JSON.parse(b);
			} catch {
				body = {};
			}
			if (req.url === "/api/session/list") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						result: { ok: true, value: { items: [{ sessionId: "s1", cwd: ROOT, running: false, updatedAt: Date.now() }] } },
					}),
				);
				return;
			}
			if (req.url === "/api/session/prompt") {
				prompts.push(body?.payload?.args?.request);
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ result: { ok: true, value: {} } }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
	});
	return {
		srv,
		prompts,
		get cookieIssued() {
			return cookieIssued;
		},
		listen: () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port))),
	};
}

describe("dsh 侧车", () => {
	test("hello 注册 → nudge → session/prompt（queue 模式）", async () => {
		const d = await bootDaemon();
		const dsh = startDsh();
		const port = await dsh.listen();
		const child = spawnNode(SCRIPT, {
			DISPATCHD_URL: d.base,
			DISPATCHD_NAME: "dsh-a",
			DISPATCHD_POLL_MS: "30",
			DSH_RPC_URL: `http://127.0.0.1:${port}`,
			DSH_TOKEN: "tok",
			DSH_CWD: ROOT,
		});

		try {
			await waitFor(
				async () => (await get(d.base, "/api/tasks/dsh-a")).status === 200,
				{ label: "hello" },
			);
			await post(d.base, "/api/tasks/dsh-a/answer", { body: "接手：看下网关" });
			await waitFor(() => dsh.prompts.length > 0, { label: "session/prompt" });
			assert.equal(dsh.prompts[0].sessionId, "s1");
			assert.equal(dsh.prompts[0].mode, "queue");
			assert.equal(dsh.prompts[0].content[0].text, "接手：看下网关");
			assert.equal(dsh.cookieIssued, 1, "token 换 cookie 只换一次");
		} finally {
			await stopChild(child);
			await new Promise((r) => dsh.srv.close(r));
			await d.close();
		}
	});
});
