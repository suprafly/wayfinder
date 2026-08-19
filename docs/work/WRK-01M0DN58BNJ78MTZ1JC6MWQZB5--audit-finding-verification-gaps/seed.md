# Close the final Wayfinder `/audit` gaps

Finish only the two post-settlement gaps in Wayfinder's governed audit flow.
Compose `/finding` in the Wayfinder composition root and inject it into `/audit`
so durable, evidence-backed candidates are persisted through BRFX with the
establishing audit Run ID. Preserve the bounded `DURABLE_FINDINGS_JSON` handoff,
read-only mutation policy, BRFX Work Item/run lifecycle, and append-only BRFX
finding ownership. Do not persist full audit prose, write findings directly,
introduce a new audit artifact family, or modify any ADR without explicit human
approval.

Make the authoritative `VerificationPort` execute after agent settlement.
Use the existing repository-owned verification conventions when no explicit
contract is present; do not trust agent self-checks or infer verification from
transcript text. Required executed checks must pass for `verified`, required
failures produce `verification_failed`, and absent or non-runnable checks remain
`unverified`. Keep advisory checks distinguishable from required failures.

Add deterministic coverage for finding composition, zero/one/multiple durable
candidates, audit Run ID linkage, persistence failure, and post-settlement
verification execution. Run the required package, BRFX, Sextant, diff, and
Tiger Radio dogfood validations. Do not implement ChatGPT/OpenAI in this run.
