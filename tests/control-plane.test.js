import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { analyzeDirectRules, buildOrientationProjection, buildArchitecturalOrientationProjection, composeGovernedPrompt, createWorkflowTiming, deriveRuleFamilyCandidates, discoverLatestWorkItem, discoverSextantConfig, discoverVerificationConfig, elapsedForTiming, finishWorkflowTiming, formatElapsed, formatVerificationResults, isMutatingBash, isUnsafeVerificationCommand, orientWithSextant, parseOrientationInventory, recoverWorkItem, resolveAmendWorkItem, restoreControlPlaneState, runVerification, selectDirectArchitectures, selectDirectConcepts, selectDirectRules, selectRuleFamilies, transitionToGovernedTurn, updateWorkflowPhase } from "../src/control-plane.js";
import { createGovernedTask } from "../src/core/governed-task.js";
import { createWayfinderCore } from "../src/core/workflow.js";
import { createWayfinderReferenceStack } from "../src/composition-root.js";
import { createWayfinderVerificationPort } from "../src/core/verification.js";
import { inspectProseAuditFindings, parseAuditResult, validateAuditResult, eligibleAuditFindings } from "../src/core/audit-findings.js";
import { extractAuditExecutionResult } from "../src/adapters/pi.js";
import { createBrfxWorkContext } from "../src/adapters/brfx.js";
import { capabilityClassesForTools } from "../src/core/ports.js";
import { classifyRepositoryPath, createRepositoryContext, guardRepositoryRead } from "../src/core/repository-context.js";
import { ADR_PROPOSAL_MARKER, ADR_PROPOSAL_STATUSES, createAdrProposalWorkflow, deriveAdrEvidenceWarnings, formatAdrProposal, normalizeAdrProposal, parseAdrProposal, proposalFingerprint } from "../src/core/adr.js";
import { ensureFinalNewline, normalizeGeneratedMarkdown } from "../src/core/generated-text.js";
import { AMENDMENT_SLUG_MAX_LENGTH, slugifyAmendmentIntent } from "../src/core/amendment.js";
import { createCodexAgentExecutionPort, codexThreadOptions, AgentExecutionError } from "../src/adapters/codex.js";

const result = (stdout, code = 0, stderr = "") => ({ stdout, stderr, code });
const brfxOutput = (id = "WRK-01TEST--bounded") => JSON.stringify({ applied_changes: [{ path: `docs/work/${id}/seed.md`, operation: "create_file" }] });
const adrProposal = (classification, overrides = {}) => ({
	classification,
	reasoning: `Investigation result for ${classification}.`,
	title: "Define selection state lifecycle",
	decision_summary: "Make selection state ownership and lifecycle explicit.",
	context: "Selection state needs a durable architectural boundary.",
	consequences: "The lifecycle is explicit and reviewable.",
	alternatives: [], existing_authority: [], supersedes: [], retains: [], evidence: [], open_questions: [],
	...overrides,
});

function codexTask(overrides = {}) {
	return { workflowKind: "audit", repositoryRoot: "/repo", governingPrompt: "inspect", mutationPolicy: "audit-read-only", ...overrides };
}

function fakeCodex(events, capture = {}) {
	return { startThread: (options) => { capture.options = options; return { id: "thread-test", runStreamed: async (prompt, turnOptions) => { capture.prompt = prompt; capture.turnOptions = turnOptions; return { events: (async function* () { for (const event of events) yield event; })() }; } }; } };
}

test("Codex adapter maps streamed lifecycle to one terminal settlement", async () => {
	const capture = {};
	const adapter = createCodexAgentExecutionPort({ client: fakeCodex([
		{ type: "item.completed", item: { type: "command_execution", command: "rg" } },
		{ type: "item.completed", item: { type: "agent_message", text: "DURABLE_FINDINGS_JSON\n[]" } },
		{ type: "item.completed", item: { type: "command_execution", command: "git diff" } },
		{ type: "turn.completed", usage: { input_tokens: 1 } },
	], capture) });
	const result = await adapter.start(codexTask());
	assert.equal(result.execution_status, "completed");
	assert.equal(result.adapter, "codex");
	assert.equal(result.assistant_text, "DURABLE_FINDINGS_JSON\n[]");
	assert.equal(capture.options.workingDirectory, "/repo");
	assert.equal(capture.options.sandboxMode, "read-only");
	assert.equal(capture.options.approvalPolicy, "never");
	assert.equal(capture.options.networkAccessEnabled, false);
});

test("Codex adapter maps provider-neutral schema and implement policy", async () => {
	const capture = {};
	const schema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] };
	const adapter = createCodexAgentExecutionPort({ client: fakeCodex([
		{ type: "item.completed", item: { type: "agent_message", text: '{"answer":"ok"}' } },
		{ type: "turn.completed", usage: {} },
	], capture), codexOptions: { model: "configured-model" } });
	const result = await adapter.start(codexTask({ workflowKind: "implement", mutationPolicy: "implement-open-after-transition", outputSchema: schema }));
	assert.deepEqual(result.structured_result, { answer: "ok" });
	assert.equal(capture.options.sandboxMode, "workspace-write");
	assert.equal(capture.options.approvalPolicy, "on-request");
	assert.equal(capture.options.model, "configured-model");
	assert.deepEqual(capture.turnOptions.outputSchema, schema);
});

test("Codex adapter fails when a turn never reaches terminal settlement", async () => {
	const adapter = createCodexAgentExecutionPort({ client: fakeCodex([{ type: "item.completed", item: { type: "agent_message", text: "not terminal" } }]) });
	await assert.rejects(() => adapter.start(codexTask()), (error) => error instanceof AgentExecutionError && error.code === "CODEX_TURN_INCOMPLETE");
});

test("Codex ADR authoring remains exact-file constrained", async () => {
	let calls = 0;
	const runner = async () => ({ code: 0, stdout: (calls++ < 3 ? ["docs/adr.md"] : ["docs/adr.md", "src/unexpected.js"]).join("\n") });
	const capture = {};
	const adapter = createCodexAgentExecutionPort({ client: fakeCodex([{ type: "turn.completed", usage: {} }], capture), repositoryRunner: runner });
	await adapter.start(codexTask({ workflowKind: "adr", mutationPolicy: "adr-authoring", authorizedMutationPath: "docs/adr.md" }));
	assert.equal(capture.options.sandboxMode, "workspace-write");
	await assert.rejects(() => adapter.start(codexTask({ workflowKind: "adr", mutationPolicy: "adr-authoring", authorizedMutationPath: "docs/adr.md" })), (error) => error.code === "MUTATION_SCOPE_VIOLATION");
});

test("Codex policy mapping fails closed for unknown policies", () => {
	assert.throws(() => codexThreadOptions(codexTask({ mutationPolicy: "unknown" })), /Unsupported mutation policy/);
});

function makePi(options = {}) {
	const handlers = {}, commands = {}, entries = [], executions = [], notices = [], statuses = [], seedContents = [], toolOverrides = {};
	let activeTools = options.activeTools ?? ["read", "grep", "find", "ls", "bash", "edit", "write"];
	const pi = {
		on: (name, handler) => { handlers[name] = handler; },
		registerCommand: (name, command) => { commands[name] = command; },
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		sendUserMessage: async (prompt) => { pi.messages.push(prompt); },
		getActiveTools: () => [...activeTools],
		setActiveTools: (names) => { activeTools = [...names]; },
		messages: [],
		exec: async (command, args, execOptions) => {
				executions.push({ command, args, options: execOptions });
			if (options.exec) return options.exec(command, args, execOptions);
			if (command === "brfx" && args[0] === "work" && args[1] === "new") seedContents.push(await readFile(args[4], "utf8"));
			if (command === "brfx" && args[0] === "work" && args[1] === "finding") { seedContents.push(await readFile(args[5], "utf8")); return result(JSON.stringify({ applied_changes: [{ path: `docs/work/${args[2]}/findings/001-${args[3]}.md`, operation: "create_file" }] })); }
			if (command === "brfx" && args[0] === "work" && args[1] === "amend") { seedContents.push(await readFile(args[5], "utf8")); return result(JSON.stringify({ applied_changes: [{ path: `docs/work/${args[2]}/amendments/001-${args[3]}.md`, operation: "create_file" }] })); }
			if (command === "brfx" && args[0] === "work" && args[1] === "run") return result(JSON.stringify({ applied_changes: [{ path: `docs/work/${args[2]}/runs/01TEST.yml`, operation: "create_file" }] }));
			if (command === "brfx") return result(brfxOutput(options.workItemId ?? "WRK-01TEST--bounded"));
			if (args[0] === "explain") return result("{}");
			return result(`assembled ${args[2]}`);
		},
	};
	if (options.toolOverride) {
		pi.registerTool = (tool) => { toolOverrides[tool.name] = tool; };
		pi.getToolDefinition = (name) => ({ name, parameters: { type: "object" }, execute: async (...args) => { pi.originalToolExecutions = (pi.originalToolExecutions ?? 0) + 1; return options.toolExecute ? options.toolExecute(name, ...args) : { content: [{ type: "text", text: "executed" }] }; } });
	}
	return { pi, handlers, commands, entries, executions, notices, statuses, seedContents, toolOverrides, messages: pi.messages, get activeTools() { return activeTools; }, ctx: (cwd = "/repo") => ({ cwd, signal: undefined, ...(options.modelContext ?? {}), ui: { notify: (message) => notices.push(message), ...(options.status ? { setStatus: (_key, value) => statuses.push(value) } : {}) } }) };
}

async function loadExtension(pi, suffix) {
	const extension = await import(`../extensions/brfx-sextant-control-plane.js?${suffix}`);
	extension.default(pi);
}

test("/work creates a Work Item, preserves exact intent, and stays read-only", async () => {
	const h = makePi(); await loadExtension(h.pi, "work-create");
	const intent = "  exact intent\nwithout inference  ";
	await h.commands.work.handler(intent, h.ctx());
	assert.equal(h.executions.filter((x) => x.command === "brfx").length, 1);
	assert.equal(h.seedContents[0], `${intent}\n`);
	assert.equal(h.executions.filter((x) => x.command === "sextant").length, 0);
	assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
	assert.equal(h.entries.find((x) => x.customType === "brfx-sextant-control-plane-state").data.workItemId, "WRK-01TEST");
});

test("BRFX Work Item paths resolve to canonical IDs for run, finding, and amendment", async () => {
	const canonicalId = "WRK-01ABCDEF0123456789ABCDEF01";
	const recovered = recoverWorkItem({ applied_changes: [{ path: `docs/work/${canonicalId}--selection-projection-audit/seed.md` }] }, "/repo");
	assert.equal(recovered.workItemId, canonicalId);
	assert.match(recovered.workItemDir, new RegExp(`${canonicalId}--selection-projection-audit$`));
	const calls = [];
	const context = createBrfxWorkContext({ run: async (command, args) => {
		calls.push({ command, args });
		return result(JSON.stringify({ applied_changes: [] }));
	} });
	const workItem = { ...recovered, repositoryRoot: "/repo" };
	await context.recordRun(workItem);
	await context.recordFinding(workItem, { slug: "durable-conclusion", markdown: "# Conclusion\n\nEvidence-backed." });
	await context.recordAmendment(workItem, { slug: "clarify-scope", markdown: "# Amendment\n\nClarified." });
	assert.deepEqual(calls.map(({ args }) => [args[0], args[1], args[2]]), [
		["work", "run", canonicalId],
		["work", "finding", canonicalId],
		["work", "amend", canonicalId],
	]);
});

test("/work retries reuse unresolved Work Item and reject conflicting intent", async () => {
	const h = makePi(); await loadExtension(h.pi, "work-retry");
	await h.commands.work.handler("same", h.ctx());
	await h.commands.work.handler("same", h.ctx());
	await h.commands.work.handler("different", h.ctx());
	assert.equal(h.executions.filter((x) => x.command === "brfx").length, 1);
	assert.match(h.notices.at(-1), /unresolved workflow already exists/);
});

test("completed workflow permits a new Work Item", async () => {
	const h = makePi(); await loadExtension(h.pi, "work-after-complete");
	await h.commands.implement.handler("first", h.ctx());
	await h.handlers.agent_settled({}, h.ctx());
	await h.commands.work.handler("second", h.ctx());
	assert.equal(h.executions.filter((x) => x.command === "brfx").length, 2);
});

test("/assemble requires active Work Item and never creates one", async () => {
	const empty = makePi(); await loadExtension(empty.pi, "assemble-empty");
	await empty.commands.assemble.handler("implement", empty.ctx());
	assert.equal(empty.executions.length, 0); assert.match(empty.notices[0], /requires an active BRFX Work Item/);

	const h = makePi(); await loadExtension(h.pi, "assemble-active");
	await h.commands.work.handler("task", h.ctx());
	await h.commands.assemble.handler("audit", h.ctx());
	assert.deepEqual(h.executions.map((x) => x.args[0]), ["work", "explain", "prompt"]);
	assert.equal(h.executions[2].args[2], "audit");
	assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
});

test("/assemble passes arbitrary valid prompt IDs and rejects invalid IDs", async () => {
	const h = makePi(); await loadExtension(h.pi, "assemble-ids"); await h.commands.work.handler("task", h.ctx());
	await h.commands.assemble.handler("Bad/Prompt", h.ctx());
	assert.match(h.notices.at(-1), /valid lowercase Sextant prompt ID/);
	await h.commands.assemble.handler("custom_prompt-2", h.ctx());
	assert.equal(h.executions.at(-1).args[2], "custom_prompt-2");
});

test("/implement composes Work Item, orientation, assembly, transition, and opens mutation", async () => {
	const h = makePi(); await loadExtension(h.pi, "implement-compose");
	await h.commands.implement.handler("implement this", h.ctx());
	assert.deepEqual(h.executions.map((x) => x.command), ["brfx", "sextant", "sextant"]);
	assert.equal(h.executions[2].args[2], "implement"); assert.equal(h.messages.length, 1);
	assert.equal(await h.handlers.tool_call({ toolName: "write", input: {} }), undefined);
});

test("/implement retries after setup failure without a second BRFX Work Item", async () => {
	let fail = true;
	const h = makePi({ exec: (command, args) => {
		if (command === "brfx") return result(brfxOutput("WRK-RETRY"));
		if (fail && args[0] === "explain") return result("", 2, "orientation failed");
		return args[0] === "explain" ? result("{}") : result("assembled implement");
	} });
	await loadExtension(h.pi, "implement-retry"); await h.commands.implement.handler("retry", h.ctx());
	fail = false; await h.commands.implement.handler("retry", h.ctx());
	assert.equal(h.executions.filter((x) => x.command === "brfx").length, 1); assert.equal(h.messages.length, 1);
});

test("execution preflight blocks incidental Work Item creation but leaves /work persistence-only", async () => {
	const modelContext = { model: { provider: "ollama", id: "missing" }, modelRegistry: { getProvider: () => undefined, getProviderAuth: () => undefined } };
	const h = makePi({ modelContext }); await loadExtension(h.pi, "preflight-ordering");
	await h.commands.audit.handler("provider unavailable", h.ctx());
	await h.commands.implement.handler("provider unavailable", h.ctx());
	assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[1] === "new").length, 0);
	assert.match(h.notices.at(-1), /provider.*not ready|provider.*available/i);
	await h.commands.work.handler("durable intent", h.ctx());
	assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[1] === "new").length, 1);
});

test("/finding and /amend remain provider-independent persistence operations", async () => {
	const modelContext = { model: { provider: "ollama", id: "missing" }, modelRegistry: { getProvider: () => undefined, getProviderAuth: () => undefined } };
	const h = makePi({ modelContext }); await loadExtension(h.pi, "persistence-without-provider");
	await h.commands.work.handler("durable intent", h.ctx());
	await h.commands.finding.handler("finding-slug\n# Finding", h.ctx());
	await h.commands.amend.handler("amend-slug\n# Amendment", h.ctx());
	assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[1] === "new").length, 1);
	assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[1] === "finding").length, 1);
	assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[1] === "amend").length, 1);
});

test("/audit uses audit prompt and remains read-only after transition", async () => {
	assert.match(await readFile(new URL("../docs/prompts/audit.md", import.meta.url), "utf8"), /no files were changed|no files changed/i);
	const h = makePi(); await loadExtension(h.pi, "audit"); await h.commands.audit.handler("inspect", h.ctx());
	assert.equal(h.executions.at(-1).args[2], "audit"); assert.equal(h.executions.filter((x) => x.command === "brfx").length, 2); assert.equal(h.messages.length, 1);
	assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
	assert.equal((await h.handlers.tool_call({ toolName: "bash", input: { command: "touch new-file" } })).block, true);
});

test("audit blocked writes give structured finding guidance and evidence repeated attempts", async () => {
	const h = makePi(); await loadExtension(h.pi, "audit-blocked-guidance");
	await h.commands.audit.handler("inspect", h.ctx());
	const first = await h.handlers.tool_call({ toolName: "write", input: { path: "AUDIT_FINDINGS.md" } });
	const second = await h.handlers.tool_call({ toolName: "write", input: { path: "AUDIT_FINDINGS.md" } });
	assert.equal(first.block, true); assert.match(first.reason, /DURABLE_FINDINGS_JSON/); assert.match(first.reason, /Do not retry/);
	assert.match(second.reason, /another filename/);
	assert.equal(h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane" && entry.data.type === "blocked-repository-mutation").length, 2);
	assert.equal((await h.handlers.tool_call({ toolName: "edit", input: { path: "docs/work/x" } })).block, true);
});

test("/finding requires an existing Work Item and delegates raw Markdown to BRFX", async () => {
	const empty = makePi(); await loadExtension(empty.pi, "finding-empty");
	await empty.commands.finding.handler("projection\n# Projection\n\n## Finding\n\nCanonical owner.", empty.ctx());
	assert.match(empty.notices.at(-1), /requires an existing BRFX Work Item/);
	assert.equal(empty.executions.length, 0);

	const h = makePi(); await loadExtension(h.pi, "finding-command");
	await h.commands.work.handler("inspect projection", h.ctx());
	await h.commands.finding.handler("Projection Finding\n# Projection\n\n## Finding\n\nCanonical owner.", h.ctx());
	const findingCall = h.executions.find((call) => call.args[1] === "finding");
	assert.equal(findingCall.args[2], "WRK-01TEST");
	assert.equal(findingCall.args[3], "Projection Finding");
	assert.equal(h.seedContents.at(-1), "# Projection\n\n## Finding\n\nCanonical owner.\n");
	assert.match(h.notices.at(-1), /Finding recorded/);
});

test("/finding fails closed when BRFX persistence fails", async () => {
	const h = makePi({ exec: (command, args) => {
		if (command === "brfx" && args[1] === "new") return result(brfxOutput());
		if (command === "brfx" && args[1] === "finding") return result("no", 2, "unavailable");
		return args[0] === "explain" ? result("{}") : result("assembled");
	} });
	await loadExtension(h.pi, "finding-failure"); await h.commands.work.handler("inspect", h.ctx());
	await h.commands.finding.handler("projection\n# Projection", h.ctx());
	assert.match(h.notices.at(-1), /no finding was recorded/);
});

test("audit records canonical BRFX run provenance before governed execution", async () => {
	const h = makePi(); await loadExtension(h.pi, "audit-run-provenance"); await h.commands.audit.handler("inspect", h.ctx());
	const run = h.executions.find((call) => call.args[1] === "run");
	assert.equal(run.args[2], "WRK-01TEST");
	assert.equal(run.args[3], "--role"); assert.equal(run.args[4], "audit");
	assert.equal(h.entries.find((entry) => entry.data?.type === "brfx-run-command")?.data.result.applied_changes[0].path.includes("runs/"), true);
});

test("Pi tool overrides block malformed and valid audit edits before built-in execution", async () => {
	const h = makePi({ toolOverride: true }); await loadExtension(h.pi, "audit-tool-override");
	await h.commands.audit.handler("inspect", h.ctx());
	const malformed = await h.toolOverrides.edit.execute("1", { path: "/repo/file.js", edits: "not-an-array" });
	const valid = await h.toolOverrides.edit.execute("2", { path: "/repo/file.js", edits: [{ oldText: "a", newText: "b" }] });
	const write = await h.toolOverrides.write.execute("3", { path: "/repo/file.js" });
	assert.equal(malformed.details.blocked, true); assert.equal(valid.details.blocked, true); assert.equal(write.details.blocked, true); assert.equal(h.pi.originalToolExecutions ?? 0, 0);
	assert.match(malformed.content[0].text, /repository-read-only/); assert.match(valid.content[0].text, /another filename/i);
	const implementation = makePi({ toolOverride: true }); await loadExtension(implementation.pi, "implement-tool-override");
	await implementation.commands.implement.handler("change", implementation.ctx());
	await implementation.toolOverrides.edit.execute("4", { path: "/repo/file.js", edits: [{ oldText: "a", newText: "b" }] });
	assert.equal(implementation.pi.originalToolExecutions, 1);
});

test("structured audit findings parse, reject malformed or duplicate candidates, and require verification", () => {
	const zero = parseAuditResult("DURABLE_FINDINGS_JSON\n[]");
	assert.equal(zero.status, "parsed"); assert.deepEqual(zero.candidates, []);
	const one = parseAuditResult('DURABLE_FINDINGS_JSON\n[{"title":"Projection ownership","conclusion":"Projection is owned in one module.","evidence":["src/projection.js"]}]');
	assert.equal(one.candidates.length, 1);
	const duplicate = validateAuditResult({ durableFindingCandidates: [one.candidates[0], one.candidates[0]] });
	assert.equal(duplicate.candidates.length, 1); assert.match(duplicate.rejected[0].reason, /duplicate/);
	assert.equal(parseAuditResult("DURABLE_FINDINGS_JSON\nnot json").status, "malformed");
	assert.equal(eligibleAuditFindings(one, { status: "failed" }).eligible.length, 1);
});

test("existing durable finding handoff validates without a Wayfinder-specific envelope", () => {
	const zero = parseAuditResult("DURABLE_FINDINGS_JSON\n[]");
	assert.equal(zero.status, "parsed"); assert.deepEqual(zero.candidates, []);
	const one = parseAuditResult('DURABLE_FINDINGS_JSON\n[{"title":"Projection ownership","conclusion":"The canonical projection owner is explicit.","evidence":["src/projection.js","test/projection.test.js"],"durable":true}]');
	assert.equal(one.status, "parsed"); assert.equal(one.candidates.length, 1);
	assert.equal(parseAuditResult("no handoff").status, "missing");
	assert.equal(parseAuditResult("DURABLE_FINDINGS_JSON\n{bad}").status, "malformed");
});

test("settled audit prose yields bounded evidence-backed finding candidates", () => {
	const parsed = parseAuditResult(`Verdict: PASS\n\nFindings\n\n### 1. Clear ownership boundary\n\nActions delegate mechanics to transport and projection owns interpretation. Evidence: \`src/lib/transports/selection.ts\`, \`src/lib/projections/selectionProjection.ts\`.\n\n### 2. No parallel semantics\n\nNo duplicate selection derivation was found. Evidence: tests/unit/zine-editor/projections/selectionProjection.test.ts`);
	assert.equal(parsed.status, "parsed");
	assert.equal(parsed.candidates.length, 2);
	assert.equal(parsed.candidates[0].durable, true);
	assert.deepEqual(parsed.candidates[0].evidence, ["src/lib/transports/selection.ts", "src/lib/projections/selectionProjection.ts"]);
});

test("settled numbered Findings prose reaches the durable candidate stage", () => {
	const parsed = parseAuditResult(`Verdict: PASS\n\nFindings:\n\n1. Clear Ownership: The selection projection has one canonical owner.\n   - src/lib/projections/selectionProjection.ts\n   - src/lib/transports/selection.ts\n\n2. No Duplicate or Parallel Semantics: No parallel selection derivation was found.\n   - tests/unit/zine-editor/projections/selectionProjection.test.ts\n\nArchitecture Assessment:\nThe design follows SAP.`);
	assert.equal(parsed.status, "parsed");
	assert.equal(parsed.candidates.length, 2);
	assert.equal(parsed.candidates[0].title, "Clear Ownership");
	assert.equal(parsed.candidates[1].title, "No Duplicate or Parallel Semantics");
});

test("real settled audit prose exposes each bounded extraction stage", async () => {
	const settled = await readFile(new URL("./real-audit-response.txt", import.meta.url), "utf8");
	const inspected = inspectProseAuditFindings(settled);
	assert.equal(inspected.findingsSectionFound, true);
	assert.equal(inspected.parsedCandidates.length, 5);
	assert.ok(inspected.durableCandidates.length > 0);
	assert.equal(parseAuditResult(settled).candidates.length, inspected.durableCandidates.length);

	const findingWorkflowCalls = [];
	const verificationCalls = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-REAL-PROSE", seedPath: "/repo/seed.md" }) },
		finding: { execute: async (_work, input) => { findingWorkflowCalls.push(input); return { id: `F-${findingWorkflowCalls.length}` }; } },
		architectureContext: { orient: async () => ({}), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed" }) },
		verification: createWayfinderVerificationPort(async () => { verificationCalls.push(true); return { status: "completed", overall_result: "PASS", phases: [] }; }),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "real settled response", mutationPolicy: "audit-read-only" });
	const completion = await core.completeExecution(task, { status: "completed", assistant_text: settled }, { state: { auditRunId: "RUN-REAL-PROSE" } });
	assert.ok(findingWorkflowCalls.length > 0);
	assert.equal(verificationCalls.length, 1);
	assert.equal(completion.verification.status, "completed");
	assert.equal(completion.verification.overall_result, "PASS");
});

test("Audit Findings heading report reaches FindingWorkflow with extraction diagnostics", async () => {
	const settled = await readFile(new URL("./real-audit-findings-response.txt", import.meta.url), "utf8");
	const inspected = inspectProseAuditFindings(settled);
	assert.ok(inspected.recognizedFindingsSections >= 1);
	assert.ok(inspected.parsedCandidateCount > 0);
	assert.ok(inspected.deduplicatedCandidateCount > 0);
	assert.ok(inspected.durableCandidateCount > 0);
	const calls = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-AUDIT-SHAPE", seedPath: "/repo/seed.md" }) },
		finding: { execute: async (_work, input) => { calls.push(input); return { id: `F-${calls.length}` }; } },
		architectureContext: { orient: async () => ({}), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed" }) },
		verification: createWayfinderVerificationPort(async () => ({ status: "completed", overall_result: "PASS", phases: [] })),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "real heading report", mutationPolicy: "audit-read-only" });
	const completion = await core.completeExecution(task, { status: "completed", assistant_text: settled }, { state: { auditRunId: "RUN-AUDIT-SHAPE" } });
	assert.ok(calls.length > 0);
	assert.equal(completion.state.auditPersistence.findingWorkflowCalls, calls.length);
	assert.equal(completion.state.auditPersistence.finalFindingCount, calls.length);
});

test("repeated Audit Findings reports deduplicate durable conclusions", () => {
	const report = `Audit Findings\n\n### Canonical Ownership\n\nPASS\n\nProjection interpretation is owned by src/example/projection.ts while transport normalization remains in src/example/transport.ts. Corresponding tests establish the boundary.\n\nAudit Findings\n\n### Canonical Ownership\n\nPASS\n\nProjection interpretation is owned by src/example/projection.ts while transport normalization remains in src/example/transport.ts. Corresponding tests establish the boundary.`;
	const inspected = inspectProseAuditFindings(report);
	assert.equal(inspected.recognizedFindingsSections, 2);
	assert.equal(inspected.parsedCandidateCount, 2);
	assert.equal(inspected.deduplicatedCandidateCount, 1);
	assert.equal(inspected.durableCandidateCount, 1);
	assert.equal(parseAuditResult(report).candidates.length, 1);
});

test("bounded prose extraction excludes unrelated numbered sections and generic praise", () => {
	const unrelated = parseAuditResult(`Findings\n\n1. Canonical Ownership: Projection interpretation has one owner.\n   Evidence is established by src/example/projection.ts and corresponding ownership tests.\n\nValidation Results\n\n1. Test coverage passed\n2. Compilation passed\n3. Architecture check passed`);
	assert.equal(unrelated.candidates.length, 1);
	const generic = inspectProseAuditFindings("Findings\n\n1. Looks Good: Everything seems nice.");
	assert.equal(generic.parsedCandidates.length, 1);
	assert.equal(generic.durableCandidates.length, 0);
	assert.equal(parseAuditResult("Findings\n\nNo durable findings.").candidates.length, 0);
});

test("Findings heading normalization stays exact and bounded", () => {
	for (const heading of ["Findings", "Findings:", "Audit Findings", "Audit Findings:", "## Findings", "## Findings:", "## Audit Findings", "## Audit Findings:", "### Findings", "### Findings:", "### Audit Findings", "### Audit Findings:"]) {
		assert.equal(inspectProseAuditFindings(`${heading}\n\n1. Ownership Boundary: One owner is defined in src/example/owner.ts.`).findingsSectionFound, true, heading);
	}
	for (const heading of ["Potential Findings", "Finding Notes", "Findings From Tests"]) {
		assert.equal(inspectProseAuditFindings(`${heading}\n\n1. Ownership Boundary: One owner is defined in src/example/owner.ts.`).findingsSectionFound, false, heading);
	}
});

test("Pi extracts only the final assistant durable finding handoff", () => {
	const result = extractAuditExecutionResult([
		{ role: "assistant", content: "intermediate prose" },
		{ role: "tool", content: "ignored" },
		{ role: "assistant", content: [{ type: "text", text: "done\n" }, { type: "text", text: 'DURABLE_FINDINGS_JSON\n[]' }] },
	]);
	assert.equal(result.parse_status, "parsed"); assert.deepEqual(result.structured_result.durableFindingCandidates, []);
	assert.equal(extractAuditExecutionResult([{ role: "assistant", content: "PASS" }]).parse_status, "missing");
});

test("audit mutation circuit breaker spans filenames and tool kinds", async () => {
	let aborted = 0;
	const h = makePi(); await loadExtension(h.pi, "audit-circuit-breaker"); await h.commands.audit.handler("inspect", h.ctx());
	const ctx = { abort: () => { aborted += 1; } };
	const first = await h.handlers.tool_call({ toolName: "write", input: { path: "report.md" } }, ctx);
	const second = await h.handlers.tool_call({ toolName: "edit", input: { path: "report.json" } }, ctx);
	const third = await h.handlers.tool_call({ toolName: "bash", input: { command: "touch report3.md" } }, ctx);
	assert.match(first.reason, /DURABLE_FINDINGS_JSON/); assert.match(second.reason, /another filename/); assert.equal(third.terminate, true); assert.equal(aborted, 1);
	const evidence = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane" && entry.data.type === "blocked-repository-mutation");
	assert.deepEqual(evidence.map((entry) => entry.data.count), [1, 2, 3]); assert.equal(evidence.at(-1).data.circuitBreaker.status, "exhausted");
});

test("audit removes mutation tools for the agent and settles without a persistence turn", async () => {
	const h = makePi(); await loadExtension(h.pi, "audit-read-only-capability-surface");
	await h.commands.audit.handler("inspect", h.ctx());
	assert.deepEqual(h.activeTools, ["read", "grep", "find", "ls"]);
	assert.equal(h.activeTools.includes("write"), false);
	assert.equal(h.activeTools.includes("edit"), false);
	assert.equal(h.activeTools.includes("bash"), false);
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: "Verdict: PASS\n\nFindings\n\n### Clear ownership boundary\n\nThe canonical owner is explicit. Evidence: `src/owner.ts`." }] });
	await h.handlers.agent_settled({}, h.ctx());
	assert.equal(h.messages.length, 1);
	assert.deepEqual(h.activeTools, ["read", "grep", "find", "ls", "bash", "edit", "write"]);
	const state = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.lastCompletedWorkItem;
	assert.equal(state.auditPersistence.finalFindingCount, 1);
	assert.equal(h.executions.filter((call) => call.args[1] === "finding").length, 1);
});

test("implement retains mutation tools after audit capability restriction support is installed", async () => {
	const h = makePi(); await loadExtension(h.pi, "implement-capability-surface");
	await h.commands.implement.handler("change", h.ctx());
	assert.equal(h.activeTools.includes("write"), true);
	assert.equal(h.activeTools.includes("edit"), true);
});

test("repository semantic prompts delegate Concept discovery to the harness", async () => {
	const implement = await readFile(new URL("../docs/prompts/implement.md", import.meta.url), "utf8");
	const audit = await readFile(new URL("../docs/prompts/audit.md", import.meta.url), "utf8");
	for (const prompt of [implement, audit]) {
		assert.match(prompt, /harness-provided architectural orientation|harness supplies a bounded architectural orientation/i);
		assert.match(prompt, /realization paths|realization evidence/i);
		assert.doesNotMatch(prompt, /determine relevant (architecture|Concept) IDs|discover relevant Concepts from scratch/i);
	}
});

test("audit prompt treats BRFX Work Context as already resolved", async () => {
	const prompt = await readFile("docs/prompts/audit.md", "utf8");
	assert.match(prompt, /already been resolved and materially supplied by Wayfinder/);
	assert.match(prompt, /Do not rediscover the active Work Item under docs\/work/);
	assert.doesNotMatch(prompt, /Determine whether the audit has an associated Work Item/);
	assert.doesNotMatch(prompt, /Read its seed\.md, decisions\.md/);
});

test("audit restoration preserves workflow kind", async () => {
	const first = makePi({ exec: (command, args) => args[0] === "explain" ? result("", 2, "orientation unavailable") : command === "brfx" ? result(brfxOutput()) : result("assembled") });
	await loadExtension(first.pi, "audit-restore-first"); await first.commands.audit.handler("audit me", first.ctx());
	const second = makePi(); await loadExtension(second.pi, "audit-restore-second");
	await second.handlers.session_start({}, { sessionManager: { getEntries: () => first.entries } });
	await second.commands.audit.handler("audit me", second.ctx());
	assert.equal(second.executions.filter((x) => x.command === "brfx").length, 0);
	assert.equal(second.executions.at(-1).args[2], "audit");
});

test("repository context front-loads bounded topology and identifies directory targets", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-repository-context-"));
	try {
		await mkdir(join(root, "src/lib/projections"), { recursive: true });
		await mkdir(join(root, "src/lib/surfaces/editor"), { recursive: true });
		await mkdir(join(root, "src/lib/transports"), { recursive: true });
		await mkdir(join(root, "tests/unit/zine-editor/projections"), { recursive: true });
		await mkdir(join(root, "docs/work"), { recursive: true });
		await mkdir(join(root, "node_modules/generated"), { recursive: true });
		await mkdir(join(root, "dist/bundle"), { recursive: true });
		await writeFile(join(root, "src/lib/transports/selection.ts"), "export {}\n", "utf8");
		await writeFile(join(root, "package.json"), "{}\n", "utf8");
		const context = await createRepositoryContext({ limits: { topLevel: 20, childrenPerDirectory: 10, relevantTrees: 10, depth: 2 } }).gather({
			repositoryRoot: root,
			workContext: { workItemId: "WRK-TOPOLOGY", seedPath: join(root, "docs/work/seed.md") },
			orientation: { directConcepts: [{ realization: ["src/lib/projections/**", "src/lib/transports/selection.ts"] }] },
		});
		assert.equal(context.workContext.workItemId, "WRK-TOPOLOGY");
		assert.equal(context.topLevel.find((entry) => entry.name === "src").type, "directory");
		assert.equal(context.topLevel.find((entry) => entry.name === "package.json").type, "file");
		assert.equal(context.topLevel.some((entry) => ["node_modules", "dist"].includes(entry.name)), false);
		const transport = context.relevantTrees.find((tree) => tree.path === "src/lib/transports");
		assert.equal(transport.entries.find((entry) => entry.name === "selection.ts").type, "file");
		const surfaces = context.relevantTrees.find((tree) => tree.path === "src/lib");
		assert.equal(surfaces.entries.find((entry) => entry.name === "surfaces").type, "directory");
		assert.match(context.presentation, /Do not use external web search/);
		assert.doesNotMatch(context.presentation, /node_modules|dist/);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("repository context protects exact realization files and ranks relevant layers before unrelated landmarks", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-repository-priority-"));
	try {
		for (const path of ["src/lib/actions", "src/lib/projections", "src/lib/transports", "tests/projections", "src/lib/content", "src/lib/publication", "src/lib/adapters/assetStore"]) await mkdir(join(root, path), { recursive: true });
		for (const path of ["src/lib/actions/a.ts", "src/lib/actions/b.ts", "src/lib/projections/p.ts", "src/lib/transports/t.ts", "tests/projections/p.test.ts", "src/lib/content/unrelated.ts", "src/lib/publication/unrelated.ts", "src/lib/adapters/assetStore/unrelated.ts"]) await writeFile(join(root, path), "export {}\n", "utf8");
		const context = await createRepositoryContext({ limits: { topLevel: 20, childrenPerDirectory: 2, relevantTrees: 5, maxLines: 30 } }).gather({
			repositoryRoot: root,
			intent: "canonical projection ownership",
			orientation: { directConcepts: [{ realization: ["src/lib/actions/a.ts", "src/lib/actions/b.ts", "src/lib/projections/p.ts", "src/lib/transports/t.ts", "tests/projections/p.test.ts"] }] },
		});
		assert.deepEqual(context.exactFiles, ["src/lib/actions/a.ts", "src/lib/actions/b.ts", "src/lib/projections/p.ts", "src/lib/transports/t.ts", "tests/projections/p.test.ts"]);
		assert.match(context.presentation, /src\/lib\/actions\/a\.ts \[file\]/);
		const paths = context.relevantTrees.map((tree) => tree.path);
		assert.ok(paths.includes("src/lib/actions"));
		assert.ok(paths.includes("src/lib/projections"));
		assert.ok(paths.includes("src/lib/transports"));
		assert.ok(paths.indexOf("src/lib/actions") < (paths.indexOf("src/lib/content") === -1 ? Infinity : paths.indexOf("src/lib/content")));
		assert.ok(paths.indexOf("src/lib/projections") < (paths.indexOf("src/lib/publication") === -1 ? Infinity : paths.indexOf("src/lib/publication")));
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("repository path knowledge distinguishes files, directories, complete absence, and partial uncertainty", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-repository-knowledge-"));
	try {
		await mkdir(join(root, "src/lib/actions"), { recursive: true });
		await writeFile(join(root, "src/lib/actions/a.ts"), "export {}\n", "utf8");
		await writeFile(join(root, "src/lib/actions/b.ts"), "export {}\n", "utf8");
		const complete = await createRepositoryContext({ limits: { relevantTrees: 3, childrenPerDirectory: 10 } }).gather({ repositoryRoot: root, orientation: { realization: ["src/lib/actions/a.ts"] } });
		assert.equal(classifyRepositoryPath(complete, "src/lib/actions").status, "directory");
		assert.equal(classifyRepositoryPath(complete, "src/lib/actions/a.ts").status, "file");
		assert.equal(classifyRepositoryPath(complete, "src/lib/actions/index.ts").status, "absent-complete");
		assert.equal((await guardRepositoryRead(complete, "src/lib/actions")).allowed, false);
		assert.match((await guardRepositoryRead(complete, "src/lib/actions")).reason, /directory/);
		assert.equal((await guardRepositoryRead(complete, "src/lib/actions/a.ts")).allowed, true);
		assert.match((await guardRepositoryRead(complete, "src/lib/actions/index.ts")).reason, /complete supplied manifest/);
		const partial = await createRepositoryContext({ limits: { relevantTrees: 3, childrenPerDirectory: 1 } }).gather({ repositoryRoot: root, orientation: { realization: ["src/lib/actions/a.ts"] } });
		assert.equal(partial.relevantTrees.find((tree) => tree.path === "src/lib/actions").manifest, "partial");
		assert.equal(classifyRepositoryPath(partial, "src/lib/actions/index.ts").status, "unknown");
		assert.equal((await guardRepositoryRead(partial, "src/lib/actions/index.ts")).allowed, true);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("repository read boundary guards every known directory before the provider adapter", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-read-boundary-"));
	try {
		for (const path of ["src/lib/projections", "src/lib/actions"]) await mkdir(join(root, path), { recursive: true });
		await writeFile(join(root, "src/lib/projections/p.ts"), "export {}\n", "utf8");
		await writeFile(join(root, "src/lib/actions/a.ts"), "export {}\n", "utf8");
		const context = await createRepositoryContext({ limits: { relevantTrees: 8 } }).gather({ repositoryRoot: root, orientation: { realization: ["src/lib/projections/p.ts", "src/lib/actions/a.ts"] } });
		const providerReads = [];
		const request = async (path) => { const decision = await guardRepositoryRead(context, path, root); if (decision.allowed) providerReads.push(path); return decision; };
		for (const path of ["src/lib/projections", "src/lib/actions"]) {
			const result = await request(path);
			assert.equal(result.allowed, false);
			assert.match(result.reason, /directory/);
		}
		assert.deepEqual(providerReads, []);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("capability classes and ADR evidence warnings remain provider-neutral and advisory", () => {
	assert.deepEqual(capabilityClassesForTools(["read", "grep", "write", "bash", "web_search", "sextant"]), ["architecture_query", "external_network", "repository_mutation", "repository_read", "repository_search", "shell_execution"]);
	const proposal = adrProposal("EXISTING_ADR_GOVERNS", { reasoning: "All actions throughout the repository follow one ownership rule.", evidence: ["src/lib/actions/a.ts"] });
	const partial = { relevantTrees: [{ path: "src/lib/actions", manifest: "partial", entries: [{ name: "a.ts", type: "file" }] }] };
	assert.match(deriveAdrEvidenceWarnings(proposal, partial)[0], /partial/i);
	const complete = { relevantTrees: [{ path: "src/lib/actions", manifest: "complete", entries: [{ name: "a.ts", type: "file" }] }] };
	assert.deepEqual(deriveAdrEvidenceWarnings(proposal, complete), []);
});

test("BRFX Work Context is materialized and active control-plane paths stay out of the landmark map", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-materialized-work-"));
	try {
		const work = join(root, "docs/work/WRK-REAL--audit");
		await mkdir(join(work, "amendments"), { recursive: true });
		await mkdir(join(work, "findings"), { recursive: true });
		await mkdir(join(work, "runs"), { recursive: true });
		await mkdir(join(root, "src/lib/projections"), { recursive: true });
		await mkdir(join(root, "docs/work/unrelated"), { recursive: true });
		await writeFile(join(work, "seed.md"), "# Real audit intent\n", "utf8");
		await writeFile(join(work, "decisions.md"), "# Decisions\nUse the canonical owner.\n", "utf8");
		await writeFile(join(work, "amendments/001-scope.md"), "Narrow the audit to projection ownership.\n", "utf8");
		await writeFile(join(work, "findings/001-owner.md"), "# Canonical owner\nEvidence-backed reusable conclusion.\n", "utf8");
		await writeFile(join(work, "runs/001-audit.yml"), "run_id: RUN-REAL\nrole: audit\n", "utf8");
		await writeFile(join(root, "package.json"), "{}\n", "utf8");
		const context = await createRepositoryContext().gather({
			repositoryRoot: root,
			workContext: { workItemId: "WRK-REAL", workItemDir: work, seedPath: join(work, "seed.md"), materialized: true, seed: { path: "docs/work/WRK-REAL--audit/seed.md", content: "# Real audit intent\n" }, decisions: { path: "docs/work/WRK-REAL--audit/decisions.md", content: "# Decisions\nUse the canonical owner.\n" }, amendments: [{ id: "001-scope", path: "docs/work/WRK-REAL--audit/amendments/001-scope.md", content: "Narrow the audit to projection ownership.\n" }], findings: [{ id: "001-owner", path: "docs/work/WRK-REAL--audit/findings/001-owner.md", content: "# Canonical owner\nEvidence-backed reusable conclusion.\n" }], runs: [{ id: "001-audit", path: "docs/work/WRK-REAL--audit/runs/001-audit.yml", content: "run_id: RUN-REAL\nrole: audit\n" }] },
			orientation: { directConcepts: [{ realization: ["src/lib/projections/selection.ts"] }] },
		});
		assert.match(context.presentation, /# Real audit intent/);
		assert.match(context.presentation, /Use the canonical owner/);
		assert.match(context.presentation, /Narrow the audit/);
		assert.match(context.presentation, /Evidence-backed reusable conclusion/);
		assert.match(context.presentation, /RUN-REAL/);
		assert.doesNotMatch(context.relevantTrees.map((tree) => tree.path).join("\n"), /docs\/work/);
		assert.doesNotMatch(context.presentation, /docs\/work\/unrelated/);
		assert.match(context.presentation, /src\/lib\/projections\//);
		assert.ok(context.presentation.split("\n").length <= 90);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("audit capability restriction removes external research but preserves local read navigation", async () => {
	const h = makePi({ activeTools: ["read", "grep", "find", "ls", "web_search", "web_fetch", "web-fetch", "bash", "edit", "write"] });
	await loadExtension(h.pi, "audit-no-web-search");
	await h.commands.audit.handler("inspect local repository", h.ctx());
	assert.equal(h.activeTools.includes("web_search"), false);
	assert.equal(h.activeTools.includes("web_fetch"), false);
	assert.equal(h.activeTools.includes("web-fetch"), false);
	assert.equal(h.activeTools.includes("read"), true);
	assert.equal(h.activeTools.includes("grep"), true);
});

test("repository-local ADR removes external research and supplies the exact result contract", async () => {
	const h = makePi({ activeTools: ["read", "grep", "find", "ls", "web_search", "web_fetch", "web-fetch", "bash", "shell", "execute", "sextant", "edit", "write"] });
	await loadExtension(h.pi, "adr-result-contract");
	await h.commands.adr.handler("Determine whether existing authority already governs this decision.", h.ctx());
	assert.equal(h.activeTools.includes("web_search"), false);
	assert.equal(h.activeTools.includes("web_fetch"), false);
	assert.equal(h.activeTools.includes("web-fetch"), false);
	assert.equal(h.activeTools.includes("bash"), false);
	assert.equal(h.activeTools.includes("shell"), false);
	assert.equal(h.activeTools.includes("execute"), false);
	assert.equal(h.activeTools.includes("sextant"), false);
	assert.equal(h.activeTools.includes("read"), true);
	assert.match(h.messages[0], /complete semantic ADR proposal|containing classification/i);
	assert.match(h.messages[0], /classification/);
	assert.match(h.messages[0], /EXISTING_ADR_GOVERNS/);
	assert.match(h.messages[0], /must not prevent|do not invent novelty/i);
	assert.match(h.messages[0], /failed read|not listed as available|do not call read on a directory/i);
	assert.doesNotMatch(h.messages[0], /available: (?:bash|execute|sextant|web_search)/i);
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(adrProposal("EXISTING_ADR_GOVERNS", { reasoning: "Existing authority governs this decision." }))}` }] });
	await h.handlers.agent_settled({}, h.ctx());
});

test("ADR parses only at terminal settlement, not intermediate assistant or tool turns", async () => {
	const h = makePi(); await loadExtension(h.pi, "adr-terminal-settlement-only");
	await h.commands.adr.handler("Determine the canonical selection owner.", h.ctx());
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: "Looking at the project requirements, I need to investigate..." }] });
	assert.equal(h.notices.some((notice) => /ADR result was not valid JSON/.test(notice)), false);
	await h.handlers.tool_call({ toolName: "read", input: { path: "src/lib/actions/a.ts" } }, h.ctx());
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: "Now I have enough evidence." }] });
	assert.equal(h.notices.some((notice) => /ADR result was not valid JSON/.test(notice)), false);
	const proposal = adrProposal("EXISTING_ADR_GOVERNS");
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: JSON.stringify(proposal) }] }, h.ctx());
	assert.equal(h.notices.some((notice) => /ADR proposal could not be formed|ADR result was not valid JSON/.test(notice)), false);
	const pendingCount = h.entries.filter((entry) => entry.data?.activeWorkflow?.approvalState === "pending").length;
	await h.handlers.agent_settled({ messages: [{ role: "assistant", content: JSON.stringify(proposal) }] }, h.ctx());
	assert.equal(h.notices.filter((notice) => /Approve with \/adr approve/.test(notice)).length, 1);
	assert.equal(h.entries.filter((entry) => entry.data?.activeWorkflow?.approvalState === "pending").length, pendingCount + 1);
});

test("terminal malformed ADR result fails, while intermediate malformed prose does not", async () => {
	const h = makePi(); await loadExtension(h.pi, "adr-terminal-malformed-result");
	await h.commands.adr.handler("Investigate an architectural decision.", h.ctx());
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: "Looking at the project requirements, I need to investigate..." }] });
	assert.equal(h.notices.some((notice) => /ADR result was not valid JSON/.test(notice)), false);
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: "I could not determine the architecture." }] }, h.ctx());
	assert.equal(h.notices.some((notice) => /ADR result was not valid JSON/.test(notice)), false);
	await h.handlers.agent_settled({}, h.ctx());
	assert.match(h.notices.at(-1), /ADR result was not valid JSON/);
});

test("every governed workflow receives repository context in its compiled message", async () => {
	for (const [kind, suffix] of [["audit", "repository-context-audit"], ["implement", "repository-context-implement"], ["adr", "repository-context-adr"]]) {
		const h = makePi();
		await loadExtension(h.pi, suffix);
		await h.commands[kind].handler(`inspect ${kind} repository topology`, h.ctx());
		assert.match(h.messages[0], /Repository structure/);
		assert.match(h.messages[0], /Work Context/);
		assert.match(h.messages[0], /Repository navigation/);
	}
});

test("/amend records an amendment through canonical BRFX machinery", async () => {
	const empty = makePi(); await loadExtension(empty.pi, "amend-empty"); await empty.commands.amend.handler("change", empty.ctx());
	assert.match(empty.notices[0], /no active or completed Work Item is available/); assert.equal(empty.executions.length, 0);
	assert.equal(empty.entries.at(-2).data.resolution, "none", JSON.stringify(empty.entries));
	const h = makePi(); await loadExtension(h.pi, "amend-gap"); await h.commands.work.handler("original", h.ctx()); await h.commands.amend.handler("change", h.ctx());
	assert.match(h.notices.at(-1), /Amendment recorded/);
	assert.equal(h.executions.filter((x) => x.command === "brfx" && x.args[1] === "new").length, 1);
	assert.equal(h.executions.filter((x) => x.command === "brfx" && x.args[1] === "amend").length, 1);
	assert.equal(h.executions.find((x) => x.args[1] === "amend").args[2], "WRK-01TEST");
	assert.equal(h.executions.find((x) => x.args[1] === "amend").args[3], "change");
});

test("amendment slugs are deterministic BRFX-safe kebab case", () => {
	const cases = [
		["completed ADR lifecycle dogfood.", "completed-adr-lifecycle-dogfood"],
		["ADR dogfood: approve/reject path.", "adr-dogfood-approve-reject-path"],
		['record "scoped authoring" result', "record-scoped-authoring-result"],
		["adr...dogfood///complete", "adr-dogfood-complete"],
		["  Completed   ADR   Dogfood", "completed-adr-dogfood"],
		["ADR “approve” — completed", "adr-approve-completed"],
		["...", "amendment"],
	];
	for (const [input, expected] of cases) assert.equal(slugifyAmendmentIntent(input), expected, input);
	const long = slugifyAmendmentIntent("A ".repeat(200));
	assert.ok(long.length <= AMENDMENT_SLUG_MAX_LENGTH);
	assert.equal(long.endsWith("-"), false);
	assert.match(long, /^[a-z0-9-]+$/);
});

test("amendment command passes the sanitized slug while preserving Markdown content", async () => {
	const h = makePi(); await loadExtension(h.pi, "amend-slug-boundary");
	await h.commands.work.handler("original", h.ctx());
	const markdown = "ADR dogfood: approve/reject path.\n\n## Result\n\nKeep punctuation: / and \"quotes\".";
	await h.commands.amend.handler(markdown, h.ctx());
	const call = h.executions.find((entry) => entry.command === "brfx" && entry.args[1] === "amend");
	assert.equal(call.args[3], "adr-dogfood-approve-reject-path");
	assert.equal(h.seedContents.at(-1), "## Result\n\nKeep punctuation: / and \"quotes\".\n");
});

test("completed implementation remains the implicit /amend target without creating another Work Item", async () => {
	const h = makePi({ workItemId: "WRK-COMPLETED" }); await loadExtension(h.pi, "amend-completed");
	await h.commands.implement.handler("completed task", h.ctx());
	await h.handlers.agent_settled({}, h.ctx());
	const brfxCount = h.executions.filter((x) => x.command === "brfx").length;
	const completedState = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data;
	assert.equal(completedState.activeWorkflow, undefined);
	assert.equal(completedState.lastCompletedWorkItem.workItemId, "WRK-COMPLETED");
	await h.commands.amend.handler("record the completed task", h.ctx());
	assert.equal(h.executions.filter((x) => x.command === "brfx" && x.args[1] === "new").length, 1);
	assert.equal(h.executions.filter((x) => x.command === "brfx").length, brfxCount + 2);
	assert.match(h.notices.at(-1), /Amendment recorded/);
	assert.equal(h.entries.findLast((entry) => entry.data?.resolution === "completed-workflow")?.data.resolution, "completed-workflow");
	assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
});

test("completed Work Item association survives restoration and the latest completion wins", async () => {
	const first = makePi({ workItemId: "WRK-FIRST" }); await loadExtension(first.pi, "amend-restore-first");
	await first.commands.implement.handler("first task", first.ctx());
	await first.handlers.agent_settled({}, first.ctx());
	const second = makePi({ workItemId: "WRK-SECOND" }); await loadExtension(second.pi, "amend-restore-second");
	await second.handlers.session_start({}, { sessionManager: { getEntries: () => first.entries } });
	await second.commands.implement.handler("second task", second.ctx());
	await second.handlers.agent_settled({}, second.ctx());
	const third = makePi(); await loadExtension(third.pi, "amend-restore-third");
	await third.handlers.session_start({}, { sessionManager: { getEntries: () => second.entries } });
	await third.commands.amend.handler("amend latest", third.ctx());
	assert.equal(third.executions.filter((x) => x.command === "brfx" && x.args[1] === "amend").length, 1);
	assert.equal(third.executions.filter((x) => x.command === "brfx" && x.args[1] === "new").length, 0);
	assert.equal(third.entries.findLast((entry) => entry.data?.resolution === "completed-workflow")?.data.workItemId, "WRK-SECOND");
	assert.equal(third.entries.findLast((entry) => entry.data?.resolution === "completed-workflow")?.data.resolution, "completed-workflow");
});

test("control-plane restoration does not reuse Work Item state from another repository", () => {
	const entries = [
		{ type: "custom", customType: "brfx-sextant-control-plane-state", data: { repositoryRoot: "/repo-a", status: "unresolved", workflowKind: "adr", workItemId: "WRK-A", seedPath: "/repo-a/seed.md" } },
		{ type: "custom", customType: "brfx-sextant-control-plane-state", data: { repositoryRoot: "/repo-b", status: "unresolved", workflowKind: "implement", workItemId: "WRK-B", seedPath: "/repo-b/seed.md" } },
	];
	const restored = restoreControlPlaneState(entries, "/repo-a");
	assert.equal(restored.activeWorkflow.workItemId, "WRK-A");
	assert.equal(restored.activeWorkflow.workflowKind, "adr");
});

test("amend resolution prefers a valid unresolved active workflow", async () => {
	const active = { status: "unresolved", workItemId: "WRK-ACTIVE", seedPath: "/repo/docs/work/WRK-ACTIVE/seed.md" };
	const completed = { status: "completed", workItemId: "WRK-COMPLETED", seedPath: "/repo/docs/work/WRK-COMPLETED/seed.md" };
	assert.equal(resolveAmendWorkItem(active, completed).source, "active-workflow");
	assert.equal(resolveAmendWorkItem(active, completed).workItem.workItemId, "WRK-ACTIVE");
});

test("restoration migrates legacy completed state and selects the greatest Work Item ULID", async () => {
	const restored = restoreControlPlaneState([
		{ type: "custom", customType: "brfx-sextant-control-plane-state", data: { status: "completed", workItemId: "WRK-01M00000000000000000000000", seedPath: "/repo/older/seed.md" } },
		{ type: "custom", customType: "brfx-sextant-control-plane-state", data: { status: "completed", workItemId: "WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ", seedPath: "/repo/newer/seed.md" } },
	]);
	assert.equal(restored.activeWorkflow, undefined);
	assert.equal(restored.lastCompletedWorkItem.workItemId, "WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ");
});

test("repository fallback resolves the greatest canonical Work Item ULID", async () => {
	const latest = await discoverLatestWorkItem("/home/x24/projects/tiger_radio");
	assert.equal(latest.source, "repository-latest-work-item");
	assert.match(latest.workItem.workItemId, /^WRK-[A-Za-z0-9]+$/);
});

test("BRFX inventory is the primary Work Item discovery and inspection authority", async () => {
	const calls = [];
	const runner = { run: async (_command, args) => {
		calls.push(args);
		if (args[1] === "list") return result("@[{\"id\":\"WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ\",\"slug\":\"newest\",\"path\":\"docs/work/WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ--not-the-id\"}]");
		if (args[1] === "inspect") return result("{\"id\":\"WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ\",\"path\":\"docs/work/WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ--not-the-id\",\"status\":\"active\"}");
		return result("{}");
	} };
	const latest = await discoverLatestWorkItem("/repo", runner);
	assert.equal(latest.workItem.workItemId, "WRK-01M0ZZZZZZZZZZZZZZZZZZZZZZ");
	assert.match(latest.workItem.workItemDir, /--not-the-id$/);
	assert.deepEqual(calls[0].slice(0, 2), ["work", "list"]);
	const context = createBrfxWorkContext(runner);
	const inspected = await context.inspectWorkItem({ workItemId: latest.workItem.workItemId, repositoryRoot: "/repo" });
	assert.equal(inspected.workItemId, latest.workItem.workItemId);
	assert.equal(calls.at(-1)[1], "inspect");
});

test("/amend uses repository fallback without creating a Work Item", async () => {
	const h = makePi(); await loadExtension(h.pi, "amend-repository-fallback");
	await h.commands.amend.handler("record the amendment", h.ctx("/home/x24/projects/tiger_radio"));
	const latest = await discoverLatestWorkItem("/home/x24/projects/tiger_radio");
	assert.equal(h.executions.filter((x) => x.command === "brfx" && x.args[1] === "new").length, 0);
	assert.equal(h.executions.filter((x) => x.command === "brfx" && x.args[1] === "amend").length, 1);
	assert.match(h.notices.at(-1), /Amendment recorded/);
	assert.equal(h.entries.findLast((entry) => entry.data?.commandKind === "amend")?.data.workItemId, latest.workItem.workItemId);
});

test("BRFX project repositories are detected and validated before Work Item flow", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-brfx-project-"));
	try {
		await writeFile(join(root, "project.yml"), "version: 1\napplications:\n  api:\n    type: phoenix\n", "utf8");
		const h = makePi({ exec: (command, args) => {
			if (command === "brfx" && args[0] === "validate") return result(JSON.stringify({ final_status: "success", applied_changes: [] }));
			if (command === "brfx" && args[1] === "new") return result(brfxOutput());
			return args[0] === "explain" ? result("{}") : result("assembled");
		} });
		await loadExtension(h.pi, "brfx-project-detected"); await h.commands.work.handler("project work", h.ctx(root));
		assert.equal(h.executions.some((call) => call.command === "brfx" && call.args[0] === "validate"), true);
		assert.equal(h.entries.find((entry) => entry.customType === "brfx-sextant-control-plane-state").data.brfxProject.detected, true);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("BRFX amendment failure fails closed without creating a Work Item", async () => {
	const h = makePi({ exec: (command, args) => {
		if (command === "brfx" && args[1] === "new") return result(brfxOutput());
		if (command === "brfx" && args[1] === "amend") return result("failed", 2, "amend unavailable");
		return args[0] === "explain" ? result("{}") : result("assembled");
	} });
	await loadExtension(h.pi, "amend-failure"); await h.commands.work.handler("original", h.ctx()); await h.commands.amend.handler("change", h.ctx());
	assert.match(h.notices.at(-1), /amend failed/); assert.equal(h.executions.filter((x) => x.args[1] === "new").length, 1); assert.equal(h.executions.filter((x) => x.args[1] === "amend").length, 1);
});

test("restored state distinguishes workflows and completed implement does not leak audit mutation", async () => {
	const h = makePi(); await loadExtension(h.pi, "policy-leak"); await h.commands.implement.handler("first", h.ctx());
	await h.commands.audit.handler("second", h.ctx());
	assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
});

test("BRFX, Sextant, and transition failures remain fail-closed", async () => {
	for (const failure of ["brfx", "orientation", "assembly", "transition"]) {
		const h = makePi({ exec: async (command, args) => {
			if (failure === "brfx" && command === "brfx") return result("", 2, "brfx failed");
			if (failure === "orientation" && args[0] === "explain") return result("", 2, "orientation failed");
			if (failure === "assembly" && args[0] === "prompt") return result("", 2, "assembly failed");
			return command === "brfx" ? result(brfxOutput()) : args[0] === "explain" ? result("{}") : result("assembled");
		} });
		if (failure === "transition") h.pi.sendUserMessage = async () => { throw new Error("transition failed"); };
		await loadExtension(h.pi, `failure-${failure}`); await h.commands.implement.handler("task", h.ctx());
		assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
	}
});

test("Sextant config discovery and shell policy remain project-neutral", async () => {
	assert.equal(await discoverSextantConfig("/home/x24/projects/tiger_radio"), "/home/x24/projects/tiger_radio/config/architecture.yml");
	assert.equal(isMutatingBash("git status --short"), false); assert.equal(isMutatingBash("echo x > file"), true);
});

test("Concept selection is conservative, normalized, capped, and records field reasons", () => {
	const inventory = { concepts: [
		{ id: "zeta", title: "Zeta" },
		{ id: "release", title: "Release" },
		{ id: "editor_intent", title: "Editor intent" },
		{ id: "pre_release", title: "Not a match" },
		{ id: "workspace", title: "Workspace" },
	] };
	assert.deepEqual(selectDirectConcepts("RELEASE, editor-intent; workspace", inventory), [
		{ id: "editor_intent", title: "Editor intent", score: 0, match: { sourceField: "id", reason: "whole-token Concept ID match: editor_intent" } },
		{ id: "release", title: "Release", score: 0, match: { sourceField: "id", reason: "whole-token Concept ID match: release" } },
		{ id: "workspace", title: "Workspace", score: 0, match: { sourceField: "id", reason: "whole-token Concept ID match: workspace" } },
	]);
	assert.equal(selectDirectConcepts("prelease", inventory).some((match) => match.id === "release"), false);
	assert.equal(selectDirectConcepts("ZETA", inventory)[0].match.sourceField, "id");
	assert.equal(selectDirectConcepts("nothing semantic", inventory).length, 0);
	assert.equal(selectDirectConcepts("release workspace editor intent zeta", inventory, 2).length, 2);
});

test("governed transition carries assembled Sextant prompt plus harness orientation", async () => {
	const messages = [];
	const assembled = "assembled prompt";
	await transitionToGovernedTurn(assembled, { workflowKind: "audit", promptId: "audit", orientationProjection: "# Wayfinder architectural orientation\n- release", mutationPolicy: "audit-read-only" }, { sendUserMessage: async (prompt) => messages.push(prompt) }, () => {}, () => {});
	assert.match(messages[0], /^# Wayfinder architectural orientation/);
	assert.match(messages[0], /# Governing repository prompt/);
	assert.equal(messages[0].endsWith(assembled), true);
	assert.equal(composeGovernedPrompt("orientation", assembled).endsWith(assembled), true);
});

test("/implement and /audit both front-load the visible Wayfinder orientation", async () => {
	for (const kind of ["implement", "audit"]) {
		const h = makePi(); await loadExtension(h.pi, `front-load-${kind}`);
		await h.commands[kind].handler("inspect the repository", h.ctx());
		assert.match(h.messages[0], /^# Wayfinder architectural orientation/);
		assert.ok(h.messages[0].indexOf("# Governing repository prompt") > 0);
		assert.ok(h.messages[0].endsWith(`assembled ${kind}`));
	}
});

test("targeted orientation only explains direct matches and projects bounded evidence", async () => {
	const calls = [];
	const runner = { run: async (_command, args) => {
		calls.push(args);
		if (args[0] === "explain" && args[1] === "concept") return result(JSON.stringify({ target: { kind: "concept", id: args[2] }, identity: { title: "Release" }, summary: { text: "Immutable artifact" }, realization: { mappings: [{ kind: "path", value: "src/release/**" }], files: [{ path: "src/release/index.ts" }] }, relationships: { outgoing: [], incoming: [] }, architectures: [{ id: "publishing" }] }));
		return result(JSON.stringify({ concepts: [{ id: "release", title: "Release", summary: "Immutable artifact" }, { id: "unmatched", title: "Other" }], architectures: [{ id: "publishing", direct_concepts: ["release"], transitive_concepts: [] }] }));
	}};
	const states = [], evidence = [];
	const state = await orientWithSextant("/repo", runner, { workflowKind: "implement", intent: "please inspect release", intentFingerprint: "fp", workItemId: "WRK-1", mutationPolicy: "work-closed" }, (next) => states.push(next), (entry) => evidence.push(entry));
	assert.equal(calls.filter((args) => args[1] === "concept").length, 1);
	assert.deepEqual(state.directConceptIds, ["release"]);
	assert.deepEqual(state.containingArchitectureIds, ["publishing"]);
	assert.match(state.orientationProjection, /src\/release/);
	assert.equal(evidence[0].orientation.targetedConcepts.length, 1);
	assert.equal(state.orientationTruncated, false);
});

test("matched realization paths are front-loaded and exact intent drives selection", async () => {
	const h = makePi({ exec: async (command, args) => {
		if (command === "brfx") return result(brfxOutput());
		if (args[0] === "explain" && args[1] === "concept") return result(JSON.stringify({ target: { id: "release" }, identity: { title: "Release" }, summary: { text: "Immutable artifact" }, realization: { mappings: [{ value: "src/release/**" }], files: [{ path: "src/release/index.ts" }] }, relationships: { outgoing: [], incoming: [] }, architectures: [] }));
		if (args[0] === "explain") return result(JSON.stringify({ concepts: [{ id: "release", title: "Release", summary: "Immutable artifact" }], architectures: [] }));
		return result("assembled implement");
	} });
	await loadExtension(h.pi, "front-load-realization");
	await h.commands.implement.handler("please inspect release", h.ctx());
	assert.match(h.messages[0], /- release \(Release\)/);
	assert.match(h.messages[0], /src\/release\/\*\*/);
	assert.ok(h.messages[0].indexOf("src/release") < h.messages[0].indexOf("# Governing repository prompt"));
});

test("zero-match orientation is explicit and missing orientation cannot transition", async () => {
	const h = makePi(); await loadExtension(h.pi, "front-load-zero");
	await h.commands.audit.handler("unrelated wording", h.ctx());
	assert.match(h.messages[0], /no direct repository-declared Concepts matched deterministically/);
	assert.match(h.messages[0], /Do not invent Concept or architecture IDs/);
	await assert.rejects(() => transitionToGovernedTurn("assembled", { workflowKind: "audit" }, { sendUserMessage: async () => { throw new Error("should not send"); } }, () => {}, () => {}), /without harness-owned architectural orientation/);
});

test("targeted Concept failure and assembly failure stop governed transition", async () => {
	const conceptFailure = makePi({ exec: async (command, args) => {
		if (command === "brfx") return result(brfxOutput());
		if (args[0] === "explain" && args[1] === "concept") return result("", 2, "concept failed");
		return result(JSON.stringify({ concepts: [{ id: "release", title: "Release" }], architectures: [] }));
	} });
	await loadExtension(conceptFailure.pi, "front-load-concept-failure"); await conceptFailure.commands.implement.handler("inspect release", conceptFailure.ctx());
	assert.equal(conceptFailure.messages.length, 0);

	const assemblyFailure = makePi({ exec: async (command, args) => {
		if (command === "brfx") return result(brfxOutput());
		if (args[0] === "prompt") return result("", 2, "assembly failed");
		return result(JSON.stringify({ concepts: [], architectures: [] }));
	} });
	await loadExtension(assemblyFailure.pi, "front-load-assembly-failure"); await assemblyFailure.commands.audit.handler("inspect", assemblyFailure.ctx());
	assert.equal(assemblyFailure.messages.length, 0);
});

test("successful orientation is reused on compatible restored retry and not reused for new intent", async () => {
	const first = makePi({ exec: async (command, args) => {
		if (command === "brfx") return result(brfxOutput());
		if (args[0] === "prompt") return result("", 2, "assembly failed");
		return result(JSON.stringify({ concepts: [], architectures: [] }));
	} });
	await loadExtension(first.pi, "front-load-restore-first"); await first.commands.implement.handler("same intent", first.ctx());
	const second = makePi(); await loadExtension(second.pi, "front-load-restore-second"); await second.handlers.session_start({}, { sessionManager: { getEntries: () => first.entries } });
	await second.commands.implement.handler("new intent", second.ctx());
	assert.match(second.notices.at(-1), /unresolved workflow already exists/);
	await second.commands.implement.handler("same intent", second.ctx());
	assert.equal(second.executions.filter((entry) => entry.command === "sextant" && entry.args[0] === "explain").length, 0);
});

test("orientation projection has a deterministic byte bound and records truncation", () => {
	const concept = { id: "release", title: "Release", match: { reason: "test" }, responsibility: "x".repeat(200), architectures: [], realization: ["src/".repeat(100)], relationships: [], documents: [] };
	const first = buildOrientationProjection("exact intent", [concept], [], 256);
	const second = buildOrientationProjection("exact intent", [concept], [], 256);
	assert.equal(first.truncated, true);
	assert.equal(first.text, second.text);
	assert.ok(Buffer.byteLength(first.text) <= 256);
	assert.match(first.text, /truncated deterministically/);
});

test("workflow timing has deterministic start, phase, completion, failure, and formatting behavior", () => {
	let timing = createWorkflowTiming("implement", 1_000);
	assert.equal(timing.started_at, "1970-01-01T00:00:01.000Z");
	timing = updateWorkflowPhase(timing, "work", "start", 1_100);
	timing = updateWorkflowPhase(timing, "work", "end", 2_600);
	assert.equal(timing.phases.work.elapsed_ms, 1_500);
	assert.equal(elapsedForTiming(timing, 4_000), 3_000);
	const completed = finishWorkflowTiming(timing, "completed", 5_000);
	assert.equal(completed.elapsed_ms, 4_000);
	assert.equal(completed.completed_at, "1970-01-01T00:00:05.000Z");
	const failed = finishWorkflowTiming(createWorkflowTiming("audit", 10_000), "failed", 12_000);
	assert.equal(failed.elapsed_ms, 2_000);
	assert.equal(failed.failed_at, "1970-01-01T00:00:12.000Z");
	assert.equal(formatElapsed(73_000), "1m 13s");
});

test("restored active timing continues from its original start and completed timing remains queryable", () => {
	const active = { status: "unresolved", workflowKind: "implement", intent: "same", intentFingerprint: "fp", workItemId: "WRK-ACTIVE", seedPath: "/repo/seed.md", timing: createWorkflowTiming("implement", 1_000) };
	const completed = { status: "completed", workflowKind: "audit", workItemId: "WRK-COMPLETE", seedPath: "/repo/audit.md", timing: finishWorkflowTiming(createWorkflowTiming("audit", 2_000), "completed", 4_000) };
	const restored = restoreControlPlaneState([
		{ type: "custom", customType: "brfx-sextant-control-plane-state", data: { activeWorkflow: active, lastCompletedWorkItem: completed } },
	]);
	assert.equal(restored.activeWorkflow.timing.started_at, active.timing.started_at);
	assert.equal(restored.lastCompletedWorkItem.timing.elapsed_ms, 2_000);
});

test("governed timing status stops after agent_settled and sequential workflows are independent", async () => {
	const h = makePi({ status: true }); await loadExtension(h.pi, "timing-live");
	await h.commands.implement.handler("first", h.ctx());
	assert.match(h.statuses.at(-1), /Wayfinder · implement · 0s/);
	await h.handlers.agent_settled({}, h.ctx());
	assert.equal(h.statuses.at(-1), undefined);
	assert.match(h.notices.at(-1), /Wayfinder · implement ·/);
	const firstTiming = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.timing;
	await h.commands.implement.handler("second", h.ctx());
	const secondTiming = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.timing;
	assert.notEqual(secondTiming.started_at, firstTiming.started_at);
	await h.handlers.agent_settled({}, h.ctx());
});

test("repository architectural inventory validates structured collections and matches architectures, rules, and families", () => {
	assert.deepEqual(parseOrientationInventory({}).concepts, []);
	assert.throws(() => parseOrientationInventory({ rule_details: {} }), /rule_details is not an array/);
	const inventory = {
		concepts: [{ id: "selection", title: "Selection" }],
		architectures: [{ id: "editor_architecture", title: "Editor architecture" }],
		rule_details: [
			{ id: "ABC001", title: "Selection boundary" },
			{ id: "ABC002", title: "Projection boundary" },
			{ id: "NOISE", title: "Unrelated rule" },
		],
	};
	assert.equal(selectDirectConcepts("SELECTION", inventory)[0].id, "selection");
	assert.equal(selectDirectArchitectures("editor architecture", inventory)[0].id, "editor_architecture");
	assert.equal(selectDirectRules("ABC001", inventory)[0].id, "ABC001");
	assert.deepEqual(deriveRuleFamilyCandidates(inventory.rule_details).map((family) => family.id), ["ABC"]);
	assert.equal(selectRuleFamilies("ABC", inventory.rule_details)[0].id, "ABC");
	assert.deepEqual(selectRuleFamilies("NOI", inventory.rule_details), []);
});

test("rule-family derivation is generic, conservative, and bounded", () => {
	const rules = Array.from({ length: 9 }, (_, index) => ({ id: `XYZ${String(index + 1).padStart(3, "0")}`, title: `Rule ${index + 1}` }));
	const family = selectRuleFamilies("xyz", rules)[0];
	assert.ok(family);
	assert.equal(family.id, "XYZ");
	const projection = buildArchitecturalOrientationProjection("xyz", { ruleFamilies: [{ ...family, relevantRules: rules.slice(0, 6), truncated: true }] }, 5000);
	assert.match(projection.text, /XYZ/);
	assert.match(projection.text, /family rules bounded deterministically/);
	assert.equal(deriveRuleFamilyCandidates([{ id: "A1", title: "one" }, { id: "B2", title: "two" }]).length, 0);
});

test("architecture and rule orientation is front-loaded with byte-preserved assembled prompt", async () => {
	const state = { workflowKind: "audit", status: "unresolved", intent: "Audit selection editor architecture ABC001 ABC", intentFingerprint: "x", orientationState: "pending", assemblyState: "pending", transitionState: "pending", mutationPolicy: "audit-read-only" };
	const calls = [];
	const runner = { run: async (_command, args) => {
		calls.push(args);
		if (args[0] === "explain" && args[1] === "--root") return result(JSON.stringify({ concepts: [{ id: "selection", title: "Selection" }], architectures: [{ id: "editor_architecture", title: "Editor architecture" }], rule_details: [{ id: "ABC001", title: "Selection boundary" }, { id: "ABC002", title: "Projection boundary" }] }));
		if (args[1] === "architecture") return result(JSON.stringify({ target: { kind: "architecture", id: "editor_architecture" }, identity: { title: "Editor architecture" }, summary: { text: "Owns editor boundaries." }, composition: { direct_concepts: [{ id: "selection" }], transitive_concepts: [] }, relationships: [], realization: [], documents: [] }));
		if (args[1] === "concept") return result(JSON.stringify({ target: { kind: "concept", id: "selection" }, identity: { title: "Selection" }, summary: { text: "Owns selection." }, architectures: [{ id: "editor_architecture" }], realization: { mappings: [{ value: "src/selection.ts" }], files: [] }, relationships: { outgoing: [], incoming: [] }, documents: [] }));
		throw new Error(`unexpected command ${args.join(" ")}`);
	} };
	let oriented;
	oriented = await orientWithSextant("/repo", runner, state, (next) => { oriented = next; }, () => {});
	assert.deepEqual(oriented.directConceptIds, ["selection"]);
	assert.deepEqual(oriented.directArchitectureIds, ["editor_architecture"]);
	assert.deepEqual(oriented.directRuleIds, ["ABC001"]);
	assert.deepEqual(oriented.matchedRuleFamilies.map((family) => family.id), ["ABC"]);
	assert.ok(oriented.orientationProjection.indexOf("Directly matched Concepts:") < oriented.orientationProjection.indexOf("Directly matched architectures:"));
	const assembled = "# exact Sextant output\n\nABC";
	const governed = composeGovernedPrompt(oriented.orientationProjection, assembled);
	assert.equal(governed.slice(governed.indexOf("# Governing repository prompt") + "# Governing repository prompt\n\n".length), assembled);
	assert.equal(calls.filter((args) => args[1] === "architecture").length, 1);
});

test("zero architectural vocabulary matches explicitly without failing orientation", () => {
	const projection = buildArchitecturalOrientationProjection("nothing", { directConcepts: [], relatedConcepts: [], directArchitectures: [], directRules: [], ruleFamilies: [], structuralContext: [] });
	assert.match(projection.text, /No repository-declared architectural vocabulary matched deterministically/);
});

test("rule title matching rejects generic single-token noise while preserving IDs and strong overlap evidence", () => {
	const inventory = { rule_details: [
		{ id: "MUT001", title: "Mutation tests preserve behavior" },
		{ id: "MUT002", title: "Mutation tests preserve canonical behavior" },
		{ id: "SAP001", title: "Transports may not import projections" },
		{ id: "XYZ001", title: "Selection canonical boundary" },
		{ id: "XYZ002", title: "Selection ownership invariant" },
	] };
	assert.deepEqual(selectDirectRules("tests", inventory), []);
	assert.deepEqual(selectDirectRules("behavior", inventory), []);
	assert.deepEqual(selectDirectRules("MUT001", inventory).map((rule) => rule.id), ["MUT001"]);
	assert.deepEqual(selectDirectRules("selection canonical boundary ownership invariant", inventory).map((rule) => rule.id), ["XYZ001", "XYZ002"]);
	const analysis = analyzeDirectRules("behavior", inventory);
	assert.ok(analysis.rejected.every((rule) => rule.match.reason.startsWith("rejected:")));
	assert.ok(Object.hasOwn(analysis.frequencies, "behavior"));
});

test("verification configuration runs exact phases, persists statuses, and grounds the report", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-verification-"));
	try {
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [
			{ id: "analyzer_compiler", command: "npm", args: ["run", "check"], required: true },
			{ id: "architecture_audit", command: "sextant", args: ["audit"], required: true },
			{ id: "focused_tests", required: false },
		] } }), "utf8");
		const config = await discoverVerificationConfig(root);
		assert.equal(config.phases.length, 3);
		const calls = [];
		let clock = 1000;
		const state = { workflowKind: "audit", workItemId: "WRK-VERIFY" };
		let next;
		next = await runVerification(root, { run: async (command, args, cwd) => { calls.push({ command, args, cwd }); clock += 25; return { code: command === "npm" ? 0 : 2, stdout: "out", stderr: command === "npm" ? "" : "bad" }; } }, state, (value) => { next = value; }, () => {}, () => clock++);
		assert.deepEqual(calls.map((call) => call.command), ["npm", "sextant"]);
		assert.equal(next.verification.phases[0].status, "passed");
		assert.equal(next.verification.phases[1].status, "failed");
		assert.equal(next.verification.phases[2].status, "not_run");
		assert.equal(next.verification.overall_result, "FAIL");
		assert.ok(next.verification.phases[0].elapsed_ms >= 0);
		const report = formatVerificationResults(next.verification);
		assert.match(report, /analyzer_compiler: PASS/);
		assert.match(report, /architecture_audit: FAIL/);
		assert.match(report, /focused_tests: NOT_RUN/);
		assert.match(report, /Do not upgrade NOT_RUN to PASS/);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("verification preserves NOT_RUN without configuration and blocks mutating shell commands", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-verification-empty-"));
	try {
		const state = { workflowKind: "audit", workItemId: "WRK-NO-CONFIG" };
		const next = await runVerification(root, { run: async () => { throw new Error("must not run"); } }, state, () => {}, () => {});
		assert.equal(next.verification.overall_result, "NOT_RUN");
		assert.equal(next.verification.status, "not_configured");
		assert.equal(isMutatingBash("touch should-not-run"), true);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("verification contracts validate workflow scope, cwd, fingerprint, and optional semantics", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-contract-"));
	try {
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ version: 1, verification: { phases: [
			{ id: "audit_check", workflows: ["audit"], command: "check", args: [], required: true, cwd: "subdir" },
			{ id: "implement_tests", workflows: ["implement"], command: "test", args: [], required: true },
			{ id: "optional", workflows: ["audit"], command: "advisory", args: [], required: false },
		] } }), "utf8");
		const config = await discoverVerificationConfig(root);
		assert.equal(config.phases[0].resolvedCwd, join(root, "subdir"));
		assert.equal(typeof config.fingerprint, "string"); assert.equal(config.source, "wayfinder.json");
		let clock = 0; const calls = [];
		const audit = await runVerification(root, { run: async (command, args, cwd) => { calls.push({ command, args, cwd }); clock += 5; return { code: command === "advisory" ? 3 : 0, stdout: "out", stderr: "warn" }; } }, { workflowKind: "audit" }, () => {}, () => {}, () => ++clock);
		assert.deepEqual(calls.map((call) => call.command), ["check", "advisory"]); assert.equal(audit.verification.status, "completed");
		assert.equal(audit.verification.contract.fingerprint, config.fingerprint); assert.equal(audit.verification.phases[1].optional, true);
		const implement = await runVerification(root, { run: async () => ({ code: 0, stdout: "", stderr: "" }) }, { workflowKind: "implement" }, () => {}, () => {});
		assert.equal(implement.verification.phases.length, 1);
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [{ id: "escape", cwd: "..", command: "check" }] } }), "utf8");
		await assert.rejects(() => discoverVerificationConfig(root), /escapes/);
		assert.equal(isUnsafeVerificationCommand("git", ["commit"]), true);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("required not-run and no applicable verification remain unverified", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-contract-unverified-"));
	try {
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [{ id: "missing", workflows: ["audit"], required: true }] } }), "utf8");
		const next = await runVerification(root, { run: async () => { throw new Error("must not run"); } }, { workflowKind: "audit" }, () => {}, () => {});
		assert.equal(next.verification.status, "unverified");
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [{ id: "implement_only", workflows: ["implement"], command: "check" }] } }), "utf8");
		const none = await runVerification(root, { run: async () => { throw new Error("must not run"); } }, { workflowKind: "audit" }, () => {}, () => {});
		assert.equal(none.verification.status, "unverified"); assert.equal(none.verification.overall_result, "NOT_RUN");
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("governed verification runs after the model turn, grounds the follow-up, and preserves audit read-only policy", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-extension-verification-"));
	try {
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [{ id: "check", command: "verify", args: [], required: true }] } }), "utf8");
		const h = makePi({ exec: async (command, args) => {
			if (command === "brfx") return result(brfxOutput("WRK-VERIFY-AUDIT"));
			if (args[0] === "explain") return result("{}");
			if (args[0] === "prompt") return result("assembled audit");
			if (command === "verify") return result("verified output");
			return result("ok");
		} });
		await loadExtension(h.pi, "audit-verification");
		await h.commands.audit.handler("inspect", h.ctx(root));
		assert.equal(h.messages.length, 1);
		await h.handlers.agent_end({ messages: [{ role: "assistant", content: "DURABLE_FINDINGS_JSON\n[]" }] });
		await h.handlers.agent_settled({}, h.ctx(root));
		assert.equal(h.messages.length, 1);
		assert.equal((await h.handlers.tool_call({ toolName: "write", input: {} })).block, true);
		await h.handlers.agent_settled({}, h.ctx(root));
		const state = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data;
		assert.equal(state.activeWorkflow, undefined);
		assert.equal(state.lastCompletedWorkItem.verification.status, "completed");
		assert.ok(state.lastCompletedWorkItem.timing.phases.verification.elapsed_ms >= 0);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("provider-neutral core prepares and executes a governed task without Pi, BRFX, or Sextant", async () => {
	const evidence = [];
	const calls = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-CORE", seedPath: "/repo/seed.md" }) },
		architectureContext: {
			orient: async () => ({ projection: "orientation" }),
			assemble: async () => ({ prompt: "unaltered assembled prompt" }),
		},
		agentExecution: {
			capabilities: () => ({ resume: true }),
			start: async (task) => { calls.push(task); return { status: "completed", adapter: "fake" }; },
		},
		verification: { run: async ({ task, execution }) => ({ status: "completed", task, execution }) },
		evidence: { record: (entry) => evidence.push(entry) },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "implement", repositoryRoot: "/repo", intent: "exact task", mutationPolicy: "implement-open-after-transition", verificationPolicy: { required: true } });
	assert.equal(task.intent, "exact task");
	assert.equal(task.governingPrompt, "unaltered assembled prompt");
	assert.equal(task.workItem.workItemId, "WRK-CORE");
	assert.equal(task.workContext.workItemId, "WRK-CORE");
	assert.equal(task.repositoryContext.root, "/repo");
	assert.equal(Object.hasOwn(task, "pi"), false);
	const execution = await core.execute(task);
	assert.equal(execution.adapter, "fake");
	assert.equal(calls[0].governingPrompt, "unaltered assembled prompt");
	assert.equal((await core.verify(task, execution)).status, "completed");
	assert.equal(evidence[0].type, "governed-task-prepared");
});

test("reference composition root exposes BRFX, Sextant, and Pi adapters without expanding the agent contract", () => {
	const stack = createWayfinderReferenceStack({ runner: { run: async () => result("{}") }, pi: { sendUserMessage: async () => {} } });
	assert.equal(stack.workContext.name, "brfx");
	assert.equal(stack.architectureContext.name, "sextant");
	assert.equal(stack.agentExecution.name, "pi");
	assert.equal(stack.agentExecution.capabilities().resume, true);
	assert.equal(typeof stack.core.prepareGovernedTask, "function");
	assert.equal(typeof stack.finding.execute, "function");
	assert.equal(typeof stack.adr.complete, "function");
});

test("ADR proposal parsing is bounded, provider-neutral, and retains relationship metadata", () => {
	const proposal = parseAdrProposal(`report\n${ADR_PROPOSAL_MARKER}\n${JSON.stringify(adrProposal("EXISTING_ADR_GOVERNS", {
		existing_authority: ["ADR-0001 governs the control-plane boundary"], evidence: ["src/composition-root.js"],
}))}`);
	assert.ok(ADR_PROPOSAL_STATUSES.includes(proposal.classification));
	assert.equal(proposal.classification, "EXISTING_ADR_GOVERNS");
	assert.deepEqual(proposal.supersedes, []);
	assert.equal(proposalFingerprint(proposal).length, 24);
	const normalized = normalizeAdrProposal({ ...adrProposal("NEW_ADR_WARRANTED"), id: "ADR-9999", date: "2099-01-01", project: "tiger-radio", status: "accepted" });
	assert.equal(Object.hasOwn(normalized, "id"), false); assert.equal(Object.hasOwn(normalized, "date"), false); assert.equal(Object.hasOwn(normalized, "project"), false); assert.equal(normalized.classification, "NEW_ADR_WARRANTED");
	assert.throws(() => normalizeAdrProposal({ type: "EXISTING_ADR_GOVERNS", reasoning: "Existing authority applies." }), /missing required field "classification"/);
	assert.throws(() => normalizeAdrProposal({ classification: "MAKE_AN_ADR_I_GUESS", reasoning: "Guessing." }), /unsupported classification/);
	assert.throws(() => normalizeAdrProposal({ classification: "NEW_ADR_WARRANTED" }), /missing required field "reasoning"/);
	assert.throws(() => normalizeAdrProposal({ classification: "NO_ADR_WARRANTED", reasoning: "Concern noted." }), /requires title and decision_summary/);
	for (const [field, value] of [["existing_authority", "ADR-0003"], ["alternatives", "Do nothing"], ["evidence", "src/example.ts"], ["retains", null]]) {
		assert.throws(() => normalizeAdrProposal({ ...adrProposal("EXISTING_ADR_GOVERNS"), [field]: value }), new RegExp(`field \\\"${field}\\\" must be an array`));
	}
	const faithful = normalizeAdrProposal({ ...adrProposal("EXISTING_ADR_GOVERNS"), existing_authority: ["ADR-0003"], alternatives: ["Keep the current boundary"], open_questions: ["Which surface owns restoration?"] });
	assert.match(formatAdrProposal(faithful), /ADR-0003/);
	assert.match(formatAdrProposal(faithful), /Keep the current boundary/);
	assert.match(formatAdrProposal(faithful), /Which surface owns restoration/);
});

test("ADR extraction accepts one raw or fenced terminal object and fails closed on ambiguity", async () => {
	const terminalResults = [
		`Based on the repository evidence.\n\n${JSON.stringify(adrProposal("EXISTING_ADR_GOVERNS", { reasoning: "ADR-0003 and ADR-0008 already govern the boundary." }))}`,
		`\`\`\`json\n${JSON.stringify(adrProposal("NO_ADR_WARRANTED", { reasoning: "The investigation found little durable distinction from existing authority." }))}\n\`\`\``,
	];
	for (const [index, assistantText] of terminalResults.entries()) {
		const h = makePi(); await loadExtension(h.pi, `adr-raw-terminal-${index}`);
		await h.commands.adr.handler("Determine whether existing authority governs this decision.", h.ctx());
		await h.handlers.agent_end({ messages: [{ role: "assistant", content: assistantText }] });
		await h.handlers.agent_settled({}, h.ctx());
		const state = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data;
		assert.equal(state.activeWorkflow.proposal.classification, index === 0 ? "EXISTING_ADR_GOVERNS" : "NO_ADR_WARRANTED");
		assert.equal(state.activeWorkflow.approvalState, "pending");
		assert.equal(h.executions.some((call) => call.command === "brfx" && call.args[0] === "adr" && call.args[1] === "new"), false);
		assert.equal(h.notices.some((notice) => /could not be formed|error/i.test(notice)), false);
	}

	const legacy = parseAdrProposal(`${ADR_PROPOSAL_MARKER}\n\n${JSON.stringify(adrProposal("EXISTING_ADR_GOVERNS"))}`);
	assert.equal(legacy.classification, "EXISTING_ADR_GOVERNS");
	assert.throws(() => parseAdrProposal('{"classification":"NO_ADR_WARRANTED","reasoning":"first"}\n{"classification":"EXISTING_ADR_GOVERNS","reasoning":"second"}'), /ambiguous/i);
	assert.throws(() => parseAdrProposal("Investigation complete.\n{malformed}"), /not valid JSON/);
});

test("ADR-worthy raw JSON still enters pending approval and fingerprints normalized semantics", async () => {
	const workflow = createAdrProposalWorkflow({ workContext: {} });
	const completed = await workflow.complete({ workItemId: "WRK-ADR" }, JSON.stringify({ ...adrProposal("NEW_ADR_WARRANTED"), id: "ADR-9999", date: "2099-01-01", project: "foreign", status: "accepted" }));
	assert.equal(Object.hasOwn(completed, "approvalEligible"), false);
	assert.equal(completed.proposal.classification, "NEW_ADR_WARRANTED");
	assert.equal(completed.proposalFingerprint, proposalFingerprint(completed.proposal));
	assert.equal(Object.hasOwn(completed.proposal, "id"), false);
});

test("Every ADR classification produces a semantic proposal and fingerprints ignore model metadata", async () => {
	const workflow = createAdrProposalWorkflow({ workContext: {} });
	for (const classification of ADR_PROPOSAL_STATUSES) {
		const proposal = normalizeAdrProposal(adrProposal(classification));
		const completed = await workflow.complete({ workItemId: "WRK-ADR" }, `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(proposal)}`);
		assert.equal(Object.hasOwn(completed, "approvalEligible"), false);
		assert.equal(completed.proposal.title, proposal.title);
	}
	const base = { ...adrProposal("NEW_ADR_WARRANTED"), id: "ADR-0009", date: "2026-06-27", project: "tiger-radio", status: "accepted" };
	assert.equal(proposalFingerprint(normalizeAdrProposal(base)), proposalFingerprint(normalizeAdrProposal({ ...base, id: "ADR-9999", date: "2099-01-01", project: "other", status: "rejected" })));
	assert.notEqual(proposalFingerprint(normalizeAdrProposal(base)), proposalFingerprint(normalizeAdrProposal({ ...base, decision_summary: "Use another boundary" })));
});

test("/adr reject discards every advisory classification without invoking BRFX ADR creation", async () => {
	for (const [index, classification] of ADR_PROPOSAL_STATUSES.entries()) {
		const h = makePi(); await loadExtension(h.pi, `adr-reject-${index}`);
		await h.commands.adr.handler("Determine the requested architectural decision.", h.ctx());
		await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(adrProposal(classification))}` }] });
		await h.handlers.agent_settled({}, h.ctx());
		assert.equal(h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.activeWorkflow.approvalState, "pending");
		await h.commands.adr.handler("reject", h.ctx());
		assert.equal(h.executions.some((call) => call.command === "brfx" && call.args[0] === "adr" && call.args[1] === "new"), false, classification);
		assert.match(h.notices.at(-1), /rejected/i);
	}
});

test("ADR workflow persists only through its injected canonical persistence capability", async () => {
	const calls = [];
	const workflow = createAdrProposalWorkflow({
		workContext: { listAdrs: async () => [{ id: "ADR-0001", title: "Existing authority" }] },
		adrPersistence: async (workItem, proposal) => { calls.push({ workItem, proposal }); return { final_status: "success" }; },
	});
	assert.deepEqual(await workflow.discover("/repo"), [{ id: "ADR-0001", title: "Existing authority" }]);
	const completed = await workflow.complete({ workItemId: "WRK-ADR" }, `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(adrProposal("NEW_ADR_WARRANTED", { title: "Canonical ADR", decision_summary: "Use one owner" }))}`);
	assert.equal(completed.proposal.classification, "NEW_ADR_WARRANTED");
	await workflow.persistApproved({ workItemId: "WRK-ADR" }, completed.proposal);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].workItem.workItemId, "WRK-ADR");
	assert.equal(calls[0].proposal.title, "Canonical ADR");
	for (const classification of ADR_PROPOSAL_STATUSES) await workflow.persistApproved({ workItemId: "WRK-ADR" }, adrProposal(classification));
	assert.equal(calls.length, ADR_PROPOSAL_STATUSES.length + 1);
});

test("BRFX ADR adapter returns and reads the canonical scaffold without choosing its number", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-adr-brfx-"));
	try {
		await mkdir(join(root, "docs", "adrs"), { recursive: true });
		const calls = [];
		const runner = { run: async (command, args, cwd) => {
			calls.push({ command, args, cwd });
			if (args[0] === "adr" && args[1] === "new") {
				await writeFile(join(root, "docs/adrs/ADR-0042 - Canonical boundary.md"), "# ADR-0042: Canonical boundary\n\nStatus\n\nContext\n\nDecision\n", "utf8");
				return result(JSON.stringify({ applied_changes: [{ path: "docs/adrs/ADR-0042 - Canonical boundary.md", operation: "create_file" }] }));
			}
			return result(JSON.stringify({ adrs: [] }));
		} };
		const context = createBrfxWorkContext(runner);
		const created = await context.recordAdr({ workItemId: "WRK-ADR", repositoryRoot: root }, { title: "Canonical boundary" });
		assert.equal(created.adrPath, "docs/adrs/ADR-0042 - Canonical boundary.md");
		assert.match(created.scaffold, /Status/);
		assert.equal(calls[0].args.slice(0, 3).join(" "), "adr new Canonical boundary");
		assert.equal(await context.readAdr({ repositoryRoot: root }, created.adrPath), created.scaffold);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("/adr stops at an explicit approval gate and exposes no mutation tools", async () => {
	const h = makePi({ exec: async (command, args) => {
		if (command === "brfx" && args[0] === "adr" && args[1] === "new") return result(JSON.stringify({ applied_changes: [{ path: "docs/adrs/ADR-0002 - shell.md", operation: "create_file" }] }));
		if (command === "brfx" && args[0] === "adr" && args[1] === "index") return result(JSON.stringify({ adrs: [{ id: "ADR-0001", title: "Existing" }] }));
		if (command === "brfx" && args[0] === "work" && args[1] === "run") return result(JSON.stringify({ applied_changes: [{ path: "docs/work/WRK-01TEST/runs/01ADR.yml", operation: "create_file" }] }));
		if (args[0] === "explain") return result("{}");
		if (args[0] === "prompt") return result("assembled adr");
		if (command === "brfx" && args[0] === "validate") return result(JSON.stringify({ final_status: "success" }));
		if (command === "brfx" && args[0] === "work" && args[1] === "validate") return result(JSON.stringify({ final_status: "success" }));
		return result(brfxOutput());
	} });
	await loadExtension(h.pi, "adr-approval-gate");
	await h.commands.adr.handler("Should the control plane have one canonical proposal boundary?", h.ctx());
	assert.deepEqual(h.activeTools, ["read", "grep", "find", "ls"]);
	assert.equal(h.executions.filter((call) => call.args[0] === "adr" && call.args[1] === "new").length, 0);
	const proposal = { classification: "NEW_ADR_WARRANTED", reasoning: "Evidence supports this proposal.", title: "Canonical proposal boundary", decision_summary: "Use one boundary", context: "Context", existing_authority: ["ADR-0001"], supersedes: [], retains: ["ADR-0001 unaffected sections"], evidence: ["src/composition-root.js"], consequences: "One owner", alternatives: [], open_questions: [] };
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify({ ...proposal, id: "ADR-0009", date: "2026-06-27", project: "tiger-radio", status: "accepted" })}` }] });
	await h.handlers.agent_settled({}, h.ctx());
	assert.equal(h.executions.filter((call) => call.args[0] === "adr" && call.args[1] === "new").length, 0);
	const pending = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.activeWorkflow;
	assert.deepEqual(pending.proposal, proposal);
	assert.equal(pending.proposalFingerprint, proposalFingerprint(proposal));
	assert.match(h.notices.at(-1), /Approve with \/adr approve/);
	await h.commands.adr.handler("approve", h.ctx());
	assert.equal(h.executions.filter((call) => call.args[0] === "adr" && call.args[1] === "new").length, 1);
});

test("ADR settlement captures the exact proposal after the command callback lifetime", async () => {
	const h = makePi(); await loadExtension(h.pi, "adr-settlement-proposal-capture");
	await h.commands.adr.handler("Should one canonical boundary govern this architecture?", h.ctx());
	const proposal = { classification: "NEW_ADR_WARRANTED", reasoning: "Evidence supports this proposal.", title: "Canonical boundary", decision_summary: "Use one boundary", context: "Context", existing_authority: [], supersedes: [], retains: [], evidence: ["src/composition-root.js"], consequences: "One owner", alternatives: [], open_questions: [] };
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(proposal)}` }] });
	await assert.doesNotReject(() => h.handlers.agent_settled({}, undefined));
	const state = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data;
	assert.deepEqual(state.activeWorkflow.proposal, { ...proposal });
	assert.equal(state.activeWorkflow.proposalFingerprint, proposalFingerprint(proposal));
});

test("ADR settlement proposal errors fail closed without dereferencing cleared runtime context", async () => {
	const h = makePi(); await loadExtension(h.pi, "adr-settlement-error-context");
	await h.commands.adr.handler("Investigate an architectural decision", h.ctx());
	await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n{malformed}` }] });
	await assert.doesNotReject(() => h.handlers.agent_settled({}, undefined));
	const state = h.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data;
	assert.equal(state.lastCompletedWorkItem, undefined);
	assert.equal(state.activeWorkflow.status, "failed");
	assert.match(state.activeWorkflow.adrProposalError, /not valid JSON/);
});

test("generated Markdown normalization removes trailing spaces and guarantees one terminal newline", () => {
	assert.equal(normalizeGeneratedMarkdown("# Title  \r\n\r\nBody\t\n\n"), "# Title\n\nBody\n");
	assert.equal(normalizeGeneratedMarkdown(""), "");
	assert.equal(ensureFinalNewline("intent"), "intent\n");
	assert.equal(ensureFinalNewline("intent\n\n"), "intent\n");
});

test("stale ADR proposal fingerprints still fail closed at approval", async () => {
	const source = makePi(); await loadExtension(source.pi, "adr-stale-source");
	await source.commands.adr.handler("Investigate an architectural decision", source.ctx());
	const proposal = { classification: "NEW_ADR_WARRANTED", reasoning: "Evidence supports this proposal.", title: "Canonical", decision_summary: "Decide", context: "Context", existing_authority: [], supersedes: [], retains: [], evidence: [], consequences: "Consequences", alternatives: [], open_questions: [] };
	await source.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(proposal)}` }] });
	await source.handlers.agent_settled({}, source.ctx());
	const pending = source.entries.filter((entry) => entry.customType === "brfx-sextant-control-plane-state").at(-1).data.activeWorkflow;
	source.entries.push({ type: "custom", customType: "brfx-sextant-control-plane-state", data: { ...pending, proposalFingerprint: "stale" } });
	const restored = makePi(); await loadExtension(restored.pi, "adr-stale-restored");
	await restored.handlers.session_start({}, { sessionManager: { getEntries: () => source.entries } });
	await restored.commands.adr.handler("approve", restored.ctx());
	assert.match(restored.notices.at(-1), /stale/i);
	assert.equal(restored.executions.some((call) => call.args[0] === "adr" && call.args[1] === "new"), false);
});

test("/adr uses Sextant orientation without prompt assembly and authorizes only the BRFX ADR file", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-adr-flow-"));
	try {
		await mkdir(join(root, "docs", "adrs"), { recursive: true });
		const canonicalPath = "docs/adrs/ADR-0002 - canonical-proposal-boundary.md";
		const h = makePi({ toolOverride: true, exec: async (command, args) => {
			if (command === "brfx" && args[0] === "work" && args[1] === "new") return result(brfxOutput("WRK-ADR-FLOW"));
			if (command === "brfx" && args[0] === "work" && args[1] === "run") return result(JSON.stringify({ applied_changes: [{ path: "docs/work/WRK-ADR-FLOW/runs/01ADR.yml", operation: "create_file" }] }));
			if (command === "brfx" && args[0] === "adr" && args[1] === "index") return result(JSON.stringify({ adrs: [] }));
			if (command === "brfx" && args[0] === "adr" && args[1] === "new") {
				await writeFile(join(root, canonicalPath), "# ADR-0002: Canonical proposal boundary\n\nStatus\n\nContext\n\nDecision\n\nConsequences\n", "utf8");
				return result(JSON.stringify({ applied_changes: [{ path: canonicalPath, operation: "create_file" }] }));
			}
			if (command === "brfx" && (args[0] === "validate" || (args[0] === "work" && args[1] === "validate"))) return result(JSON.stringify({ final_status: "success" }));
			if (command === "sextant" && (args[0] === "check" || args[0] === "audit")) return result("ok");
			if (command === "sextant" && args[0] === "explain") return result("{}");
			return result("ok");
		}, toolExecute: async (_name, _toolCallId, params) => { await writeFile(join(root, params.path), params.content, "utf8"); return { content: [{ type: "text", text: "written" }] }; } });
		await loadExtension(h.pi, "adr-brfx-flow");
		await h.commands.adr.handler("Should one canonical proposal boundary govern the architecture?", h.ctx(root));
		assert.equal(h.executions.some((call) => call.command === "sextant" && call.args[0] === "prompt"), false);
		assert.ok(h.executions.some((call) => call.command === "sextant" && call.args[0] === "explain"));
		assert.equal((await h.handlers.tool_call({ toolName: "write", input: { path: canonicalPath } })).block, true);
		const proposal = { classification: "NEW_ADR_WARRANTED", reasoning: "Evidence supports this proposal.", title: "Canonical proposal boundary", decision_summary: "Use one boundary", context: "Context", existing_authority: [], supersedes: [], retains: [], evidence: ["src/composition-root.js"], consequences: "One owner", alternatives: [], open_questions: [] };
		await h.handlers.agent_end({ messages: [{ role: "assistant", content: `${ADR_PROPOSAL_MARKER}\n${JSON.stringify(proposal)}` }] });
		await h.handlers.agent_settled({}, h.ctx(root));
		assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[0] === "adr" && call.args[1] === "new").length, 0);
		await h.commands.adr.handler("approve", h.ctx(root));
		assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[0] === "adr" && call.args[1] === "new").length, 1);
		const blocked = await h.handlers.tool_call({ toolName: "write", input: { path: "docs/adrs/ADR-0001 - existing.md" } });
		assert.equal(blocked.block, true);
		await h.toolOverrides.write.execute("write-adr", { path: canonicalPath, content: "# ADR-0002: Canonical proposal boundary  \n\nStatus\n\nAccepted\n\nContext\n\nDecision\n\nConsequences" });
		await h.handlers.agent_settled({}, h.ctx(root));
		const authored = await readFile(join(root, canonicalPath), "utf8");
		assert.match(authored, /^# ADR-0002/m);
		assert.equal(authored.endsWith("\n"), true);
		assert.equal(authored.endsWith("\n\n"), false);
		assert.equal(authored.includes("  \n"), false);
		assert.equal(h.executions.filter((call) => call.command === "brfx" && call.args[0] === "adr" && call.args[1] === "index").length, 1);
		assert.equal(h.executions.filter((call) => call.command === "sextant" && call.args[0] === "check").length, 1);
		assert.equal(h.executions.filter((call) => call.command === "sextant" && call.args[0] === "audit").length, 1);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("audit delegates durable candidates to the composed finding workflow with the audit run", async () => {
	const recorded = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-COMPOSE-FIND", seedPath: "/repo/seed.md" }) },
		finding: { execute: async (workItem, input) => { recorded.push({ workItem, input }); return { id: "F-1" }; } },
		architectureContext: { orient: async () => ({}), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed" }) },
		verification: createWayfinderVerificationPort(async () => ({ status: "completed", overall_result: "PASS", phases: [] })),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "selection projections", mutationPolicy: "audit-read-only" });
	const completion = await core.completeExecution(task, { status: "completed", structured_result: { durableFindingCandidates: [{ title: "Missing target coverage", conclusion: "Two canonical target variants lack explicit projection tests.", evidence: ["src/lib/types/selection.ts", "tests/unit/zine-editor/projections/selectionProjection.test.ts"], durable: true }] } }, { state: { auditRunId: "RUN-FIND" } });
	assert.equal(recorded.length, 1);
	assert.equal(recorded[0].workItem.workItemId, "WRK-COMPOSE-FIND");
	assert.equal(recorded[0].input.slug, "missing-target-coverage");
	assert.equal(recorded[0].input.runId, "RUN-FIND");
	assert.match(recorded[0].input.markdown, /Two canonical target variants/);
	assert.equal(completion.state.auditPersistence.finalFindingCount, 1);
});

test("repository verification discovers and executes existing Justfile checks without a Wayfinder artifact", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-convention-verification-"));
	try {
		await writeFile(join(root, "Justfile"), "arch:\n    true\n\naudit:\n    true\n", "utf8");
		await writeFile(join(root, ".git"), "gitdir: /tmp/not-used\n", "utf8");
		const calls = [];
		const next = await runVerification(root, { run: async (command, args, cwd) => { calls.push({ command, args, cwd }); return result("ok"); } }, { workflowKind: "audit", workItemId: "WRK-CONVENTION" }, () => {}, () => {});
		assert.deepEqual(calls.map((call) => [call.command, ...call.args]), [["just", "arch"], ["just", "audit"], ["git", "diff", "--check"]]);
		assert.equal(next.verification.status, "completed");
		assert.equal(next.verification.overall_result, "PASS");
		assert.equal(next.verification.phases.find((phase) => phase.id === "repository_audit").optional, true);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("reference composition root wires the real repository VerificationPort by default", async () => {
	const root = await mkdtemp(join(tmpdir(), "wayfinder-composition-verification-"));
	try {
		await writeFile(join(root, "wayfinder.json"), JSON.stringify({ verification: { phases: [{ id: "check", workflows: ["audit"], command: "verify", args: [], required: true }] } }), "utf8");
		const calls = [];
		const stack = createWayfinderReferenceStack({ runner: { run: async (command, args, cwd) => { calls.push({ command, args, cwd }); return result("pass"); } }, pi: { sendUserMessage: async () => {} } });
		const task = createGovernedTask({ workflowKind: "audit", repositoryRoot: root, workItem: { workItemId: "WRK-COMPOSE" }, intent: "audit", governingPrompt: "prompt", mutationPolicy: "audit-read-only" });
		const completion = await stack.core.completeExecution(task, { status: "completed", adapter: "fake", structured_result: { durableFindingCandidates: [] } }, { state: {} });
		assert.equal(completion.verification.status, "completed"); assert.equal(calls[0].command, "verify"); assert.equal(calls[0].cwd, root);
	} finally { await rm(root, { recursive: true, force: true }); }
});

test("workflow core owns authoritative verification after agent execution", async () => {
	const calls = [];
	const states = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-AUTH", seedPath: "/repo/seed.md" }) },
		architectureContext: { orient: async () => ({ projection: "orientation" }), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed", adapter: "fake" }) },
		verification: createWayfinderVerificationPort(async ({ execution }) => {
			calls.push(execution);
			return { status: "completed", overall_result: "PASS", phases: [{ id: "check", status: "passed", required: true }] };
		}),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "exact", mutationPolicy: "audit-read-only" });
	const auditResult = "DURABLE_FINDINGS_JSON\n[]";
	const result = await core.completeExecution(task, { status: "completed", adapter: "fake", assistant_text: auditResult }, { state: {}, onState: (state) => states.push(state) });
	assert.equal(calls.length, 1);
	assert.equal(result.workflowState, "verification_complete");
	assert.equal(result.state.execution.status, "completed");
	assert.equal(states.at(-1).verification.overall_result, "PASS");

	const skipped = await core.completeExecution(task, { status: "failed", adapter: "fake" }, { state: {} });
	assert.equal(skipped.workflowState, "failed");
	assert.equal(calls.length, 1);
	const incomplete = await core.completeExecution(task, { status: "completed", adapter: "fake", assistant_text: "PASS" }, { state: {} });
	assert.equal(incomplete.workflowState, "verification_complete"); assert.equal(incomplete.verification.status, "completed"); assert.equal(calls.length, 2);
});

test("verified audit records accepted findings through WorkContext and restoration skips duplicates", async () => {
	const recorded = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-FIND", seedPath: "/repo/seed.md" }) },
		finding: { execute: async (_work, finding) => { recorded.push(finding); return { id: `F-${recorded.length}` }; } },
		architectureContext: { orient: async () => ({ projection: "orientation" }), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed" }) },
		verification: createWayfinderVerificationPort(async () => ({ status: "completed", overall_result: "PASS", phases: [] })),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "exact", mutationPolicy: "audit-read-only" });
	const execution = { status: "completed", structured_result: { durableFindingCandidates: [{ title: "Ownership", conclusion: "One owner is evident.", evidence: ["src/owner.js"], durable: true }] } };
	const first = await core.completeExecution(task, execution, { state: { auditRunId: "RUN-SAME" } });
	assert.equal(recorded.length, 1); assert.equal(first.state.auditPersistence.finalFindingCount, 1);
	assert.equal(recorded[0].runId, "RUN-SAME");
	const second = await core.completeExecution(task, execution, { state: first.state });
	assert.equal(recorded.length, 1); assert.match(second.state.auditPersistence.rejected.at(-1).reason, /already persisted/);
});

test("audit persists multiple durable conclusions independently even when verification fails", async () => {
	const recorded = [];
	const core = createWayfinderCore({
		workContext: { establish: async () => ({ workItemId: "WRK-MULTI", seedPath: "/repo/seed.md" }) },
		finding: { execute: async (_work, finding) => { recorded.push(finding); return { path: `findings/${recorded.length}.md` }; } },
		architectureContext: { orient: async () => ({ projection: "orientation" }), assemble: async () => ({ prompt: "prompt" }) },
		agentExecution: { capabilities: () => ({}), start: async () => ({ status: "completed" }) },
		verification: createWayfinderVerificationPort(async () => ({ status: "failed", overall_result: "FAIL", phases: [] })),
		evidence: { record: () => {} },
	});
	const task = await core.prepareGovernedTask({ workflowKind: "audit", repositoryRoot: "/repo", intent: "exact", mutationPolicy: "audit-read-only" });
	const execution = { status: "completed", structured_result: { durableFindingCandidates: [
		{ title: "First", conclusion: "First conclusion.", evidence: ["src/first.js"], durable: true },
		{ title: "Second", conclusion: "Second conclusion.", evidence: ["src/second.js"], durable: true },
	] } };
	const completion = await core.completeExecution(task, execution, { state: { auditRunId: "RUN-MULTI" } });
	assert.equal(recorded.length, 2);
	assert.deepEqual(recorded.map((finding) => finding.runId), ["RUN-MULTI", "RUN-MULTI"]);
	assert.equal(completion.workflowState, "verification_failed");
	assert.equal(completion.state.auditPersistence.finalFindingCount, 2);
});
