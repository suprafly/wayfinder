export const AUDIT_FINDINGS_MARKER = "DURABLE_FINDINGS_JSON";
export const MAX_FINDINGS = 20;
export const MAX_TITLE_LENGTH = 200;
export const MAX_CONCLUSION_LENGTH = 1200;
export const MAX_EVIDENCE = 12;
export const MAX_EVIDENCE_LENGTH = 300;

function reject(candidate, reason) {
	return { candidate, accepted: false, reason };
}

function safeEvidence(value) {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EVIDENCE) return undefined;
	if (value.some((item) => typeof item !== "string" || item.trim().length === 0 || item.length > MAX_EVIDENCE_LENGTH)) return undefined;
	return value.map((item) => item.trim());
}

function hasPathEscape(value) {
	return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.split(/[\\/]/).includes("..");
}

export function parseAuditResult(value) {
	const content = Array.isArray(value?.content) ? value.content.map((item) => item?.text ?? "").join("\n") : value?.content;
	const source = typeof value === "string" ? value : value?.auditResult ?? value?.output ?? value?.text ?? content;
	if (value && typeof value === "object" && value.durableFindingCandidates !== undefined) return validateAuditResult(value);
	if (typeof source !== "string") return { status: "malformed", reason: "audit result did not contain text or a structured result", candidates: [], rawCandidateCount: 0 };
	const marker = source.indexOf(AUDIT_FINDINGS_MARKER);
	if (marker < 0) return { status: "missing", reason: `missing ${AUDIT_FINDINGS_MARKER} section`, candidates: [], rawCandidateCount: 0 };
	const body = source.slice(marker + AUDIT_FINDINGS_MARKER.length).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
	try {
		const parsed = JSON.parse(body);
		return validateAuditResult({ durableFindingCandidates: parsed });
	} catch (error) {
		return { status: "malformed", reason: `invalid durable findings JSON: ${error.message}`, candidates: [], rawCandidateCount: 0 };
	}
}

export function validateAuditResult(result) {
	const candidates = result?.durableFindingCandidates;
	if (!Array.isArray(candidates)) return { status: "malformed", reason: "durableFindingCandidates must be an array", candidates: [], rawCandidateCount: 0 };
	const accepted = [];
	const rejected = [];
	const seen = new Set();
	for (const candidate of candidates.slice(0, MAX_FINDINGS)) {
		if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) { rejected.push(reject(candidate, "candidate must be an object")); continue; }
		if (candidate.durable === false || candidate.transient === true || candidate.uncertain === true) { rejected.push(reject(candidate, "candidate is not explicitly durable")); continue; }
		if (typeof candidate.title !== "string" || candidate.title.trim().length === 0 || candidate.title.length > MAX_TITLE_LENGTH) { rejected.push(reject(candidate, "title is missing or exceeds the bound")); continue; }
		if (typeof candidate.conclusion !== "string" || candidate.conclusion.trim().length === 0 || candidate.conclusion.length > MAX_CONCLUSION_LENGTH) { rejected.push(reject(candidate, "conclusion is missing or exceeds the bound")); continue; }
		const evidence = safeEvidence(candidate.evidence);
		if (!evidence || evidence.some(hasPathEscape)) { rejected.push(reject(candidate, "evidence must contain bounded repository-relative references")); continue; }
		const normalized = JSON.stringify([candidate.title.trim(), candidate.conclusion.trim(), evidence]);
		if (seen.has(normalized)) { rejected.push(reject(candidate, "duplicate finding")); continue; }
		seen.add(normalized);
		accepted.push({ title: candidate.title.trim(), conclusion: candidate.conclusion.trim(), evidence, ...(typeof candidate.severity === "string" ? { severity: candidate.severity } : {}), ...(typeof candidate.category === "string" ? { category: candidate.category } : {}) });
	}
	if (candidates.length > MAX_FINDINGS) for (const candidate of candidates.slice(MAX_FINDINGS)) rejected.push(reject(candidate, `finding count exceeds ${MAX_FINDINGS}`));
	return { status: "parsed", candidates: accepted, rejected, rawCandidateCount: candidates.length };
}

export function findingPersistenceKey(finding) {
	return JSON.stringify([finding.title, finding.conclusion, finding.evidence]);
}

export function eligibleAuditFindings(auditResult, verification) {
	const parsed = auditResult?.status === "parsed" ? auditResult : parseAuditResult(auditResult);
	if (verification?.status !== "completed" && verification?.status !== "passed") return { ...parsed, eligible: [], eligibility: "verification_not_passed" };
	return { ...parsed, eligible: parsed.candidates, eligibility: "verified" };
}
