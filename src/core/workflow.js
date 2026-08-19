import { createGovernedTask } from "./governed-task.js";
import { assertPort, PORT_NAMES } from "./ports.js";

export function createWayfinderCore({ workContext, architectureContext, agentExecution, verification, evidence }) {
	assertPort(workContext, ["establish"], PORT_NAMES.WORK_CONTEXT);
	assertPort(architectureContext, ["orient", "assemble"], PORT_NAMES.ARCHITECTURE_CONTEXT);
	assertPort(agentExecution, ["capabilities", "start"], PORT_NAMES.AGENT_EXECUTION);
	assertPort(verification, ["run"], PORT_NAMES.VERIFICATION);
	assertPort(evidence, ["record"], PORT_NAMES.EVIDENCE);

	return {
		async prepareGovernedTask(input) {
			const work = await workContext.establish(input);
			const orientation = await architectureContext.orient({ ...input, work });
			const assembled = await architectureContext.assemble({ ...input, work, orientation });
			const task = createGovernedTask({
				...input,
				workItem: work,
				canonicalSeed: work?.seedPath ?? input.canonicalSeed,
				governingPrompt: assembled.prompt,
				architecturalOrientation: orientation,
				verificationPolicy: input.verificationPolicy ?? assembled.verificationPolicy,
			});
			evidence.record({ type: "governed-task-prepared", workflowKind: task.workflowKind, workItemId: task.workItem?.workItemId, agentCapabilities: agentExecution.capabilities() });
			return task;
		},
		async execute(task) { return agentExecution.start(task); },
		async verify(task, execution) { return verification.run({ task, execution }); },
	};
}
