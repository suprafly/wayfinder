import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { createWayfinderMcpService } from "../src/mcp/wayfinder-server.js";

function fakeStack() {
	const task = { workflowKind: "audit", repositoryRoot: "/repo", mutationPolicy: "audit-read-only", governingPrompt: "governed", workItem: { workItemId: "WRK-TEST", repositoryRoot: "/repo" }, architecturalOrientation: { orientationProjection: "orientation" }, repositoryContext: { root: "/repo" } };
	const calls = [];
	return {
		calls,
		core: {
			prepareGovernedTask: async () => task,
			completeExecution: async (_task, execution) => { calls.push(execution); return { workflowState: "complete", verification: { status: "completed" }, state: {} }; },
		},
		workContext: { recordRun: async () => ({ applied_changes: [{ path: "docs/work/WRK-TEST/runs/RUN-TEST.yml" }] }) },
	};
}

test("Wayfinder MCP exposes native prepare/settle tools without an agent loop", async () => {
	const stack = fakeStack();
	const service = createWayfinderMcpService({ stackFactory: () => stack, runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
	assert.ok(service.tools.some((tool) => tool.name === "wayfinder_audit_prepare"));
	const prepared = await service.call("wayfinder_audit_prepare", { intent: "inspect behavior", repository_root: "/repo" });
	assert.equal(prepared.run_id, "RUN-TEST");
	assert.equal(prepared.mutation_policy, "audit-read-only");
	const settled = await service.call("wayfinder_audit_settle", { run_id: "RUN-TEST", report: "DURABLE_FINDINGS_JSON\n[]" });
	assert.equal(settled.workflow_state, "complete");
	assert.equal(stack.calls.length, 1);
	assert.equal(stack.calls[0].assistant_text, "DURABLE_FINDINGS_JSON\n[]");
});

test("Wayfinder MCP tool names use callable underscore namespaces", () => {
	const service = createWayfinderMcpService({ stackFactory: () => fakeStack(), runner: async () => ({ code: 0, stdout: "", stderr: "" }) });
	for (const tool of service.tools) assert.match(tool.name, /^wayfinder_[a-z_]+$/);
});

test("bundled plugin artifact uses a relative MCP entrypoint", async () => {
	const pluginRoot = new URL("../plugins/wayfinder/", import.meta.url);
	const mcp = JSON.parse(await readFile(new URL(".mcp.json", pluginRoot), "utf8"));
	assert.equal(mcp.mcpServers.wayfinder.command, "/bin/sh");
	assert.deepEqual(mcp.mcpServers.wayfinder.args, ["server/launch-wayfinder-mcp.sh"]);
	assert.equal(mcp.mcpServers.wayfinder.cwd, ".");
	assert.equal(JSON.stringify(mcp).includes("/home/"), false);
	assert.equal(JSON.stringify(mcp).includes("projects/wayfinder"), false);
	assert.equal(JSON.stringify(mcp).includes("plugins/wayfinder/server"), false);
	const launcher = await readFile(new URL("server/launch-wayfinder-mcp.sh", pluginRoot), "utf8");
	assert.match(launcher, /readlink -f/);
	assert.match(launcher, /exec "\$NODE_EXECUTABLE"/);
	assert.equal(launcher.includes("/home/x24") || launcher.includes("projects/wayfinder"), false);
	assert.equal((await readFile(new URL("server/wayfinder-mcp.mjs", pluginRoot), "utf8")).includes("server entry reached"), true);
});

test("installed plugin artifact completes an MCP handshake from its own root", async () => {
	const source = new URL("../plugins/wayfinder/", import.meta.url);
	const temporaryRoot = await mkdtemp(join(tmpdir(), "wayfinder-plugin-"));
	const installedRoot = join(temporaryRoot, "cache", "personal", "wayfinder", "0.1.0");
	await cp(source, installedRoot, { recursive: true });
	try {
		const inputPath = join(temporaryRoot, "handshake.jsonl");
		await writeFile(inputPath, [
			JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
			JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
		].join("\n") + "\n");
		const entrypoint = join(installedRoot, "server", "wayfinder-mcp.mjs");
		const input = await readFile(inputPath);
		const previousStdin = process.stdin;
		const previousWrite = process.stdout.write;
		const stdout = [];
		Object.defineProperty(process, "stdin", { configurable: true, value: { async *[Symbol.asyncIterator]() { yield input; } } });
		process.stdout.write = (chunk) => { stdout.push(String(chunk)); return true; };
		try {
			await import(`${pathToFileURL(entrypoint).href}?handshake-test=${Date.now()}`);
		} finally {
			Object.defineProperty(process, "stdin", { configurable: true, value: previousStdin });
			process.stdout.write = previousWrite;
		}
		const rawStdout = stdout.join("");
		const responses = rawStdout.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
		assert.equal(responses.length, 2, `stdout=${JSON.stringify(rawStdout)}`);
		assert.equal(responses[0].id, 1);
		assert.equal(responses[0].result.serverInfo.name, "wayfinder");
		assert.equal(responses[1].id, 2);
		assert.ok(responses[1].result.tools.some((tool) => tool.name === "wayfinder_audit_prepare"));
	} finally {
		await rm(temporaryRoot, { recursive: true, force: true });
	}
});
