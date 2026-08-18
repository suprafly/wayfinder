import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { discoverSextantConfig, isMutatingBash, runImplementation } from "../src/control-plane.js";

const result = (stdout, code = 0, stderr = "") => ({ stdout, stderr, code });
const brfxOutput = (id = "WRK-01TEST--bounded") => JSON.stringify({ applied_changes: [{ path: `docs/work/${id}/seed.md`, operation: "create_file" }] });
function harness(overrides = {}) {
	const calls = [], messages = [], evidence = [], seedContents = [];
	const runner = { run: async (command, args, cwd) => {
		calls.push([command, args, cwd]);
		const key = `${command} ${args[0] ?? ""}`;
		if (command === "brfx") seedContents.push(await readFile(args[4], "utf8"));
		return overrides[key] ?? (command === "brfx" ? result(brfxOutput()) : command === "sextant" && args[0] === "explain" ? result("{}") : result("assembled prompt"));
	} };
	return { calls, messages, evidence, seedContents, runner, transitioner: { sendUserMessage: async (prompt) => messages.push(prompt) } };
}

test("preserves exact intent and does not infer", async () => {
	const h = harness(), intent = "  Keep this exact\nwording: do not infer.  ";
	const e = await runImplementation(intent, "/repo", h.runner, h.transitioner, (x) => h.evidence.push(x));
	assert.equal(e.intent, intent); assert.equal(h.messages[0], "assembled prompt"); assert.match(h.calls[0][1].join(" "), /work new implement-/);
	assert.equal(h.seedContents[0], intent);
});
test("recovers Work Item ID and canonical seed path", async () => {
	const h = harness(), e = await runImplementation("task", "/repo", h.runner, h.transitioner, () => {});
	assert.equal(e.brfx.workItemId, "WRK-01TEST--bounded"); assert.equal(e.brfx.seedPath, "/repo/docs/work/WRK-01TEST--bounded/seed.md");
});
test("follows BRFX existing-slug behavior by accepting each new canonical ID", async () => {
	let count = 0;
	const h = harness();
	h.runner.run = async (command, args, cwd) => {
		if (command === "brfx") return result(brfxOutput(`WRK-01TEST-${++count}--bounded`));
		return command === "sextant" && args[0] === "explain" ? result("{}") : result("assembled prompt");
	};
	const first = await runImplementation("same", "/repo", h.runner, h.transitioner, () => {});
	const second = await runImplementation("same", "/repo", h.runner, h.transitioner, () => {});
	assert.notEqual(first.brfx.workItemId, second.brfx.workItemId);
});
test("uses Sextant orientation and assembly discovery", async () => {
	const h = harness(); await runImplementation("task", "/repo", h.runner, h.transitioner, () => {});
	assert.deepEqual(h.calls[1][1], ["explain", "--root", "/repo", "--format", "json"]); assert.equal(h.calls[2][1].includes("--config"), false);
});
test("passes a supported nonstandard config location to both Sextant commands", async () => {
	const h = harness();
	const tigerRadio = "/home/x24/projects/tiger_radio";
	await runImplementation("task", tigerRadio, h.runner, h.transitioner, () => {});
	assert.deepEqual(h.calls[1][1].slice(-4), ["--config", `${tigerRadio}/config/architecture.yml`, "--format", "json"]);
	assert.deepEqual(h.calls[2][1].slice(-2), ["--config", `${tigerRadio}/config/architecture.yml`]);
	assert.equal(await discoverSextantConfig(tigerRadio), `${tigerRadio}/config/architecture.yml`);
});
test("fails closed for BRFX and Sextant failures", async () => {
	for (const overrides of [{ "brfx work": result("nope", 2, "broken") }, { "sextant explain": result("", 1, "orientation failed") }, { "sextant prompt": result("", 1, "assembly failed") }]) {
		const h = harness(overrides); await assert.rejects(runImplementation("task", "/repo", h.runner, h.transitioner, () => {})); assert.equal(h.messages.length, 0);
	}
});
test("does not open gate when governing transition fails", async () => {
	const h = harness(), evidence = [];
	await assert.rejects(runImplementation("task", "/repo", h.runner, { sendUserMessage: async () => { throw new Error("transition failed"); } }, (x) => evidence.push(x)), /transition failed/);
	assert.equal(evidence.at(-1).mutationGate, "closed");
});
test("persists a Work Item immediately and reuses it for unresolved retries", async () => {
	const handlers = {}, commands = {}, entries = [], executions = [];
	let setupAttempt = 0;
	const pi = {
		on: (name, handler) => { handlers[name] = handler; },
		registerCommand: (name, options) => { commands[name] = options; },
		appendEntry: (type, data) => entries.push({ type, data }), sendUserMessage: async () => {},
		exec: async (command, args, options) => {
			executions.push({ command, args, options });
			if (command === "brfx") return result(brfxOutput("WRK-RETRY"));
			if (setupAttempt === 0 && args[0] === "explain") return result("", 2, "orientation unavailable");
			return args[0] === "explain" ? result("{}") : result("assembled prompt");
		},
	};
	const extension = await import("../extensions/brfx-sextant-control-plane.js?retry");
	extension.default(pi);
	const ctx = { cwd: "/repo", signal: undefined, ui: { notify: () => {} } };
	await commands.implement.handler("retry this exact intent", ctx);
	assert.equal(executions.filter((x) => x.command === "brfx").length, 1);
	assert.equal(entries.find((x) => x.type === "brfx-sextant-control-plane-state").data.status, "unresolved");
	setupAttempt = 1;
	await commands.implement.handler("retry this exact intent", ctx);
	assert.equal(executions.filter((x) => x.command === "brfx").length, 1);
	assert.equal(executions.filter((x) => x.command === "sextant").length, 3);
	assert.equal(entries.at(-1).data.status, "completed");
});
test("restores unresolved Work Item state from the Pi session", async () => {
	const handlers = {}, commands = {}, executions = [];
	const state = { intent: "restored intent", workItemId: "WRK-RESTORED", seedPath: "/repo/docs/work/WRK-RESTORED/seed.md", status: "unresolved" };
	const pi = {
		on: (name, handler) => { handlers[name] = handler; },
		registerCommand: (name, options) => { commands[name] = options; }, appendEntry: () => {}, sendUserMessage: async () => {},
		exec: async (command, args) => { executions.push({ command, args }); return command === "sextant" && args[0] === "explain" ? result("{}") : result("assembled prompt"); },
	};
	const extension = await import("../extensions/brfx-sextant-control-plane.js?restore");
	extension.default(pi);
	await handlers.session_start({}, { sessionManager: { getEntries: () => [{ type: "custom", customType: "brfx-sextant-control-plane-state", data: state }] } });
	await commands.implement.handler(state.intent, { cwd: "/repo", signal: undefined, ui: { notify: () => {} } });
	assert.equal(executions.some((x) => x.command === "brfx"), false);
	assert.deepEqual(executions[0].args, ["explain", "--root", "/repo", "--format", "json"]);
});
test("rejects a different intent while an unresolved Work Item is active", async () => {
	const handlers = {}, commands = {}, notices = [], entries = [];
	const pi = {
		on: (name, handler) => { handlers[name] = handler; }, registerCommand: (name, options) => { commands[name] = options; },
		appendEntry: (type, data) => entries.push({ type, data }), sendUserMessage: async () => {},
		exec: async (command, args) => command === "brfx" ? result(brfxOutput("WRK-ACTIVE")) : result("", 2, "blocked"),
	};
	const extension = await import("../extensions/brfx-sextant-control-plane.js?conflict");
	extension.default(pi);
	const ctx = { cwd: "/repo", signal: undefined, ui: { notify: (message) => notices.push(message) } };
	await commands.implement.handler("first intent", ctx);
	await commands.implement.handler("different intent", ctx);
	assert.match(notices.at(-1), /retry its exact intent/);
	assert.equal(entries.filter((x) => x.type === "brfx-sextant-control-plane-state").length, 1);
});
test("detects common shell writes conservatively", () => {
	assert.equal(isMutatingBash("echo hi > file.txt"), true); assert.equal(isMutatingBash("git status --short"), false); assert.equal(isMutatingBash("sed -i 's/a/b/' file"), true); assert.equal(isMutatingBash("find src -type f"), false);
});
test("registers /implement and enforces the Pi mutation gate", async () => {
	const handlers = {}, commands = {}, executions = [];
	const pi = {
		on: (name, handler) => { handlers[name] = handler; },
		registerCommand: (name, options) => { commands[name] = options; },
		appendEntry: () => {},
		sendUserMessage: async () => {},
		exec: async (command, args, options) => {
			executions.push({ command, args, options });
			return command === "brfx" ? result(brfxOutput()) : command === "sextant" && args[0] === "explain" ? result("{}") : result("assembled prompt");
		},
	};
	const extension = await import("../extensions/brfx-sextant-control-plane.js");
	extension.default(pi);
	const blocked = await handlers.tool_call({ toolName: "write", input: {} });
	assert.equal(blocked.block, true);
	await commands.implement.handler("bounded", {
		cwd: "/repo", signal: undefined, ui: { notify: () => {} }, appendEntry: () => {},
	});
	assert.deepEqual(executions.map((x) => x.command), ["brfx", "sextant", "sextant"]);
	assert.ok(executions.every((x) => x.options.cwd === "/repo"));
	assert.equal(await handlers.tool_call({ toolName: "write", input: {} }), undefined);
});
test("keeps the gate closed when Pi process execution returns non-zero", async () => {
	const handlers = {}, commands = {}, notices = [];
	const pi = {
		on: (name, handler) => { handlers[name] = handler; },
		registerCommand: (name, options) => { commands[name] = options; },
		appendEntry: () => {}, sendUserMessage: async () => {},
		exec: async () => result("BRFX failed", 7, "permission denied"),
	};
	const extension = await import("../extensions/brfx-sextant-control-plane.js?failure");
	extension.default(pi);
	await commands.implement.handler("bounded", { cwd: "/repo", signal: undefined, ui: { notify: (message) => notices.push(message) } });
	assert.match(notices[0], /mutation gate remains closed/);
	assert.equal((await handlers.tool_call({ toolName: "write", input: {} })).block, true);
});
