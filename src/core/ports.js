export const PORT_NAMES = {
	WORK_CONTEXT: "WorkContextPort",
	ARCHITECTURE_CONTEXT: "ArchitectureContextPort",
	AGENT_EXECUTION: "AgentExecutionPort",
	VERIFICATION: "VerificationPort",
	EVIDENCE: "EvidencePort",
};

export function assertPort(port, methods, name) {
	if (!port || typeof port !== "object") throw new TypeError(`${name} is required`);
	for (const method of methods) if (typeof port[method] !== "function") throw new TypeError(`${name} must implement ${method}()`);
	return port;
}

export function createAgentCapabilities(capabilities = {}) {
	return Object.fromEntries(Object.entries(capabilities).filter(([, value]) => typeof value === "boolean"));
}
