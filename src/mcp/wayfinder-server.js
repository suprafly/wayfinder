import { appendFileSync, mkdirSync } from "node:fs";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolve, join, relative } from "node:path";
import { createWayfinderCore } from "../core/workflow.js";
import { createGovernedTask } from "../core/governed-task.js";
import { createRepositoryContext } from "../core/repository-context.js";
import { createBrfxWorkContext } from "../adapters/brfx.js";
import { createSextantArchitectureContext } from "../adapters/sextant.js";
import { createWayfinderVerificationPort } from "../core/verification.js";
import { createFindingWorkflow } from "../core/finding.js";
import { createAdrProposalWorkflow, proposalFingerprint } from "../core/adr.js";
import { MUTATION_POLICIES, runVerification } from "../control-plane.js";
import { slugifyAmendmentIntent } from "../core/amendment.js";
import { normalizeGeneratedMarkdown } from "../core/generated-text.js";

const execFileAsync = promisify(execFile);
const PROTOCOL_VERSION = "2025-06-18";

function diagnostic(message) {
	try {
		const directory = process.env.WAYFINDER_MCP_DEBUG_DIR ?? "/tmp/wayfinder-mcp-debug";
		mkdirSync(directory, { recursive: true });
		appendFileSync(join(directory, "server.log"), `${new Date().toISOString()} ${message}\n`);
	} catch { /* Diagnostics must never prevent MCP startup. */ }
}

const TOOL_DEFINITIONS = [
	["wayfinder_audit_prepare", "Create the governed Wayfinder audit package for Codex investigation.", { intent: { type: "string" }, repository_root: { type: "string" } }, ["intent"]],
	["wayfinder_audit_settle", "Submit a completed audit report to Wayfinder for findings and verification.", { run_id: { type: "string" }, report: {} }, ["run_id", "report"]],
	["wayfinder_implement_prepare", "Create the governed Wayfinder implementation package.", { intent: { type: "string" }, repository_root: { type: "string" } }, ["intent"]],
	["wayfinder_implement_settle", "Settle a governed implementation after Codex edits and run verification.", { run_id: { type: "string" }, summary: { type: "string" } }, ["run_id"]],
	["wayfinder_adr_prepare", "Create a read-only governed ADR investigation package.", { intent: { type: "string" }, repository_root: { type: "string" } }, ["intent"]],
	["wayfinder_adr_settle", "Submit one semantic ADR proposal for the human approval gate.", { run_id: { type: "string" }, proposal: {} }, ["run_id", "proposal"]],
	["wayfinder_adr_approve", "Approve a pending ADR proposal and create the canonical BRFX scaffold.", { run_id: { type: "string" } }, ["run_id"]],
	["wayfinder_adr_reject", "Reject a pending ADR proposal without creating an ADR.", { run_id: { type: "string" } }, ["run_id"]],
	["wayfinder_adr_authoring_settle", "Validate and index the BRFX-created ADR after Codex authors the exact file.", { run_id: { type: "string" } }, ["run_id"]],
	["wayfinder_amend", "Record a deterministic append-only BRFX amendment.", { intent: { type: "string" }, markdown: { type: "string" }, repository_root: { type: "string" }, work_item_id: { type: "string" } }, ["intent", "markdown"]],
].map(([name, description, properties, required]) => ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } }));

function resultText(value) {
	return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: value };
}

function failure(error) {
	return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
}

function normalizeReport(value) {
	if (typeof value === "string") return { assistant_text: value };
	if (value && typeof value === "object") return { structured_result: value, assistant_text: JSON.stringify(value) };
	throw new TypeError("A settlement report must be a string or JSON object");
}

function runIdFromBrfx(value, fallback) {
	const path = value?.applied_changes?.map((change) => change?.path).find((path) => typeof path === "string" && /\/runs\/[^/]+\.yml$/.test(path));
	return path?.match(/\/runs\/([^/]+)\.yml$/)?.[1] ?? fallback;
}

function statusPaths(stdout = "") {
	return String(stdout).split(/\r?\n/).map((line) => line.trim().replace(/^[ MADRCU?!]{1,2}\s+/, "")).map((path) => path.split(" -> ").at(-1)).filter(Boolean).sort();
}

async function defaultRunner(command, args, cwd) {
	try {
		const result = await execFileAsync(command, args, { cwd, maxBuffer: 8 * 1024 * 1024 });
		return { code: 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
	} catch (error) {
		return { code: error.code && Number.isInteger(error.code) ? error.code : 1, stdout: error.stdout ?? "", stderr: error.stderr ?? error.message ?? "" };
	}
}

function makeStack(root, runner) {
	const callbacks = { onState: () => {}, onEvidence: () => {} };
	const commandRunner = { run: (command, args, cwd) => runner(command, args, cwd) };
	const workContext = createBrfxWorkContext(commandRunner, callbacks);
	const architectureContext = createSextantArchitectureContext(commandRunner, callbacks);
	const verification = createWayfinderVerificationPort(({ task, state, onState, onEvidence }) => runVerification(task.repositoryRoot, commandRunner, state, onState ?? callbacks.onState, onEvidence ?? callbacks.onEvidence));
	const finding = createFindingWorkflow({ workContext });
	const adr = createAdrProposalWorkflow({ workContext, adrPersistence: (workItem, proposal) => workContext.recordAdr(workItem, proposal) });
	const repositoryContext = createRepositoryContext();
	const agentExecution = { capabilities: () => ({}), start: async () => { throw new Error("Wayfinder MCP does not host an agent loop"); } };
	return { workContext, architectureContext, repositoryContext, finding, adr, verification, core: createWayfinderCore({ workContext, architectureContext, repositoryContext, finding, verification, evidence: { record: callbacks.onEvidence }, agentExecution }), root };
}

function governedPackage(task, runId, extra = {}) {
	return {
		run_id: runId,
		work_item_id: task.workItem?.workItemId,
		repository_root: task.repositoryRoot,
		workflow: task.workflowKind,
		mutation_policy: task.mutationPolicy,
		governing_prompt: task.governingPrompt,
		orientation: task.architecturalOrientation,
		repository_context: task.repositoryContext,
		settlement_tool: `wayfinder_${task.workflowKind}_settle`,
		...extra,
	};
}

async function exactAdrScope(record) {
	const result = await record.runner("git", ["status", "--short", "--untracked-files=all"], record.repositoryRoot);
	if (result.code !== 0) throw new Error(`Unable to verify ADR mutation scope: ${result.stderr || result.stdout}`);
	const after = statusPaths(result.stdout);
	const unauthorized = after.filter((path) => path !== record.adrPath && !record.beforePaths.includes(path));
	if (unauthorized.length) throw new Error(`ADR authoring changed paths outside ${record.adrPath}: ${unauthorized.join(", ")}`);
}

async function validateAdr(record, stack) {
	await exactAdrScope(record);
	let authored = await stack.adr.readAdr({ ...record.task.workItem, repositoryRoot: record.repositoryRoot }, record.adrPath);
	const normalized = normalizeGeneratedMarkdown(authored);
	if (normalized !== authored) {
		const { writeFile } = await import("node:fs/promises");
		await writeFile(resolve(record.repositoryRoot, record.adrPath), normalized, "utf8");
		authored = normalized;
	}
	if (!authored.trim() || authored === record.scaffold || !/(^|\n)#{1,6}[ \t]+\S/.test(authored)) throw new Error("canonical ADR file was not populated with Markdown");
	const indexed = await stack.adr.indexAdrs({ ...record.task.workItem, repositoryRoot: record.repositoryRoot });
	if (typeof stack.workContext.validateWorkItem === "function") await stack.workContext.validateWorkItem({ ...record.task.workItem, repositoryRoot: record.repositoryRoot });
	if (typeof stack.workContext.validate === "function") await stack.workContext.validate({ ...record.task.workItem, repositoryRoot: record.repositoryRoot });
	for (const command of ["check", "audit"]) {
		const result = await record.runner("sextant", [command, "--root", record.repositoryRoot], record.repositoryRoot);
		if (result.code !== 0) throw new Error(`Sextant ${command} failed after ADR authoring`);
	}
	return { status: "completed", workflow: "adr", adr_path: record.adrPath, indexed, content: authored };
}

export function createWayfinderMcpService({ runner = defaultRunner, stackFactory = makeStack, records = new Map() } = {}) {
	const stacks = new Map();
	const stackFor = (root) => {
		if (!stacks.has(root)) stacks.set(root, stackFactory(root, runner));
		return stacks.get(root);
	};
	const requireRecord = (args, workflow) => {
		const record = records.get(args.run_id);
		if (!record || record.workflow !== workflow) throw new Error(`Unknown ${workflow} run_id`);
		return record;
	};
	const prepare = async (workflow, args) => {
		const repositoryRoot = resolve(args.repository_root ?? process.cwd());
		const mutationPolicy = workflow === "audit" ? MUTATION_POLICIES.AUDIT : MUTATION_POLICIES.IMPLEMENT;
		const stack = stackFor(repositoryRoot);
		const task = await stack.core.prepareGovernedTask({ workflowKind: workflow, repositoryRoot, intent: args.intent, mutationPolicy });
		const run = await stack.workContext.recordRun(task.workItem, workflow);
		const runId = runIdFromBrfx(run, task.workItem.workItemId);
		records.set(runId, { workflow, task, state: { workflowKind: workflow, ...(workflow === "audit" ? { auditRunId: runId } : {}) }, repositoryRoot, runner });
		return governedPackage(task, runId);
	};
	const settle = async (args, workflow, execution) => {
		const record = requireRecord(args, workflow);
		const stack = stackFor(record.repositoryRoot);
		const completion = await stack.core.completeExecution(record.task, { ...execution, execution_status: "completed", status: "completed" }, { state: record.state });
		record.state = completion.state;
		return { run_id: args.run_id, workflow, workflow_state: completion.workflowState, verification: completion.verification, ...(completion.auditPersistence ? { audit_persistence: completion.auditPersistence } : {}) };
	};

	return {
		tools: TOOL_DEFINITIONS,
		async call(name, args = {}) {
			switch (name) {
				case "wayfinder_audit_prepare": return prepare("audit", args);
				case "wayfinder_audit_settle": return settle(args, "audit", normalizeReport(args.report));
				case "wayfinder_implement_prepare": return prepare("implement", args);
				case "wayfinder_implement_settle": return settle(args, "implement", { assistant_text: args.summary ?? "Codex implementation completed." });
				case "wayfinder_adr_prepare": {
					const repositoryRoot = resolve(args.repository_root ?? process.cwd());
					const stack = stackFor(repositoryRoot);
					const work = await stack.workContext.establish({ workflowKind: "adr", repositoryRoot, intent: args.intent, mutationPolicy: MUTATION_POLICIES.ADR });
					const orientation = await stack.architectureContext.orient({ repositoryRoot, state: work });
					const materialized = await stack.workContext.materializeWorkContext(work, repositoryRoot);
					const repositoryContext = await stack.repositoryContext.gather({ repositoryRoot, workContext: materialized, workItem: work, orientation, intent: args.intent, activeCapabilities: ["read", "grep", "find", "ls"] });
					const existingAdrs = await stack.workContext.listAdrs(repositoryRoot);
					const prompt = await readFile(join(repositoryRoot, "docs/prompts/adr.md"), "utf8");
					const governedPrompt = `${prompt}\n\nHuman architectural intent:\n${args.intent}\n\nSextant orientation:\n${orientation.orientationProjection}\n\nExisting ADR authority:\n${existingAdrs.map((adr) => `${adr.id}: ${adr.title}`).join("\n") || "No indexed ADRs were discovered."}`;
					const task = createGovernedTask({ workflowKind: "adr", repositoryRoot, workItem: work, canonicalSeed: work.seedPath, intent: args.intent, governingPrompt: governedPrompt, architecturalOrientation: orientation, repositoryContext, workContext: materialized, mutationPolicy: MUTATION_POLICIES.ADR });
					const run = await stack.workContext.recordRun(work, "adr");
					const runId = runIdFromBrfx(run, work.workItemId);
					records.set(runId, { workflow: "adr", task, repositoryRoot, runner, state: { workflowKind: "adr" } });
					return governedPackage(task, runId, { approval_required: true, settlement_contract: "Return exactly one semantic proposal JSON object; Wayfinder remains advisory until human approval." });
				}
				case "wayfinder_adr_settle": {
					const record = requireRecord(args, "adr");
					const stack = stackFor(record.repositoryRoot);
					const raw = typeof args.proposal === "string" ? args.proposal : JSON.stringify(args.proposal);
					const completed = await stack.adr.complete({ ...record.task.workItem, repositoryContext: record.task.repositoryContext }, raw);
					record.proposal = completed.proposal;
					record.state = { ...record.state, ...completed, status: "awaiting_approval", workflowState: "awaiting_approval" };
					return { run_id: args.run_id, status: "awaiting_approval", proposal: completed.proposal, proposal_fingerprint: completed.proposalFingerprint, evidence_warnings: completed.evidenceWarnings };
				}
				case "wayfinder_adr_approve": {
					const record = requireRecord(args, "adr");
					if (!record.proposal || record.state.status !== "awaiting_approval") throw new Error("ADR approval requires a pending proposal");
					if (proposalFingerprint(record.proposal) !== record.state.proposalFingerprint) throw new Error("ADR proposal state is stale");
					const stack = stackFor(record.repositoryRoot);
					if (typeof stack.workContext.validateWorkItem === "function") await stack.workContext.validateWorkItem({ ...record.task.workItem, repositoryRoot: record.repositoryRoot });
					const persisted = await stack.adr.persistApproved({ ...record.task.workItem, repositoryRoot: record.repositoryRoot }, record.proposal);
					record.adrPath = persisted.adrPath;
					record.scaffold = persisted.scaffold;
					record.beforePaths = statusPaths((await runner("git", ["status", "--short", "--untracked-files=all"], record.repositoryRoot)).stdout);
					record.state = { ...record.state, status: "authoring", mutationPolicy: MUTATION_POLICIES.ADR_AUTHORING };
					return { run_id: args.run_id, status: "authoring", adr_path: persisted.adrPath, scaffold: persisted.scaffold, instruction: `Author only ${persisted.adrPath}. Do not modify any other path, then call wayfinder_adr_authoring_settle.` };
				}
				case "wayfinder_adr_reject": {
					const record = requireRecord(args, "adr");
					record.state = { ...record.state, status: "rejected", workflowState: "complete" };
					return { run_id: args.run_id, status: "rejected", adr_created: false };
				}
				case "wayfinder_adr_authoring_settle": {
					const record = requireRecord(args, "adr");
					if (record.state.status !== "authoring") throw new Error("ADR authoring settlement requires approval first");
					const result = await validateAdr(record, stackFor(record.repositoryRoot));
					record.state = { ...record.state, status: "completed", workflowState: "complete" };
					return { run_id: args.run_id, ...result };
				}
				case "wayfinder_amend": {
					const repositoryRoot = resolve(args.repository_root ?? process.cwd());
					const stack = stackFor(repositoryRoot);
					const workItem = args.work_item_id ? (await stack.workContext.resolveWorkItem({ repositoryRoot, workItemId: args.work_item_id }))?.workItem : await stack.workContext.discoverLatest(repositoryRoot);
					if (!workItem) throw new Error("No canonical BRFX Work Item is available for amendment");
					const slug = slugifyAmendmentIntent(args.intent);
					const result = await stack.workContext.recordAmendment({ ...workItem, repositoryRoot }, { slug, markdown: args.markdown });
					if (typeof stack.workContext.validate === "function") await stack.workContext.validate({ ...workItem, repositoryRoot });
					return { repository_root: repositoryRoot, work_item_id: workItem.workItemId, slug, result };
				}
				default: throw new Error(`Unknown Wayfinder MCP tool: ${name}`);
			}
		},
	};
}

export async function runWayfinderMcpServer(service = createWayfinderMcpService()) {
	diagnostic(`process started pid=${process.pid}`);
	diagnostic("stdin attached");
	let buffer = "";
	try {
		for await (const chunk of process.stdin) {
			buffer += chunk;
			const lines = buffer.split(/\r?\n/);
			buffer = lines.pop() ?? "";
			for (const line of lines.filter(Boolean)) {
				let message;
				try { message = JSON.parse(line); } catch { continue; }
				if (message.method === "initialized") {
					diagnostic("initialized notification received");
					continue;
				}
				if (!message.id) continue;
				let response;
				try {
					if (message.method === "initialize") {
						diagnostic(`initialize request received protocolVersion=${message.params?.protocolVersion ?? "unknown"}`);
						response = { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "wayfinder", version: "0.1.0" } };
					} else if (message.method === "tools/list") {
						diagnostic("tools/list received");
						response = { tools: service.tools };
					} else if (message.method === "tools/call") response = await service.call(message.params?.name, message.params?.arguments ?? {});
					else response = {};
					process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: response })}\n`);
					if (message.method === "initialize") diagnostic("initialize response written");
					if (message.method === "tools/list") diagnostic("tools/list response written");
				} catch (error) {
					diagnostic(`fatal server error ${error instanceof Error ? error.message : String(error)}`);
					process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: failure(error) })}\n`);
				}
			}
		}
	} catch (error) {
		diagnostic(`fatal server error ${error instanceof Error ? error.message : String(error)}`);
		throw error;
	} finally {
		diagnostic("process exit");
	}
}
