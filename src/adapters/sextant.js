import { assemblePrompt, orientWithSextant } from "../control-plane.js";

export function createSextantArchitectureContext(runner, callbacks = {}) {
	return {
		name: "sextant",
		async orient(input) { return orientWithSextant(input.repositoryRoot, runner, input.state ?? input.work, callbacks.onState, callbacks.onEvidence); },
		async assemble(input) { return assemblePrompt(input.promptId ?? input.workflowKind, input.repositoryRoot, runner, input.state ?? input.work, callbacks.onState, callbacks.onEvidence); },
	};
}
