# Architectural decision investigation

Investigate the architectural intent using the supplied Sextant orientation, repository evidence, and existing ADR authority. Before proposing anything, identify whether existing ADRs already govern the concern, whether the request overlaps with or would supersede an ADR, or whether a Concept/architecture document or no ADR is the correct outcome.

This is a read-only investigation. Do not create, edit, or persist files. Do not choose an ADR number or path. Wayfinder owns the approval gate and BRFX owns canonical ADR persistence.

At the end, return the normal concise investigation report and exactly one bounded JSON proposal using this marker. Use one status from the listed values. Keep arrays concise and evidence-backed; do not include transcripts or generic praise.

ADR_PROPOSAL_JSON
{"status":"NEW_ADR_WARRANTED|EXISTING_ADR_GOVERNS|SPECIALIZE_EXISTING|SUPERSESSION_CANDIDATE|CONCEPT_OR_ARCHITECTURE_DOC_INSTEAD|NO_ADR_WARRANTED|INSUFFICIENT_EVIDENCE","title":"","decision_summary":"","context":"","existing_authority":[],"supersedes":[],"retains":[],"evidence":[],"consequences":"","alternatives":[],"open_questions":[]}

Explicit human approval is required before any ADR is created.
