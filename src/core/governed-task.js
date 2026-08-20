export function createGovernedTask(input) {
	if (!input || typeof input !== "object") throw new TypeError("A governed task requires an input object");
	for (const field of ["workflowKind", "repositoryRoot", "intent", "governingPrompt", "mutationPolicy"]) {
		if (typeof input[field] !== "string" || input[field].length === 0) throw new TypeError(`A governed task requires ${field}`);
	}
	if (typeof input.governingPrompt !== "string") throw new TypeError("A governed task requires the assembled governing prompt");
	return {
		workflowKind: input.workflowKind,
		repositoryRoot: input.repositoryRoot,
		workItem: input.workItem ? { ...input.workItem } : undefined,
		workContext: input.workContext ? { ...input.workContext } : input.repositoryContext?.workContext ? { ...input.repositoryContext.workContext } : undefined,
		repositoryContext: input.repositoryContext ? { ...input.repositoryContext } : undefined,
		intent: input.intent,
		intentFingerprint: input.intentFingerprint,
		canonicalSeed: input.canonicalSeed,
		governingPrompt: input.governingPrompt,
		architecturalOrientation: input.architecturalOrientation ? { ...input.architecturalOrientation } : undefined,
		mutationPolicy: input.mutationPolicy,
		verificationPolicy: input.verificationPolicy ? { ...input.verificationPolicy } : undefined,
		outputSchema: input.outputSchema ? { ...input.outputSchema } : undefined,
		authorizedMutationPath: input.authorizedMutationPath,
		threadId: input.threadId,
		signal: input.signal,
		evidenceRefs: Array.isArray(input.evidenceRefs) ? [...input.evidenceRefs] : [],
		priorAttempt: input.priorAttempt ? { ...input.priorAttempt } : undefined,
	};
}
