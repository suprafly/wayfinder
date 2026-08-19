import { createHash } from "node:crypto";

export const ADR_PROPOSAL_MARKER = "ADR_PROPOSAL_JSON";
export const ADR_PROPOSAL_STATUSES = Object.freeze([
	"NEW_ADR_WARRANTED",
	"EXISTING_ADR_GOVERNS",
	"SPECIALIZE_EXISTING",
	"SUPERSESSION_CANDIDATE",
	"CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD",
	"NO_ADR_WARRANTED",
	"INSUFFICIENT_EVIDENCE",
]);
export const ADR_APPROVAL_CLASSIFICATIONS = Object.freeze(["NEW_ADR_WARRANTED", "SPECIALIZE_EXISTING", "SUPERSESSION_CANDIDATE"]);

const MAX_ITEMS = 12;
const MAX_TEXT = 12000;

export function proposalFingerprint(proposal) {
	return createHash("sha256").update(JSON.stringify(proposal)).digest("hex").slice(0, 24);
}

export function parseAdrProposal(value) {
	const text = typeof value === "string" ? value : value?.assistant_text ?? "";
	const searchText = text.includes(ADR_PROPOSAL_MARKER) ? text.slice(text.indexOf(ADR_PROPOSAL_MARKER) + ADR_PROPOSAL_MARKER.length) : text;
	const candidates = boundedJsonObjects(searchText);
	if (candidates.length === 0) throw new Error("ADR result was not valid JSON");
	if (candidates.length > 1) throw new Error("ADR result was ambiguous: multiple JSON objects were found");
	const raw = candidates[0];
	return normalizeAdrProposal(raw);
}

function boundedJsonObjects(text) {
	const objects = [];
	for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
		let depth = 0;
		let inString = false;
		let escaped = false;
		for (let index = start; index < text.length; index += 1) {
			const character = text[index];
			if (inString) {
				if (escaped) escaped = false;
				else if (character === "\\") escaped = true;
				else if (character === '"') inString = false;
				continue;
			}
			if (character === '"') { inString = true; continue; }
			if (character === "{") depth += 1;
			if (character === "}" && --depth === 0) {
				try { objects.push({ start, end: index + 1, value: JSON.parse(text.slice(start, index + 1)) }); } catch {}
				break;
			}
		}
	}
	return objects
		.filter((candidate, index, all) => !all.some((other, otherIndex) => otherIndex !== index && other.start <= candidate.start && other.end >= candidate.end && (other.start < candidate.start || other.end > candidate.end)))
		.map((candidate) => candidate.value);
}

export function normalizeAdrProposal(raw) {
	if (!raw || typeof raw !== "object") throw new Error("ADR proposal must be an object");
	const classification = raw.classification;
	if (classification === undefined) throw new Error('ADR result is missing required field "classification"');
	if (!ADR_PROPOSAL_STATUSES.includes(classification)) throw new Error(`ADR proposal has unsupported classification: ${classification}`);
	const proposal = {
		classification,
		reasoning: text(raw.reasoning),
		title: text(raw.title),
		decision_summary: text(raw.decision_summary),
		context: text(raw.context),
		existing_authority: list(raw.existing_authority),
		supersedes: list(raw.supersedes),
		retains: list(raw.retains),
		evidence: list(raw.evidence),
		consequences: text(raw.consequences),
		alternatives: list(raw.alternatives),
		open_questions: list(raw.open_questions),
	};
	if (!proposal.reasoning) throw new Error('ADR result is missing required field "reasoning"');
	if (ADR_APPROVAL_CLASSIFICATIONS.includes(proposal.classification) && (!proposal.title || !proposal.decision_summary)) throw new Error("An ADR-creating proposal requires title and decision_summary");
	return proposal;
}

function text(value) { return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : ""; }
function list(value) { return Array.isArray(value) ? value.filter((item) => typeof item === "string").map((item) => item.trim().slice(0, MAX_TEXT)).filter(Boolean).slice(0, MAX_ITEMS) : []; }

export function formatAdrProposal(proposal) {
	return [
		`ADR proposal classification: ${proposal.classification}`,
		`Reasoning: ${proposal.reasoning}`,
		proposal.title ? `Title: ${proposal.title}` : undefined,
		proposal.decision_summary ? `Decision: ${proposal.decision_summary}` : undefined,
		proposal.existing_authority.length ? `Existing authority:\n${proposal.existing_authority.map((item) => `- ${item}`).join("\n")}` : "Existing authority: none identified",
		proposal.supersedes.length ? `Would supersede:\n${proposal.supersedes.map((item) => `- ${item}`).join("\n")}` : "Would supersede: none",
		proposal.retains.length ? `Retains:\n${proposal.retains.map((item) => `- ${item}`).join("\n")}` : undefined,
		proposal.evidence.length ? `Evidence:\n${proposal.evidence.map((item) => `- ${item}`).join("\n")}` : undefined,
		proposal.consequences ? `Consequences: ${proposal.consequences}` : undefined,
		...(ADR_APPROVAL_CLASSIFICATIONS.includes(proposal.classification) ? ["Explicit approval is required before any ADR is created."] : []),
	].filter(Boolean).join("\n\n");
}

export function createAdrProposalWorkflow({ workContext, adrPersistence }) {
	return {
		name: "adr",
		async discover(repositoryRoot) {
			if (typeof workContext.listAdrs !== "function") return [];
			return workContext.listAdrs(repositoryRoot);
		},
		async complete(workItem, assistantText) {
			const proposal = parseAdrProposal(assistantText);
			return { proposal, proposalFingerprint: proposalFingerprint(proposal), approvalEligible: ADR_APPROVAL_CLASSIFICATIONS.includes(proposal.classification), workItemId: workItem?.workItemId };
		},
		async persistApproved(workItem, proposal) {
			if (!ADR_APPROVAL_CLASSIFICATIONS.includes(proposal.classification)) throw new Error(`ADR classification ${proposal.classification} is not persistable`);
			if (typeof adrPersistence !== "function") throw new Error("canonical BRFX ADR persistence is unavailable");
			return adrPersistence(workItem, proposal);
		},
		async readAdr(workItem, adrPath) {
			if (typeof workContext.readAdr !== "function") throw new Error("canonical BRFX ADR reading is unavailable");
			return workContext.readAdr(workItem, adrPath);
		},
		async indexAdrs(workItem) {
			if (typeof workContext.indexAdrs !== "function") throw new Error("canonical BRFX ADR indexing is unavailable");
			return workContext.indexAdrs(workItem);
		},
	};
}
