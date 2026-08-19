import { discoverLatestWorkItem, establishWork, resolveAmendWorkItem, restoreWork } from "../control-plane.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function createBrfxWorkContext(runner, callbacks = {}) {
	return {
		name: "brfx",
		async establish(input) { return establishWork(input.intent, input.repositoryRoot, runner, input.activeWorkflow, callbacks.onState, callbacks.onEvidence, input.workflowKind, input.timing); },
		async restore(input) { return restoreWork(input.activeWorkflow, input.workflowKind, input.promptId); },
		async resolveAmend(input) { return resolveAmendWorkItem(input.activeWorkflow, input.lastCompletedWorkItem); },
		async discoverLatest(repositoryRoot) { return discoverLatestWorkItem(repositoryRoot); },
		async recordFinding(workItem, finding) {
			if (!workItem?.workItemId) throw new Error("BRFX finding persistence requires a Work Item ID");
			const tempRoot = await mkdtemp(join(tmpdir(), ".wayfinder-finding-"));
			try {
				const file = join(tempRoot, "finding.md");
				const evidence = finding.evidence.map((path) => `- ${path}`).join("\n");
				await writeFile(file, `# ${finding.title}\n\n${finding.conclusion}\n\n## Evidence\n${evidence}\n`, "utf8");
				const args = ["work", "finding", workItem.workItemId, slugify(finding.title), "--file", file, "--root", workItem.repositoryRoot ?? process.cwd(), "--format", "json"];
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

function slugify(title) {
	return title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "finding";
}
