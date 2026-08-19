# Architectural decision investigation

Investigate the architectural intent using the supplied Sextant orientation, repository evidence, and existing ADR authority. Before proposing anything, identify whether existing ADRs already govern the concern, whether the request overlaps with or would supersede an ADR, or whether a Concept/architecture document or no ADR is the correct outcome.

This is a read-only investigation. Do not create, edit, or persist files. Do not choose an ADR number or path. Wayfinder owns the approval gate and BRFX owns canonical ADR persistence.

At the end, return the normal concise investigation report followed by exactly one final JSON object. Do not prefix it with ADR_PROPOSAL_JSON or any other marker. Use the required `classification` values listed below. Keep arrays concise and evidence-backed; do not include transcripts or generic praise.

Required terminal form:
{"classification":"<CLASSIFICATION>","reasoning":"<concise evidence-backed explanation>"}

For ADR-worthy classifications, include the additional semantic proposal fields specified below: `title`, `decision_summary`, `context`, `existing_authority`, `supersedes`, `retains`, `evidence`, `consequences`, `alternatives`, and `open_questions`.

Allowed classifications: `NEW_ADR_WARRANTED`, `EXISTING_ADR_GOVERNS`, `SPECIALIZE_EXISTING`, `SUPERSESSION_CANDIDATE`, `CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD`, `NO_ADR_WARRANTED`, `INSUFFICIENT_EVIDENCE`.

Explicit human approval is required before any ADR is created.
