# Architectural decision investigation

The human has explicitly requested an ADR proposal. Investigate the architectural intent using the supplied Sextant orientation, repository evidence, and existing ADR authority. Before drafting it, identify whether existing ADRs already govern the concern, whether the request overlaps with or would supersede an ADR, or whether a Concept/architecture document or no ADR is the advisory relationship.

This is a read-only investigation. Do not create, edit, or persist files. Do not choose an ADR number or path. Wayfinder owns the approval gate and BRFX owns canonical ADR persistence.

Only claim what successfully inspected repository evidence establishes. A failed read, missing path, unavailable tool, or uninspected directory provides no positive evidence. Distinguish observed implementation evidence, existing architectural authority, inference, and uncertainty. When evidence is partial, say so. Do not use universal language such as "all", "always", "none", "every", or "throughout the repository" unless the supplied complete inventory or successful inspection establishes the complete relevant set. Do not invent paths. Paths marked [file] may be read directly; paths marked [directory] are navigation landmarks, not readable files. Do not call read on a directory or attempt unavailable capabilities.

At the end, return the normal concise investigation report followed by exactly one final JSON object. Do not prefix it with ADR_PROPOSAL_JSON or any other marker. Use the required `classification` values listed below. Keep arrays concise and evidence-backed; do not include transcripts or generic praise.

Required terminal form for every successful result:
{"classification":"<CLASSIFICATION>","reasoning":"<concise evidence-backed explanation>","title":"<title>","decision_summary":"<decision>","context":"<context>","consequences":"<consequences>","alternatives":["<alternative>"],"existing_authority":["<ADR authority>"],"supersedes":["<ADR or section>"],"retains":["<retained authority>"],"evidence":["<successfully inspected path>"],"open_questions":["<unresolved question>"]}

The exact result contract is raw JSON. `classification`, `reasoning`, `title`, `decision_summary`, `context`, and `consequences` MUST be non-empty strings. `alternatives`, `existing_authority`, `supersedes`, `retains`, `evidence`, and `open_questions` MUST be JSON arrays of strings. Use `[]` when there are genuinely no entries. Do not encode lists as newline-delimited strings, and do not omit malformed fields.

Allowed classifications: `NEW_ADR_WARRANTED`, `EXISTING_ADR_GOVERNS`, `SPECIALIZE_EXISTING`, `SUPERSESSION_CANDIDATE`, `CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD`, `NO_ADR_WARRANTED`, `INSUFFICIENT_EVIDENCE`.

Classification is advisory relationship metadata. It must not prevent the requested proposal. Do not invent novelty merely to justify it, and do not automatically claim supersession. Explicit human approval is required before any ADR is created.
