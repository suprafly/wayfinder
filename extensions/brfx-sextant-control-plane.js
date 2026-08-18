import {
	ControlPlaneError,
	MUTATION_POLICIES,
	assemblePrompt,
	establishWork,
	isMutatingBash,
	orientWithSextant,
	fingerprint,
	discoverLatestWorkItem,
	resolveAmendWorkItem,
	restoreControlPlaneState,
	restoreWork,
	transitionToGovernedTurn,
} from "../src/control-plane.js";

export default function (pi) {
	let activeWorkflow;
	let lastCompletedWorkItem;
	let mutationPolicy = MUTATION_POLICIES.WORK;

	const persistState = (state) => {
		if (state.status === "completed") {
			lastCompletedWorkItem = state;
			activeWorkflow = undefined;
		} else {
			activeWorkflow = state;
		}
		pi.appendEntry("brfx-sextant-control-plane-state", {
			...state,
			activeWorkflow,
			lastCompletedWorkItem,
		});
	};
	const recordEvidence = (evidence) => pi.appendEntry("brfx-sextant-control-plane", evidence);
	const runner = (ctx) => ({ run: (command, args, cwd) => pi.exec(command, args, { cwd, signal: ctx.signal }) });

	pi.on("session_start", async (_event, ctx) => {
		({ activeWorkflow, lastCompletedWorkItem } = restoreControlPlaneState(ctx.sessionManager.getEntries()));
		if (lastCompletedWorkItem) pi.appendEntry("brfx-sextant-control-plane", {
			commandKind: "session_restore",
			resolution: "completed-workflow",
			workItemId: lastCompletedWorkItem.workItemId,
			seedPath: lastCompletedWorkItem.seedPath,
		});
		mutationPolicy = MUTATION_POLICIES.WORK;
	});

	pi.on("tool_call", async (event) => {
		if (mutationPolicy === MUTATION_POLICIES.IMPLEMENT) return;
		if (event.toolName === "write" || event.toolName === "edit") return { block: true, reason: `Mutation policy ${mutationPolicy} blocks repository writes.` };
		if (event.toolName === "bash" && isMutatingBash(event.input.command)) return { block: true, reason: `Mutation policy ${mutationPolicy} blocks mutating shell commands.` };
	});

	async function establish(kind, intent, ctx) {
		const state = await establishWork(intent, ctx.cwd, runner(ctx), activeWorkflow, persistState, recordEvidence, kind);
		mutationPolicy = state.mutationPolicy;
		return state;
	}

	async function orientAssemble(kind, state, promptId, ctx) {
		state = await orientWithSextant(ctx.cwd, runner(ctx), state, persistState, recordEvidence);
		const assembled = await assemblePrompt(promptId, ctx.cwd, runner(ctx), state, persistState, recordEvidence);
		return { state: assembled.state, prompt: assembled.prompt };
	}

	async function governed(kind, state, promptId, ctx) {
		const assembled = await orientAssemble(kind, state, promptId, ctx);
		state = await transitionToGovernedTurn(assembled.prompt, assembled.state, { sendUserMessage: (prompt, options) => pi.sendUserMessage(prompt, options) }, persistState, recordEvidence);
		mutationPolicy = state.mutationPolicy;
		return state;
	}

	async function handle(kind, intent, ctx) {
		mutationPolicy = MUTATION_POLICIES.WORK;
		try {
			if (kind === "amend") {
				let resolution;
				try {
					try {
						resolution = resolveAmendWorkItem(activeWorkflow, lastCompletedWorkItem);
					} catch (error) {
						if (!(error instanceof ControlPlaneError)) throw error;
						resolution = await discoverLatestWorkItem(ctx.cwd);
						if (!resolution) throw error;
						lastCompletedWorkItem = resolution.workItem;
					}
				} catch (error) {
					recordEvidence({ commandKind: kind, intent, intentFingerprint: fingerprint(intent), resolution: "none", mutationPolicy: MUTATION_POLICIES.AMEND });
					throw error;
				}
				recordEvidence({
					commandKind: kind,
					intent,
					intentFingerprint: fingerprint(intent),
					workItemId: resolution.workItem.workItemId,
					seedPath: resolution.workItem.seedPath,
					resolution: resolution.source,
					mutationPolicy: MUTATION_POLICIES.AMEND,
				});
				throw new ControlPlaneError("The associated Work Item was resolved successfully, but the installed BRFX CLI does not expose a supported amendment operation. No amendment was recorded and mutation remains closed.");
			}
			if (kind === "work") {
				const state = await establish(kind, intent, ctx);
				ctx.ui.notify(`Work Item ${state.workItemId} ready at ${state.seedPath}`, "info");
				return;
			}
			if (kind === "assemble") {
				const promptId = intent.trim();
				let state = await restoreWork(activeWorkflow, kind, promptId);
				state = { ...state, mutationPolicy: MUTATION_POLICIES.ASSEMBLE };
				persistState(state);
				state = (await orientAssemble(kind, state, promptId, ctx)).state;
				state = { ...state, status: "completed", mutationPolicy: MUTATION_POLICIES.ASSEMBLE };
				persistState(state);
				mutationPolicy = MUTATION_POLICIES.ASSEMBLE;
				ctx.ui.notify(`Sextant prompt ${promptId} assembled for Work Item ${state.workItemId}.`, "info");
				return;
			}
			const state = await establish(kind, intent, ctx);
			const completed = await governed(kind, state, kind, ctx);
			mutationPolicy = completed.mutationPolicy;
			ctx.ui.notify(`Governed ${kind} workflow ready for Work Item ${completed.workItemId}.`, "info");
		} catch (error) {
			mutationPolicy = MUTATION_POLICIES.WORK;
			recordEvidence({ commandKind: kind, failure: error instanceof Error ? error.message : String(error), mutationPolicy });
			ctx.ui.notify(`${kind} setup failed; mutation remains closed: ${error instanceof ControlPlaneError ? error.message : String(error)}`, "error");
		}
	}

	pi.registerCommand("work", { description: "Create or restore a BRFX Work Item", handler: (intent, ctx) => handle("work", intent, ctx) });
	pi.registerCommand("assemble", { description: "Assemble a Sextant prompt for the active Work Item", handler: (promptId, ctx) => handle("assemble", promptId, ctx) });
	pi.registerCommand("implement", { description: "Create or restore a Work Item and enter a governed implementation turn", handler: (intent, ctx) => handle("implement", intent, ctx) });
	pi.registerCommand("audit", { description: "Create or restore a Work Item and enter a read-only governed audit turn", handler: (intent, ctx) => handle("audit", intent, ctx) });
	pi.registerCommand("amend", { description: "Enter the governed amendment workflow when BRFX supports it", handler: (intent, ctx) => handle("amend", intent, ctx) });
}
