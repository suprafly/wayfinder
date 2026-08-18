import { ControlPlaneError, isMutatingBash, runImplementation } from "../src/control-plane.js";

export default function (pi) {
	let mutationGate = "closed";
	let activeWorkItem;
	pi.on("session_start", async (_event, ctx) => {
		activeWorkItem = undefined;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === "brfx-sextant-control-plane-state") activeWorkItem = entry.data;
		}
	});
	pi.on("tool_call", async (event) => {
		if (mutationGate === "open") return;
		if (event.toolName === "write" || event.toolName === "edit") return { block: true, reason: "Mutation gate is closed until /implement completes BRFX, Sextant orientation, assembly, and prompt transition." };
		if (event.toolName === "bash" && isMutatingBash(event.input.command)) return { block: true, reason: "Mutation gate blocked a mutating bash command until /implement completes." };
	});
	pi.registerCommand("implement", {
		description: "Create a BRFX Work Item and enter a Sextant-governed implementation turn",
		handler: async (intent, ctx) => {
			mutationGate = "closed";
			if (activeWorkItem?.status === "unresolved" && activeWorkItem.intent !== intent) {
				ctx.ui.notify("An unresolved /implement workflow already exists; retry its exact intent or start a new Pi session.", "error");
				return;
			}
			try {
				await runImplementation(intent, ctx.cwd, { run: (command, args, cwd) => pi.exec(command, args, { cwd, signal: ctx.signal }) }, { sendUserMessage: (prompt, options) => pi.sendUserMessage(prompt, options) }, (evidence) => pi.appendEntry("brfx-sextant-control-plane", evidence), {
					existingWorkItem: activeWorkItem?.status === "unresolved" ? activeWorkItem : undefined,
					onWorkItem: (state) => {
						activeWorkItem = state;
						pi.appendEntry("brfx-sextant-control-plane-state", state);
					},
				});
				activeWorkItem = { ...activeWorkItem, status: "completed" };
				pi.appendEntry("brfx-sextant-control-plane-state", activeWorkItem);
				mutationGate = "open";
				ctx.ui.notify("BRFX Work Item and Sextant governing prompt ready; mutation gate open.", "info");
			} catch (error) {
				mutationGate = "closed";
				ctx.ui.notify(`Implementation setup failed; mutation gate remains closed: ${error instanceof ControlPlaneError ? error.message : String(error)}`, "error");
			}
		},
	});
}
