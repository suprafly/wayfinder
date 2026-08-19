import { createHash } from "node:crypto";
import { classifyRepositoryPath } from "./repository-context.js";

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
const MAX_ITEMS = 12;
const MAX_TEXT = 12000;
const ADR_TEXT_FIELDS = ["reasoning", "title", "decision_summary", "context", "consequences"];
const ADR_ARRAY_FIELDS = ["alternatives", "existing_authority", "supersedes", "retains", "evidence", "open_questions"];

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
	validateAdrProposal(raw);
	const classification = raw.classification;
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
	return proposal;
}

export function validateAdrProposal(raw) {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("ADR proposal must be an object");
	if (raw.classification === undefined) throw new Error('ADR result is missing required field "classification"');
	if (typeof raw.classification !== "string" || !ADR_PROPOSAL_STATUSES.includes(raw.classification)) throw new Error(`ADR proposal has unsupported classification: ${raw.classification}`);
	if (raw.reasoning === undefined) throw new Error('ADR result is missing required field "reasoning"');
	if (raw.title === undefined || raw.decision_summary === undefined) throw new Error("An ADR proposal requires title and decision_summary");
	for (const field of ADR_TEXT_FIELDS) {
		if (typeof raw[field] !== "string") throw new Error(`ADR proposal field "${field}" must be a non-empty string; received ${describeType(raw[field])}`);
		if (!raw[field].trim()) throw new Error(`ADR proposal field "${field}" must be a non-empty string`);
	}
	for (const field of ADR_ARRAY_FIELDS) {
		if (!Array.isArray(raw[field])) throw new Error(`ADR proposal field "${field}" must be an array; received ${describeType(raw[field])}`);
		if (raw[field].some((item) => typeof item !== "string" || !item.trim())) throw new Error(`ADR proposal field "${field}" must contain only non-empty strings`);
	}
	return true;
}

function describeType(value) {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	return typeof value;
}

function text(value) { return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : ""; }
function list(value) { return Array.isArray(value) ? value.filter((item) => typeof item === "string").map((item) => item.trim().slice(0, MAX_TEXT)).filter(Boolean).slice(0, MAX_ITEMS) : []; }

export function formatAdrProposal(proposal) {
	return formatAdrProposalWithOptions(proposal);
}

export function formatAdrProposalWithOptions(proposal, options = {}) {
	return [
		`ADR proposal classification: ${proposal.classification}`,
		`Reasoning: ${proposal.reasoning}`,
		proposal.title ? `Title: ${proposal.title}` : undefined,
		proposal.decision_summary ? `Decision: ${proposal.decision_summary}` : undefined,
		proposal.context ? `Context: ${proposal.context}` : undefined,
		proposal.existing_authority.length ? `Existing authority:\n${proposal.existing_authority.map((item) => `- ${item}`).join("\n")}` : "Existing authority: none identified",
		proposal.supersedes.length ? `Would supersede:\n${proposal.supersedes.map((item) => `- ${item}`).join("\n")}` : "Would supersede: none",
		proposal.retains.length ? `Retains:\n${proposal.retains.map((item) => `- ${item}`).join("\n")}` : undefined,
		proposal.alternatives.length ? `Alternatives considered:\n${proposal.alternatives.map((item) => `- ${item}`).join("\n")}` : "Alternatives considered: none stated",
		proposal.evidence.length ? `Evidence:\n${proposal.evidence.map((item) => `- ${item}`).join("\n")}` : undefined,
		proposal.consequences ? `Consequences: ${proposal.consequences}` : undefined,
		proposal.open_questions.length ? `Open questions:\n${proposal.open_questions.map((item) => `- ${item}`).join("\n")}` : "Open questions: none",
		...(options.evidenceWarnings?.length ? [`Evidence warnings:\n${options.evidenceWarnings.map((item) => `- ${item}`).join("\n")}`] : []),
		"Explicit approval is required before any ADR is created.",
	].filter(Boolean).join("\n\n");
}

export function deriveAdrEvidenceWarnings(proposal, repositoryContext) {
	if (!proposal || !repositoryContext) return [];
	const universal = Object.values(proposal).filter((value) => typeof value === "string").some((value) => /\b(?:all|every|none|always|throughout the repository|no exceptions)\b/i.test(value));
	if (!universal) return [];
	const evidence = new Set(proposal.evidence);
	const trees = repositoryContext.relevantTrees ?? [];
	const partialTrees = trees.filter((tree) => tree.manifest === "partial" && [...evidence].some((path) => path === tree.path || path.startsWith(`${tree.path}/`)));
	const completeTrees = trees.filter((tree) => tree.manifest === "complete" && [...evidence].some((path) => path === tree.path || path.startsWith(`${tree.path}/`)));
	const completeCoverage = completeTrees.length > 0 && completeTrees.every((tree) => (tree.entries ?? []).filter((entry) => entry.type === "file").every((entry) => evidence.has(`${tree.path}/${entry.name}`)));
	if (partialTrees.length) return [`Proposal uses repository-wide language, but the relevant ${partialTrees.map((tree) => `${tree.path}/ inventory`).join(", ")} ${partialTrees.length === 1 ? "is" : "are"} partial.`];
	if (!completeCoverage) return ["Proposal uses repository-wide language, but the cited evidence does not establish a complete relevant repository inventory."];
	return [];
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
			return { proposal, proposalFingerprint: proposalFingerprint(proposal), evidenceWarnings: deriveAdrEvidenceWarnings(proposal, workItem?.repositoryContext), workItemId: workItem?.workItemId };
		},
		async persistApproved(workItem, proposal) {
			if (!proposal || !ADR_PROPOSAL_STATUSES.includes(proposal.classification)) throw new Error(`ADR classification ${proposal?.classification} is not persistable`);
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
