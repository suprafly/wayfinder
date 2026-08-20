import assert from "node:assert/strict";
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
