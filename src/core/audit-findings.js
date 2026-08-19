export const AUDIT_FINDINGS_MARKER = "DURABLE_FINDINGS_JSON";
export const AUDIT_RESULT_OPEN = "<WAYFINDER_AUDIT_RESULT>";
export const AUDIT_RESULT_CLOSE = "</WAYFINDER_AUDIT_RESULT>";
export const AUDIT_RESULT_SCHEMA_VERSION = 1;
export const AUDIT_VERDICTS = Object.freeze(["PASS", "PASS_WITH_MINOR_CORRECTIONS", "ARCHITECTURAL_REDIRECTION_REQUIRED"]);
export const MAX_FINDINGS = 20;
export const MAX_TITLE_LENGTH = 200;
export const MAX_CONCLUSION_LENGTH = 1200;
export const MAX_SUMMARY_LENGTH = 2400;
export const MAX_LIMITATIONS = 12;
export const MAX_LIMITATION_LENGTH = 400;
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
	if (value && typeof value === "object" && (value.schema_version !== undefined || value.durable_findings !== undefined)) return validateAuditCompletion(value);
	if (value && typeof value === "object" && value.durableFindingCandidates !== undefined) return validateAuditResult(value);
	if (typeof source !== "string") return { status: "malformed", reason: "audit result did not contain text or a structured result", candidates: [], rawCandidateCount: 0 };
	const completion = parseAuditCompletion(source);
	if (completion.status !== "missing") return completion;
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

export function parseAuditCompletion(value) {
	const source = typeof value === "string" ? value : undefined;
	if (!source) return { status: "malformed", reason: "audit completion did not contain text", candidates: [], rawCandidateCount: 0 };
	const matches = [...source.matchAll(/<WAYFINDER_AUDIT_RESULT>([\s\S]*?)<\/WAYFINDER_AUDIT_RESULT>/g)];
	if (matches.length === 0) return { status: "missing", reason: "missing WAYFINDER_AUDIT_RESULT envelope", candidates: [], rawCandidateCount: 0 };
	if (matches.length !== 1) return { status: "malformed", reason: "audit response contains multiple WAYFINDER_AUDIT_RESULT envelopes", candidates: [], rawCandidateCount: 0 };
	if (source.slice(matches[0].index + matches[0][0].length).trim()) return { status: "malformed", reason: "WAYFINDER_AUDIT_RESULT envelope must be the final response section", candidates: [], rawCandidateCount: 0 };
	try { return validateAuditCompletion(JSON.parse(matches[0][1].trim())); } catch (error) { return { status: "malformed", reason: `invalid WAYFINDER_AUDIT_RESULT JSON: ${error.message}`, candidates: [], rawCandidateCount: 0 }; }
}

export function validateAuditCompletion(result) {
	if (!result || typeof result !== "object" || Array.isArray(result)) return { status: "malformed", reason: "audit completion must be a JSON object", candidates: [], rawCandidateCount: 0 };
	const allowed = new Set(["schema_version", "verdict", "summary", "durable_findings", "limitations"]);
	const unsupported = Object.keys(result).filter((key) => !allowed.has(key));
	if (unsupported.length) return { status: "malformed", reason: `audit completion has unsupported fields: ${unsupported.join(", ")}`, candidates: [], rawCandidateCount: 0 };
	if (result.schema_version !== AUDIT_RESULT_SCHEMA_VERSION) return { status: "malformed", reason: `unsupported audit completion schema version: ${result.schema_version}`, candidates: [], rawCandidateCount: 0 };
	if (!AUDIT_VERDICTS.includes(result.verdict)) return { status: "malformed", reason: "audit completion verdict is invalid", candidates: [], rawCandidateCount: 0 };
	if (typeof result.summary !== "string" || result.summary.trim().length === 0 || result.summary.length > MAX_SUMMARY_LENGTH) return { status: "malformed", reason: "audit completion summary is missing or exceeds the bound", candidates: [], rawCandidateCount: 0 };
	if (!Array.isArray(result.durable_findings) || result.durable_findings.length > MAX_FINDINGS) return { status: "malformed", reason: "durable_findings must be a bounded array", candidates: [], rawCandidateCount: 0 };
	if (!Array.isArray(result.limitations) || result.limitations.length > MAX_LIMITATIONS || result.limitations.some((item) => typeof item !== "string" || item.trim().length === 0 || item.length > MAX_LIMITATION_LENGTH)) return { status: "malformed", reason: "limitations must be a bounded string array", candidates: [], rawCandidateCount: 0 };
	const parsed = { schema_version: 1, verdict: result.verdict, summary: result.summary.trim(), durable_findings: [], limitations: result.limitations.map((item) => item.trim()) };
	const rejected = [];
	const seen = new Set();
	for (const candidate of result.durable_findings) {
		const finding = validateDurableFinding(candidate);
		if (!finding.accepted) { rejected.push(finding); continue; }
		const key = JSON.stringify([finding.value.title, finding.value.conclusion, finding.value.evidence]);
		if (seen.has(key)) { rejected.push(reject(candidate, "duplicate finding")); continue; }
		seen.add(key); parsed.durable_findings.push(finding.value);
	}
	return { status: "parsed", result: parsed, candidates: parsed.durable_findings, rejected, rawCandidateCount: result.durable_findings.length, verdict: parsed.verdict, summary: parsed.summary, limitations: parsed.limitations };
}

function validateDurableFinding(candidate) {
	if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return reject(candidate, "finding must be an object");
	const unsupported = Object.keys(candidate).filter((key) => !["title", "conclusion", "evidence", "durable", "severity", "category"].includes(key));
	if (unsupported.length) return reject(candidate, `finding has unsupported fields: ${unsupported.join(", ")}`);
	if (candidate.durable !== true) return reject(candidate, "finding must be explicitly durable");
	if (typeof candidate.title !== "string" || candidate.title.trim().length === 0 || candidate.title.length > MAX_TITLE_LENGTH) return reject(candidate, "title is missing or exceeds the bound");
	if (typeof candidate.conclusion !== "string" || candidate.conclusion.trim().length === 0 || candidate.conclusion.length > MAX_CONCLUSION_LENGTH) return reject(candidate, "conclusion is missing or exceeds the bound");
	const evidence = safeEvidence(candidate.evidence);
	if (!evidence || evidence.some(hasPathEscape)) return reject(candidate, "evidence must contain bounded repository-relative references");
	return { accepted: true, value: { title: candidate.title.trim(), conclusion: candidate.conclusion.trim(), evidence, durable: true, ...(typeof candidate.severity === "string" ? { severity: candidate.severity } : {}), ...(typeof candidate.category === "string" ? { category: candidate.category } : {}) } };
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
