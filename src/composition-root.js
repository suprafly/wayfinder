import { createWayfinderCore } from "./core/workflow.js";
import { createBrfxWorkContext } from "./adapters/brfx.js";
import { createSextantArchitectureContext } from "./adapters/sextant.js";
import { createPiAgentExecutionPort } from "./adapters/pi.js";
import { createCodexAgentExecutionPort } from "./adapters/codex.js";
import { createWayfinderVerificationPort } from "./core/verification.js";
import { runVerification } from "./control-plane.js";
import { createFindingWorkflow } from "./core/finding.js";
import { createAdrProposalWorkflow } from "./core/adr.js";
import { createRepositoryContext } from "./core/repository-context.js";

export function createWayfinderReferenceStack({ runner, pi, codex, codexFactory, codexOptions, executionHarness = "pi", callbacks = {}, verification, evidence }) {
	const workContext = createBrfxWorkContext(runner, callbacks);
	const architectureContext = createSextantArchitectureContext(runner, callbacks);
	if (!new Set(["pi", "codex"]).has(executionHarness)) throw new Error(`Unsupported execution harness: ${executionHarness}`);
	const agentExecution = executionHarness === "codex" ? createCodexAgentExecutionPort({ client: codex, clientFactory: codexFactory, codexOptions, repositoryRunner: runner?.run }) : createPiAgentExecutionPort(pi);
	const verificationPort = verification ?? createWayfinderVerificationPort(({ task, state, onState, onEvidence }) => runVerification(task.repositoryRoot, runner, state, onState ?? callbacks.onState ?? (() => {}), onEvidence ?? callbacks.onEvidence ?? (() => {})));
	const evidencePort = evidence ?? { record: callbacks.onEvidence ?? (() => {}) };
	const finding = createFindingWorkflow({ workContext });
	const adr = createAdrProposalWorkflow({ workContext, adrPersistence: (workItem, proposal) => workContext.recordAdr(workItem, proposal) });
	const repositoryContext = createRepositoryContext();
	return {
		workContext,
		finding,
		adr,
		architectureContext,
		repositoryContext,
		agentExecution,
		core: createWayfinderCore({ workContext, finding, architectureContext, repositoryContext, agentExecution, verification: verificationPort, evidence: evidencePort }),
	};
}
