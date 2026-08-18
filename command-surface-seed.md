# Wayfinder BRFX/Sextant command surface

Extend Wayfinder's Pi control plane with explicit `/work`, `/assemble`, `/implement`, `/audit`, and `/amend` commands while preserving the existing `/implement` workflow, persisted Work Item retry state, governed prompt transition, mutation gate, evidence, and public `pi.exec` use.

Materialize this seed, assemble it with Wayfinder's Sextant implementation prompt, and treat the assembled output as governing. Do not create, amend, or supersede an ADR without explicit human approval.

BRFX owns durable Work Item state. Sextant owns orientation and prompt assembly. Wayfinder owns orchestration, workflow state, mutation policy, retries, and governed Pi transitions.

Implement reusable internal primitives for Work Item establishment/restoration, Sextant orientation, prompt assembly, governed transition, mutation policy, and evidence. `/work` creates/reuses only BRFX state; `/assemble <prompt-id>` requires an active Work Item and never creates one; `/implement` composes work, orientation, assembly, transition, and implementation mutation policy; `/audit` composes the audit prompt and remains read-only; `/amend` must inspect and use a real BRFX amendment operation or fail clearly if the installed CLI does not provide one.

Persist workflow kind, exact intent identity, Work Item identity, prompt/assembly/transition state, mutation policy, retry/reuse decisions, and amendment state. Prevent conflicting workflows and policy leakage. Add deterministic no-model-inference tests for all command, retry, restoration, policy, failure, and BRFX capability-gap requirements. Update README and run package, BRFX, Sextant, and diff validations.
