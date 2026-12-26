// sim.test.js —— 模拟两个（及以上）真 pi agent + 假监工，看监管链路是否成立。
// 零真 pi、零真 token、零会话文件：假 agent 按真实事件顺序驱动真插件，真 HTTP 调度台。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { bootDaemon, get, post, sleep, waitFor } from "./helpers/server.js";
import { cli } from "./helpers/cli.js";
import { makeMockPi } from "./helpers/mock-pi.js";
import { makeMockSupervisor } from "./helpers/mock-supervisor.js";

let n = 0;
/** 加载一份插件实例，并把它的名字/地址指向测试调度台 */
async function loadPlugin({ base, name }) {
	process.env.SUPERVISOR_URL = base;
	process.env.SUPERVISOR_NAME = name;
	return (await import(`../plugins/pi/pi-supervisor/index.ts?sim=${++n}`)).default;
}

/** 起一个受监管的假 agent */
async function spawnAgent(base, name, { sessionId = `sid-${name}`, cwd = `/w/${name}` } = {}) {
	const plugin = await loadPlugin({ base, name });
	const mock = makeMockPi({ sessionId, cwd });
	plugin(mock.pi);
	await mock.sessionStart();
	return mock;
}

const anomalies = async (base) => (await get(base, "/api/anomalies?wait=0&peek=1")).json.anomalies || [];
const task = async (base, name) => (await get(base, `/api/tasks/${encodeURIComponent(name)}`)).json;

describe("两个 agent 并行受管", () => {
	test("各管各的：一个 continue、一个 abort，指令不串味", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			const B = await spawnAgent(d.base, "pi-B");

			await A.supervise("把 seen 统一");
			await B.supervise("写一份 README");
			await waitFor(async () => (await task(d.base, "pi-A")).objective === "把 seen 统一", { label: "A registered" });
			await waitFor(async () => (await task(d.base, "pi-B")).objective === "写一份 README", { label: "B registered" });

			// 两个 agent 各跑一个回合
			await A.round({ tools: [{ name: "edit" }], text: "统一了 3 处 seen" });
			await B.round({ tools: [{ name: "write" }], text: "README 写了一半" });

			await waitFor(async () => (await anomalies(d.base)).length === 2, { label: "两条回合异常" });

			// 假监工：A 继续、B 中止
			const sup = makeMockSupervisor(d.base, (a) => {
				if (a.name === "pi-A") return { action: "continue", text: "下一步：跑 npm test" };
				return { action: "abort" };
			});
			await sup.tick();

			assert.deepEqual(
				sup.log.map((l) => [l.name, l.scenario, l.action]),
				[
					["pi-A", "round-review", "continue"],
					["pi-B", "round-review", "abort"],
				],
			);

			// A 收到且只收到那一句指令
			await waitFor(async () => A.sent.length > 0, { label: "A got instruction" });
			assert.equal(A.sent.length, 1);
			assert.equal(A.sent[0].msg.content, "下一步：跑 npm test");
			assert.equal(A.sent[0].opts.triggerTurn, true);
			assert.equal(B.sent.length, 0, "B 被 abort，不该收到 continue");

			// B 当时是空闲的（回合已结束），没有进程要杀；但 abort 是终态 → 不再上报
			assert.equal(B.aborts.length, 0, "空闲会话没有进程可杀");
			await sleep(150);
			await B.round({ tools: [{ name: "write" }], text: "被中止后不该再打扰监工" });
			await sleep(200);
			assert.equal((await anomalies(d.base)).length, 0, "abort 之后 B 不再产生回合异常");
			assert.equal(A.aborts.length, 0, "A 没被误杀");
		} finally {
			await d.close();
		}
	});

	test("一个卡死、一个正常：卡死的被 abort，正常的不受牵连", async () => {
		const d = await bootDaemon({ hungMs: 250 });
		try {
			const A = await spawnAgent(d.base, "pi-A");
			const B = await spawnAgent(d.base, "pi-B");
			await A.supervise("大任务");
			await B.supervise("小任务");
			await waitFor(async () => (await task(d.base, "pi-A")).objective === "大任务", { label: "registered" });

			// A 的工具永远不结束；B 正常跑完一个回合
			await A.round({ tools: [{ name: "bash" }], keepToolOpen: true });
			await B.round({ tools: [{ name: "read" }], text: "读完了" });

			await waitFor(
				async () => (await anomalies(d.base)).some((a) => a.name === "pi-A" && a.kind === "tool-stuck"),
				{ label: "A 卡死异常", timeoutMs: 3000 },
			);
			assert.equal((await task(d.base, "pi-A")).state, "blocked");

			const sup = makeMockSupervisor(d.base, (a) =>
				a.kind === "tool-stuck" ? { action: "abort" } : { action: "continue", text: "继续" },
			);
			await sup.tick();

			await waitFor(async () => A.aborts.length === 1, { label: "A aborted" });
			assert.equal(B.aborts.length, 0, "B 不该被牵连");
			assert.equal((await task(d.base, "pi-B")).objective, "小任务", "B 的台账没被动过");
		} finally {
			await d.close();
		}
	});

	test("三个 agent 同时卡死：三条异常、三次 abort，互不覆盖", async () => {
		const d = await bootDaemon({ hungMs: 200 });
		try {
			// 必须顺序 spawn：插件在工厂函数里读 process.env.SUPERVISOR_NAME，
			// 并发 spawn 会让三个 agent 抢到同一个名字。
			const agents = [];
			for (const nm of ["pi-1", "pi-2", "pi-3"]) agents.push(await spawnAgent(d.base, nm));
			for (const a of agents) await a.round({ tools: [{ name: "bash" }], keepToolOpen: true });

			await waitFor(
				async () => {
					const list = await anomalies(d.base);
					return list.filter((x) => x.kind === "tool-stuck").length === 3 ? list : null;
				},
				{ timeoutMs: 3000, label: "三条卡死异常" },
			);

			const sup = makeMockSupervisor(d.base, () => ({ action: "abort" }));
			await sup.tick();

			assert.equal(sup.log.length, 3);
			assert.deepEqual(sup.log.map((l) => l.name).sort(), ["pi-1", "pi-2", "pi-3"]);
			for (const a of agents) {
				await waitFor(async () => a.aborts.length === 1, { label: `${a.ctx.cwd} aborted` });
			}
		} finally {
			await d.close();
		}
	});
});

describe("监工不在的时候", () => {
	test("没人 watch：只记账，绝不自动处置", async () => {
		const d = await bootDaemon({ hungMs: 150 });
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			await A.round({ tools: [{ name: "bash" }], keepToolOpen: true });

			await waitFor(
				async () => (await anomalies(d.base)).some((a) => a.kind === "tool-stuck"),
				{ timeoutMs: 3000, label: "异常已入队" },
			);
			await sleep(300);

			assert.equal(A.aborts.length, 0, "没人下令就不许动手");
			assert.equal((await task(d.base, "pi-A")).state, "blocked", "台账里只是记着");
		} finally {
			await d.close();
		}
	});

	test("调度台挂了：agent 继续跑，不抛错", async () => {
		const d = await bootDaemon();
		const A = await spawnAgent(d.base, "pi-A");
		await A.supervise("目标");
		await d.close();

		await assert.doesNotReject(async () => {
			await A.round({ tools: [{ name: "edit" }], text: "离线继续干活" });
		});
	});

	test("done 之后 agent 再跑回合：不再打扰监工", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			await A.round({ tools: [{ name: "edit" }], text: "做完了" });
			await waitFor(async () => (await anomalies(d.base)).length === 1, { label: "第一回合异常" });

			const sup = makeMockSupervisor(d.base, () => ({ action: "done", reason: "核对通过" }));
			await sup.tick();
			await sleep(150); // 等插件把 done 命令取走

			await A.round({ tools: [{ name: "edit" }], text: "又跑了一回合" });
			await sleep(150);

			assert.equal((await anomalies(d.base)).length, 0, "解除监管后不再上报回合");
			assert.equal((await task(d.base, "pi-A")).judged.decision, "done");
		} finally {
			await d.close();
		}
	});
});

describe("abort 的两种情形", () => {
	test("agent 正在跑（工具卡住）→ 真的调 ctx.abort()", async () => {
		const d = await bootDaemon({ hungMs: 200 });
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.round({ tools: [{ name: "bash" }], keepToolOpen: true });
			await waitFor(
				async () => (await anomalies(d.base)).some((a) => a.kind === "tool-stuck"),
				{ timeoutMs: 3000, label: "卡死异常" },
			);

			const sup = makeMockSupervisor(d.base, () => ({ action: "abort" }));
			await sup.tick();

			await waitFor(async () => A.aborts.length === 1, { label: "真的 abort 了" });
		} finally {
			await d.close();
		}
	});

	test("agent 空闲时 abort：不杀进程，但终止监管（之后不再上报）", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			await A.round({ tools: [{ name: "edit" }], text: "做了一点" });
			await waitFor(async () => (await anomalies(d.base)).length === 1, { label: "第一回合异常" });

			const sup = makeMockSupervisor(d.base, () => ({ action: "abort" }));
			await sup.tick();
			await sleep(150);

			assert.equal(A.aborts.length, 0, "空闲会话没有进程可杀");

			await A.round({ tools: [{ name: "edit" }], text: "又跑一回合" });
			await sleep(200);
			assert.equal((await anomalies(d.base)).length, 0, "abort 之后不再上报");
		} finally {
			await d.close();
		}
	});
});

describe("监管范围：只打扰该打扰的", () => {
	test("三个 agent 混合：没登记的安静、登记过的回合上报、卡死的报卡死", async () => {
		const d = await bootDaemon({ hungMs: 200 });
		try {
			// 顺序 spawn（避免 env 竞态）
			const plain = await spawnAgent(d.base, "pi-plain"); // 没 /supervise
			const round = await spawnAgent(d.base, "pi-round"); // 登记 + 跑回合
			const hung = await spawnAgent(d.base, "pi-hung"); // 登记 + 卡死

			await round.supervise("有目标的活");
			await hung.supervise("会卡死的活");
			await waitFor(async () => (await task(d.base, "pi-hung")).objective === "会卡死的活", { label: "registered" });

			await plain.round({ tools: [{ name: "bash" }], text: "我就是干活的，没登记" });
			await round.round({ tools: [{ name: "edit" }], text: "改了一处" });
			await hung.round({ tools: [{ name: "bash" }], keepToolOpen: true });

			await waitFor(
				async () => {
					const list = await anomalies(d.base);
					return list.some((a) => a.kind === "tool-stuck") ? list : null;
				},
				{ timeoutMs: 3000, label: "卡死异常" },
			);

			const list = await anomalies(d.base);
			assert.deepEqual(
				list.map((a) => [a.name, a.kind]).sort(),
				[
					["pi-hung", "tool-stuck"],
					["pi-round", "round-review"],
				],
				"没登记的会话一条异常都不该产生",
			);

			// 监工只处理这两条
			const sup = makeMockSupervisor(d.base, () => ({ action: "keep", reason: "看一眼" }));
			await sup.tick();
			assert.deepEqual(sup.log.map((l) => l.name).sort(), ["pi-hung", "pi-round"]);
			assert.equal(plain.aborts.length, 0);
			assert.equal(plain.sent.length, 0, "没登记的会话收不到任何指令");
		} finally {
			await d.close();
		}
	});
});

describe("会话退出与重连", () => {
	test("退出后台账标记 exited；同名重连复用同一条台账，监管能恢复", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A", { sessionId: "sid-1" });
			await A.supervise("目标一");
			await A.round({ tools: [{ name: "edit" }], text: "做了一点" });
			await waitFor(async () => (await anomalies(d.base)).length === 1, { label: "第一回合异常" });

			await A.sessionShutdown();
			await waitFor(async () => (await task(d.base, "pi-A")).state === "exited", { label: "exited" });
			const t = await task(d.base, "pi-A");
			assert.equal(t.objective, null, "退出后不再挂着目标");
			assert.equal(t.blocker, null);

			// 同一个 name 重新连上来（新进程）
			const A2 = await spawnAgent(d.base, "pi-A", { sessionId: "sid-1" });
			await A2.supervise("目标二");
			await waitFor(async () => (await task(d.base, "pi-A")).objective === "目标二", { label: "重连后登记" });

			await A2.round({ tools: [{ name: "edit" }], text: "重连后继续干" });
			await waitFor(async () => (await anomalies(d.base)).length === 2, { label: "重连后回合异常" });
		} finally {
			await d.close();
		}
	});
});

describe("并发与去重", () => {
	test("6 个 agent × 3 回合：台账各自独立，异常一条不少一条不多", async () => {
		const d = await bootDaemon();
		try {
			const names = ["pi-1", "pi-2", "pi-3", "pi-4", "pi-5", "pi-6"];
			const agents = [];
			for (const nm of names) {
				const a = await spawnAgent(d.base, nm);
				await a.supervise(`目标-${nm}`);
				agents.push(a);
			}
			await waitFor(
				async () => {
					const list = (await get(d.base, "/api/tasks")).json.tasks;
					return list.filter((t) => t.objective?.startsWith("目标-")).length === 6 ? list : null;
				},
				{ label: "6 个都登记了" },
			);

			for (let r = 1; r <= 3; r++) {
				for (const [i, a] of agents.entries()) {
					await a.round({ tools: [{ name: "edit" }], text: `${names[i]} 第 ${r} 回合` });
				}
			}

			await waitFor(async () => (await anomalies(d.base)).length === 18, {
				timeoutMs: 5000,
				label: "18 条回合异常",
			});

			const list = (await get(d.base, "/api/tasks")).json.tasks;
			for (const nm of names) {
				const t = list.find((x) => x.name === nm);
				assert.equal(t.rounds, 3, `${nm} 回合数`);
				assert.equal(t.lastText, `${nm} 第 3 回合`, `${nm} 最后一条消息`);
			}

			// 监工一次全处理
			const sup = makeMockSupervisor(d.base, () => ({ action: "continue", text: "继续" }));
			await sup.tick();
			assert.equal(sup.log.length, 18);
			for (const a of agents) {
				await waitFor(async () => a.sent.length === 3, { label: `${a.ctx.cwd} 收到 3 条指令` });
			}
		} finally {
			await d.close();
		}
	});

	test("同一回合重复上报（插件重试）：只记一条", async () => {
		const d = await bootDaemon();
		try {
			// 直接打同一回合三次（模拟网络重试；插件自己会递增回合号，所以走 HTTP）
			await post(d.base, "/api/report", { name: "pi-A", event: "register", objective: "目标" });
			for (let i = 0; i < 3; i++) {
				await post(d.base, "/api/report", { name: "pi-A", event: "settled", text: "同一回合" });
				await post(d.base, "/api/report", { name: "pi-A", event: "round", rounds: 7, text: "同一回合" });
			}
			await sleep(100);
			assert.equal((await anomalies(d.base)).length, 1, "subject = 回合号，重复上报要吞掉");
		} finally {
			await d.close();
		}
	});

	test("两个监工并发取异常：不重复认领", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			for (let r = 1; r <= 2; r++) {
				await A.round({ tools: [{ name: "edit" }], text: `第 ${r} 回合` });
				await waitFor(
					async () => (await get(d.base, "/api/anomalies?wait=0&peek=1")).json.anomalies.length === r,
					{ label: `第 ${r} 条` },
				);
			}

			const [a, b] = await Promise.all([
				get(d.base, "/api/anomalies?wait=0"),
				get(d.base, "/api/anomalies?wait=0"),
			]);
			const got = [...a.json.anomalies, ...b.json.anomalies].map((x) => x.seq);
			assert.equal(got.length, 2, "两条异常只能被领走一次");
			assert.deepEqual(got.sort(), [1, 2], "没有重复、没有遗漏");
		} finally {
			await d.close();
		}
	});

	test("continue 撞上 agent 正在跑：不崩，指令仍被记录", async () => {
		const d = await bootDaemon({ hungMs: 5000 });
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			// 工具卡着，agent 不是 idle
			await A.round({ tools: [{ name: "bash" }], keepToolOpen: true });

			await post(d.base, "/api/tasks/pi-A/continue", { text: "跑着也给我继续" });
			await waitFor(async () => A.sent.length === 1, { label: "指令送达" });
			assert.equal(A.sent[0].msg.content, "跑着也给我继续");
			assert.equal(A.sent[0].opts.triggerTurn, true);
		} finally {
			await d.close();
		}
	});

	test("超长最后一条消息：存得下、review 不炸", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			const big = "很长的总结。".repeat(10_000); // ~60k 字
			await A.round({ tools: [{ name: "edit" }], text: big });
			await waitFor(async () => (await anomalies(d.base)).length === 1, { label: "异常" });

			const r = await get(d.base, "/api/tasks/pi-A");
			assert.ok(r.json.lastText.length >= big.length, "台账里不丢内容");

			const review = await cli(["review", "pi-A"], { SUPERVISOR_URL: d.base });
			assert.equal(review.code, 0);
			assert.match(review.stdout, /目标: 目标/);
		} finally {
			await d.close();
		}
	});
});

describe("一个目标走完整个生命周期", () => {
	test("3 个回合：continue → continue → done，之后彻底安静", async () => {
		const d = await bootDaemon();
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("三步走完这个目标");
			await waitFor(async () => (await task(d.base, "pi-A")).objective === "三步走完这个目标", {
				label: "registered",
			});

			// 监工策略：前两回合让它继续，第三回合确认完成
			const sup = makeMockSupervisor(d.base, (_a, t) =>
				t.rounds < 3 ? { action: "continue", text: `继续第 ${t.rounds + 1} 步` } : { action: "done", reason: "三步都核对过" },
			);

			for (let r = 1; r <= 3; r++) {
				await A.round({ tools: [{ name: "edit" }], text: `完成第 ${r} 步` });
				await waitFor(async () => (await anomalies(d.base)).length === 1, { label: `第 ${r} 回合异常` });
				await sup.tick();
				if (r < 3) {
					await waitFor(async () => A.sent.length === r, { label: `第 ${r} 条指令送达` });
				} else {
					await sleep(150);
				}
			}

			assert.deepEqual(
				sup.log.map((l) => l.action),
				["continue", "continue", "done"],
			);
			assert.deepEqual(
				A.sent.map((s) => s.msg.content),
				["继续第 2 步", "继续第 3 步"],
				"只注入监工给的指令，没有目标全文",
			);

			const t = await task(d.base, "pi-A");
			assert.equal(t.rounds, 3);
			assert.equal(t.judged.decision, "done");
			assert.equal(t.objective, "三步走完这个目标", "台账留着目标当记录（谁做完了什么）");

			// 之后无论再跑多少回合，都不再打扰监工
			await A.round({ tools: [{ name: "edit" }], text: "多余的回合" });
			await sleep(200);
			assert.equal((await anomalies(d.base)).length, 0);
		} finally {
			await d.close();
		}
	});
});

describe("命令通道：推，不轮询", () => {
	test("指令 500ms 内到达（轮询 3s 的话根本做不到），且没有反复取队列", async () => {
		const d = await bootDaemon();
		let drains = 0;
		const orig = d.server.commands.drain.bind(d.server.commands);
		d.server.commands.drain = (name) => {
			drains++;
			return orig(name);
		};
		try {
			const A = await spawnAgent(d.base, "pi-A");
			await A.supervise("目标");
			await A.round({ tools: [{ name: "edit" }], text: "做了一点" });
			await waitFor(async () => (await anomalies(d.base)).length === 1, { label: "回合异常" });

			const sup = makeMockSupervisor(d.base, () => ({ action: "continue", text: "下一步" }));
			const t0 = Date.now();
			await sup.tick();

			await waitFor(async () => A.sent.length === 1, { timeoutMs: 500, label: "指令 500ms 内到达" });
			assert.ok(Date.now() - t0 < 500);
			assert.equal(drains, 1, "只应该在建立连接时取过一次队列（之后全靠推送）");
		} finally {
			await d.close();
		}
	});

	test("调度台重启后：插件自己重连，之后的指令照样到", async () => {
		const d = await bootDaemon();
		const A = await spawnAgent(d.base, "pi-A");
		await A.supervise("目标");
		await d.close();

		// 同一个端口再起一个调度台（模拟重启）
		const port = Number(new URL(d.base).port);
		const { createServer } = await import("../src/server.js");
		const { Store } = await import("../src/store.js");
		const { CommandQueue } = await import("../src/commands.js");
		const { createRouter } = await import("../src/router.js");
		const { createDeadlines } = await import("../src/deadline.js");

		const store = new Store();
		const queue = new CommandQueue();
		const router = createRouter(store, { log: () => {} });
		const deadlines = createDeadlines({ ms: 60_000, onFire: (n) => router.onDeadline(n) });
		const server = createServer({ store, commands: queue, router, deadlines });
		await new Promise((r) => server.listen(port, "127.0.0.1", r));
		try {
			await waitFor(
				async () => {
					const streams = server.streams.get("pi-A");
					return streams && streams.size > 0;
				},
				{ timeoutMs: 4000, label: "插件重连上来" },
			);
			await post(d.base, "/api/report", { name: "pi-A", event: "register", objective: "目标" });
			await post(d.base, "/api/tasks/pi-A/continue", { text: "重启后继续" });
			await waitFor(async () => A.sent.length === 1, { timeoutMs: 1000, label: "重连后收到指令" });
			assert.equal(A.sent[0].msg.content, "重启后继续");
		} finally {
			for (const set of server.streams.values()) for (const res of set) res.end();
			server.closeAllConnections?.();
			await new Promise((r) => server.close(r));
		}
	});
});
