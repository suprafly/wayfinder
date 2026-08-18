# Reuse unresolved BRFX Work Items across `/implement` retries

Wayfinder's `/implement` extension must not create a second BRFX Work Item when retrying the same unresolved setup in the same Pi session.

Materialize this seed, assemble it with Sextant using Wayfinder's repository configuration, and treat the assembled output as governing. Do not create or modify an ADR without explicit human approval.

Persist the created Work Item ID and canonical seed path in extension/session state immediately after successful BRFX creation. Reuse that Work Item for subsequent setup retries with the same intent in the same Pi session. Create a new Work Item only for a genuinely new `/implement` invocation after the previous workflow has completed or been explicitly abandoned.

Keep the existing exact-intent, BRFX, Sextant, governing-transition, evidence, and fail-closed mutation-gate behavior. Do not change the public command surface beyond `/implement`. Do not manually construct Work Item artifacts.

Add deterministic tests for persistence immediately after BRFX success, same-intent retry reuse after BRFX/orientation/assembly/transition failure, no duplicate BRFX invocation, completed-workflow new invocation behavior, conflicting unresolved intent behavior, session-state restoration, and existing gate/evidence behavior.
