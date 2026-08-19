import { discoverLatestWorkItem, establishWork, resolveAmendWorkItem, resolveCurrentWorkItem, restoreWork } from "../control-plane.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findingMarkdown } from "../core/audit-findings.js";

export function createBrfxWorkContext(runner, callbacks = {}) {
	return {
		name: "brfx",
		async establish(input) { return establishWork(input.intent, input.repositoryRoot, runner, input.activeWorkflow, callbacks.onState, callbacks.onEvidence, input.workflowKind, input.timing); },
		async restore(input) { return restoreWork(input.activeWorkflow, input.workflowKind, input.promptId); },
		async resolveAmend(input) { return resolveAmendWorkItem(input.activeWorkflow, input.lastCompletedWorkItem); },
		async resolveCurrent(input) { return resolveCurrentWorkItem(input.activeWorkflow, input.lastCompletedWorkItem, input.command ?? "work"); },
		async discoverLatest(repositoryRoot) { return discoverLatestWorkItem(repositoryRoot); },
		async recordRun(workItem, role = "audit") {
			if (!workItem?.workItemId) throw new Error("BRFX run persistence requires a Work Item ID");
			const repositoryRoot = workItem.repositoryRoot ?? process.cwd();
			const args = ["work", "run", workItem.workItemId, "--role", role, "--root", repositoryRoot, "--format", "json"];
			const result = await runner.run("brfx", args, repositoryRoot);
			if (result.code !== 0) throw new Error(`BRFX work run failed (exit ${result.code}): ${result.stderr || result.stdout}`);
			let parsed;
			try { parsed = JSON.parse(result.stdout); } catch { throw new Error("BRFX work run returned non-JSON output"); }
			callbacks.onEvidence?.({ type: "brfx-run-command", workItemId: workItem.workItemId, role, command: ["brfx", ...args], result: parsed });
			return parsed;
		},
		async recordFinding(workItem, finding) {
			if (!workItem?.workItemId) throw new Error("BRFX finding persistence requires a Work Item ID");
			if (typeof finding?.slug !== "string" || finding.slug.trim().length === 0) throw new Error("BRFX finding persistence requires a finding slug");
			if (typeof finding?.markdown !== "string" || finding.markdown.trim().length === 0) throw new Error("BRFX finding persistence requires Markdown content");
			const tempRoot = await mkdtemp(join(tmpdir(), ".wayfinder-finding-"));
			try {
				const file = join(tempRoot, "finding.md");
				await writeFile(file, finding.markdown ?? findingMarkdown(finding), "utf8");
				const args = ["work", "finding", workItem.workItemId, finding.slug, "--file", file, "--root", workItem.repositoryRoot ?? process.cwd(), "--format", "json"];
				const result = await runner.run("brfx", args, workItem.repositoryRoot ?? process.cwd());
				if (result.code !== 0) throw new Error(`BRFX work finding failed (exit ${result.code}): ${result.stderr || result.stdout}`);
				let parsed;
				try { parsed = JSON.parse(result.stdout); } catch { throw new Error("BRFX work finding returned non-JSON output"); }
				callbacks.onEvidence?.({ type: "brfx-finding-command", workItemId: workItem.workItemId, command: ["brfx", ...args], result: parsed });
				return parsed;
			} finally { await rm(tempRoot, { recursive: true, force: true }); }
		},
	};
}
