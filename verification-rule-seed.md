# Wayfinder control-plane improvements

Implement two related Wayfinder control-plane improvements revealed by the Tiger Radio audit dogfood run:

1. Make repository-declared architectural rule matching deterministic, high-signal, conservative, explainable, and repository-agnostic. Exact rule IDs and derived rule-family tokens remain strong matches; generic single-token title overlap must not select unrelated rules. Preserve evidence for selected and rejected rules.
2. Make required repository verification harness-owned rather than model-reported. Add an explicit generic verification configuration mechanism, run configured read-only phases after governed work, persist exact command results and timing, keep audit read-only, fail verified completion when required verification fails, and provide structured results to the governed report without modifying the Sextant-assembled prompt.

Preserve existing Concept, architecture, rule-family, mutation-policy, timing, retry, restoration, and front-loaded orientation behavior. Do not modify Tiger Radio. Do not create, amend, or supersede an ADR without explicit human approval.
