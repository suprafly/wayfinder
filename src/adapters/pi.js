import { createAgentCapabilities } from "../core/ports.js";

export function createPiAgentExecutionPort(pi) {
	const capabilities = createAgentCapabilities({ resume: true, streaming: true, structuredToolEvents: true, approvals: true, sandboxMutationEnforcement: true, cancellation: true });
	return {
		name: "pi",
		capabilities: () => ({ ...capabilities }),
		async start(task) {
			return pi.sendUserMessage(task.governingMessage ?? task.governingPrompt, { deliverAs: "followUp", expandPromptTemplates: false });
		},
		async continue(task) { return this.start(task); },
		async cancel() { return { status: "cancelled", adapter: "pi" }; },
	};
}
