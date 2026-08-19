/**
 * Provider-neutral verification boundary. The process runner and repository
 * contract discovery are supplied by the host; workflow state never comes
 * from an agent's prose.
 */
export const VERIFICATION_STATUSES = Object.freeze({
	PASSED: "completed",
	FAILED: "failed",
	NOT_CONFIGURED: "not_configured",
	PENDING: "pending",
});

export function createWayfinderVerificationPort(run) {
	if (typeof run !== "function") throw new TypeError("VerificationPort requires run()");
	return {
		name: "wayfinder",
		run,
	};
}

export function verificationWorkflowState(verification) {
	if (verification?.status === VERIFICATION_STATUSES.PASSED || verification?.status === "passed") return "verification_complete";
	if (verification?.status === VERIFICATION_STATUSES.FAILED) return "verification_failed";
	return "unverified";
}

export function verificationIsPassed(verification) {
	return verification?.status === VERIFICATION_STATUSES.PASSED || verification?.status === "passed";
}
