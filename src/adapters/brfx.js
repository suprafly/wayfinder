import { discoverLatestWorkItem, establishWork, resolveAmendWorkItem, restoreWork } from "../control-plane.js";

export function createBrfxWorkContext(runner, callbacks = {}) {
	return {
		name: "brfx",
		async establish(input) { return establishWork(input.intent, input.repositoryRoot, runner, input.activeWorkflow, callbacks.onState, callbacks.onEvidence, input.workflowKind, input.timing); },
		async restore(input) { return restoreWork(input.activeWorkflow, input.workflowKind, input.promptId); },
		async resolveAmend(input) { return resolveAmendWorkItem(input.activeWorkflow, input.lastCompletedWorkItem); },
		async discoverLatest(repositoryRoot) { return discoverLatestWorkItem(repositoryRoot); },
	};
}
