import { createWayfinderCore } from "./core/workflow.js";
import { createBrfxWorkContext } from "./adapters/brfx.js";
import { createSextantArchitectureContext } from "./adapters/sextant.js";
import { createPiAgentExecutionPort } from "./adapters/pi.js";
import { createWayfinderVerificationPort } from "./core/verification.js";
import { runVerification } from "./control-plane.js";
import { createFindingWorkflow } from "./core/finding.js";

export function createWayfinderReferenceStack({ runner, pi, callbacks = {}, verification, evidence }) {
	const workContext = createBrfxWorkContext(runner, callbacks);
	const architectureContext = createSextantArchitectureContext(runner, callbacks);
	const agentExecution = createPiAgentExecutionPort(pi);
	const verificationPort = verification ?? createWayfinderVerificationPort(({ task, state, onState, onEvidence }) => runVerification(task.repositoryRoot, runner, state, onState ?? callbacks.onState ?? (() => {}), onEvidence ?? callbacks.onEvidence ?? (() => {})));
	const evidencePort = evidence ?? { record: callbacks.onEvidence ?? (() => {}) };
	const finding = createFindingWorkflow({ workContext });
	return {
		workContext,
		finding,
		architectureContext,
		agentExecution,
		core: createWayfinderCore({ workContext, finding, architectureContext, agentExecution, verification: verificationPort, evidence: evidencePort }),
	};
}
