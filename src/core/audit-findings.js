export const AUDIT_FINDINGS_MARKER = "DURABLE_FINDINGS_JSON";
export const MAX_FINDINGS = 20;
export const MAX_TITLE_LENGTH = 200;
export const MAX_CONCLUSION_LENGTH = 1200;
export const MAX_SUMMARY_LENGTH = 2400;
export const MAX_LIMITATIONS = 12;
export const MAX_LIMITATION_LENGTH = 400;
export const MAX_EVIDENCE = 12;
export const MAX_EVIDENCE_LENGTH = 300;

const AUDIT_REPORT_SECTIONS = new Map([
	["VERDICT", "VERDICT"], ["FINDINGS", "FINDINGS"], ["AUDIT FINDINGS", "FINDINGS"],
	["ARCHITECTURAL ALIGNMENT", "ARCHITECTURE_ASSESSMENT"], ["ARCHITECTURE ASSESSMENT", "ARCHITECTURE_ASSESSMENT"],
	["VALIDATION", "VALIDATION"], ["VALIDATION RESULTS", "VALIDATION"], ["ANALYSIS SUMMARY", "ANALYSIS_SUMMARY"],
	["FIRST-PATH SURVIVAL", "FIRST_PATH_SURVIVAL"], ["MINIMUM CORRECTIONS", "MINIMUM_CORRECTIONS"],
	["RECOMMENDATIONS", "RECOMMENDATIONS"], ["SUGGESTED GIT COMMIT MESSAGE", "SUGGESTED_COMMIT_MESSAGE"],
]);

function reject(candidate, reason) {
	return { candidate, accepted: false, reason };
}

function safeEvidence(value) {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_EVIDENCE) return undefined;
	if (value.some((item) => typeof item !== "string" || item.trim().length === 0 || item.length > MAX_EVIDENCE_LENGTH)) return undefined;
	return value.map((item) => item.trim());
}

function proseEvidence(source) {
	const values = [];
	for (const match of source.matchAll(/`([^`]+)`/g)) values.push(match[1]);
	for (const match of source.matchAll(/\b(?:src|tests|docs|config|extensions|lib|app|packages|scripts|\.github)\/[A-Za-z0-9_./@-]+/g)) values.push(match[0]);
	return [...new Set(values.map((value) => value.replace(/[),.;:]+$/, "")).filter((value) => value.includes("/") && !hasPathEscape(value)))].slice(0, MAX_EVIDENCE);
}

function durableSectionTitle(value) {
	const title = value.replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim();
	if (!title || /^(verdict|summary|recommendations?|validation|limitations?|commit message|architecture orientation)/i.test(title)) return undefined;
	if (!/(ownership|boundary|coverage|canonical|duplicate|parallel|semantic|architecture|contract|violation|test|behavior|separation|conforms?)/i.test(title)) return undefined;
	return title;
}

export function normalizeAuditSectionHeader(value) {
	const normalized = value.replace(/^\s*#{1,6}[ \t]+/, "").replace(/[ \t]*:[ \t]*$/, "").replace(/[ \t]+/g, " ").trim().toUpperCase();
	return AUDIT_REPORT_SECTIONS.get(normalized);
}

function isAuditReportSection(value) {
	return Boolean(normalizeAuditSectionHeader(value));
}

function isVerdictMetadata(value) {
	return /^(PASS(?: WITH MINOR CORRECTIONS)?|FAIL(?:ED)?|NOT RUN|NOT APPLICABLE|WARN(?:ING)?)$/i.test(value.trim());
}

function proseCandidate(section, report) {
	const title = section.title.replace(/^\s*\d+[.)][ \t]*/, "").split(/:\s*/, 1)[0].replace(/\s+/g, " ").trim();
	if (!title) return undefined;
	const inlineConclusion = section.title.includes(":") ? section.title.slice(section.title.indexOf(":") + 1).trim() : "";
	const rawBody = `${inlineConclusion} ${report.slice(section.start, section.end)}`.trim();
	const body = rawBody.split(/\r?\n/).filter((line) => !isVerdictMetadata(line)).join(" ").replace(/\s+/g, " ").trim();
	if (!body) return undefined;
	return { title, conclusion: body.slice(0, MAX_CONCLUSION_LENGTH), evidence: proseEvidence(rawBody), durable: true };
}

export function inspectProseAuditFindings(source) {
	const sections = [...source.matchAll(/^[ \t]*(?:#{1,6}[ \t]+)?[^\r\n]+?[ \t]*$/gm)]
		.map((match) => ({ index: match.index, length: match[0].length, identity: normalizeAuditSectionHeader(match[0]) }))
		.filter((section) => section.identity);
	const findings = sections.filter((section) => section.identity === "FINDINGS");
	if (!findings.length) return { findingsSectionFound: false, recognizedFindingsSections: 0, parsedCandidates: [], parsedCandidateCount: 0, deduplicatedCandidates: [], deduplicatedCandidateCount: 0, durableCandidates: [], durableCandidateCount: 0 };
	const parsedCandidates = [];
	for (const section of findings) {
		const nextBoundary = sections.find((candidate) => candidate.index > section.index);
		const reportStart = section.index + section.length;
		const reportEnd = nextBoundary?.index ?? source.length;
		const report = source.slice(reportStart, reportEnd);
		const headings = [...report.matchAll(/^#{2,6}[ \t]+([^\r\n]+?)[ \t]*$/gm)];
		const numbered = [...report.matchAll(/^[ \t]*\d+[.)][ \t]+([^\r\n]+?)[ \t]*$/gm)];
		const markers = numbered.length > 0 ? numbered : headings;
		parsedCandidates.push(...markers.map((marker, index) => proseCandidate({ title: marker[1], start: marker.index + marker[0].length, end: markers[index + 1]?.index ?? report.length }, report)).filter(Boolean));
	}
	const deduplicatedCandidates = [];
	const seen = new Set();
	for (const candidate of parsedCandidates) {
		const normalized = JSON.stringify([candidate.title.replace(/\s+/g, " ").trim().toLowerCase(), candidate.conclusion.replace(/\s+/g, " ").trim().toLowerCase(), candidate.evidence]);
		if (!seen.has(normalized)) { seen.add(normalized); deduplicatedCandidates.push(candidate); }
	}
	const durableCandidates = deduplicatedCandidates.filter((candidate) => durableSectionTitle(candidate.title) && candidate.evidence.length > 0).map((candidate) => ({ ...candidate, title: durableSectionTitle(candidate.title) }));
	return { findingsSectionFound: true, recognizedFindingsSections: findings.length, parsedCandidates, parsedCandidateCount: parsedCandidates.length, deduplicatedCandidates, deduplicatedCandidateCount: deduplicatedCandidates.length, durableCandidates, durableCandidateCount: durableCandidates.length };
}

export function extractProseAuditFindings(source) {
	return inspectProseAuditFindings(source).durableCandidates;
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
	if (marker < 0) {
		const inspected = inspectProseAuditFindings(source);
		if (inspected.findingsSectionFound) return { ...validateAuditResult({ durableFindingCandidates: inspected.durableCandidates }), ...inspected };
		return { status: "missing", reason: `missing ${AUDIT_FINDINGS_MARKER} section`, candidates: [], rawCandidateCount: 0 };
	}
	const body = source.slice(marker + AUDIT_FINDINGS_MARKER.length).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
	try {
		const parsed = JSON.parse(body);
		return validateAuditResult({ durableFindingCandidates: parsed });
	} catch (error) {
		return { status: "malformed", reason: `invalid durable findings JSON: ${error.message}`, candidates: [], rawCandidateCount: 0 };
	}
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
		accepted.push({ title: candidate.title.trim(), conclusion: candidate.conclusion.trim(), evidence, durable: true, ...(typeof candidate.severity === "string" ? { severity: candidate.severity } : {}), ...(typeof candidate.category === "string" ? { category: candidate.category } : {}) });
	}
	if (candidates.length > MAX_FINDINGS) for (const candidate of candidates.slice(MAX_FINDINGS)) rejected.push(reject(candidate, `finding count exceeds ${MAX_FINDINGS}`));
	return { status: "parsed", candidates: accepted, rejected, rawCandidateCount: candidates.length, parsedCandidateCount: candidates.length, deduplicatedCandidateCount: accepted.length + rejected.filter((entry) => entry.reason === "duplicate finding").length, durableCandidateCount: accepted.length };
}

export function findingPersistenceKey(finding) {
	return JSON.stringify([finding.title, finding.conclusion, finding.evidence]);
}

export function eligibleAuditFindings(auditResult, verification) {
	const parsed = auditResult?.status === "parsed" ? auditResult : parseAuditResult(auditResult);
	return { ...parsed, eligible: parsed.candidates, eligibility: verification?.status ?? "verification_not_run" };
}

export function findingMarkdown(finding) {
	const evidence = finding.evidence.map((path) => `- ${path}`).join("\n");
	return `# ${finding.title}\n\n## Finding\n\n${finding.conclusion}\n\n## Evidence\n\n${evidence}\n`;
}
