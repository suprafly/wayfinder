export const PORT_NAMES = {
	WORK_CONTEXT: "WorkContextPort",
	ARCHITECTURE_CONTEXT: "ArchitectureContextPort",
	AGENT_EXECUTION: "AgentExecutionPort",
	VERIFICATION: "VerificationPort",
	EVIDENCE: "EvidencePort",
};

export const CAPABILITY_CLASSES = Object.freeze({
	REPOSITORY_READ: "repository_read",
	REPOSITORY_SEARCH: "repository_search",
	REPOSITORY_MUTATION: "repository_mutation",
	EXTERNAL_NETWORK: "external_network",
	SHELL_EXECUTION: "shell_execution",
	ARCHITECTURE_QUERY: "architecture_query",
});

export function capabilityClassesForTools(names = []) {
	const classes = new Set();
	for (const rawName of names) {
		const name = String(rawName).toLowerCase().replace(/-/g, "_");
		if (["read", "cat"].includes(name)) classes.add(CAPABILITY_CLASSES.REPOSITORY_READ);
		if (["grep", "rg", "find", "ls", "search"].includes(name)) classes.add(CAPABILITY_CLASSES.REPOSITORY_SEARCH);
		if (["write", "edit", "patch"].includes(name)) classes.add(CAPABILITY_CLASSES.REPOSITORY_MUTATION);
		if (["bash", "shell", "execute", "exec"].includes(name)) classes.add(CAPABILITY_CLASSES.SHELL_EXECUTION);
		if (["web", "web_search", "web_fetch"].includes(name)) classes.add(CAPABILITY_CLASSES.EXTERNAL_NETWORK);
		if (["sextant", "architecture_query"].includes(name)) classes.add(CAPABILITY_CLASSES.ARCHITECTURE_QUERY);
	}
	return [...classes].sort();
}

export function assertPort(port, methods, name) {
	if (!port || typeof port !== "object") throw new TypeError(`${name} is required`);
	for (const method of methods) if (typeof port[method] !== "function") throw new TypeError(`${name} must implement ${method}()`);
	return port;
}

export function createAgentCapabilities(capabilities = {}) {
	return Object.fromEntries(Object.entries(capabilities).filter(([, value]) => typeof value === "boolean"));
}
