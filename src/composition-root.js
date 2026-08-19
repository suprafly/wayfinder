import { createWayfinderCore } from "./core/workflow.js";
import { createBrfxWorkContext } from "./adapters/brfx.js";
import { createSextantArchitectureContext } from "./adapters/sextant.js";
import { createPiAgentExecutionPort } from "./adapters/pi.js";
import { createWayfinderVerificationPort } from "./core/verification.js";

export function createWayfinderReferenceStack({ runner, pi, callbacks = {}, verification, evidence }) {
	const workContext = createBrfxWorkContext(runner, callbacks);
	const architectureContext = createSextantArchitectureContext(runner, callbacks);
	const agentExecution = createPiAgentExecutionPort(pi);
	const verificationPort = verification ?? createWayfinderVerificationPort(async () => ({ status: "not_configured", overall_result: "NOT_RUN", phases: [] }));
	const evidencePort = evidence ?? { record: callbacks.onEvidence ?? (() => {}) };
	return {
		workContext,
		architectureContext,
		agentExecution,
		core: createWayfinderCore({ workContext, architectureContext, agentExecution, verification: verificationPort, evidence: evidencePort }),
	};
}
