# First-class Wayfinder finding capability

Implement the remaining Wayfinder vertical slice by adding a first-class
`/finding` capability and making `/audit` use it for durable conclusions.

Wayfinder must remain provider-neutral. BRFX owns durable Work Items, runs,
and findings; Wayfinder owns governed execution, mutation authority, result
handling, and orchestration. Do not redesign BRFX findings, invent a Wayfinder
finding artifact, add repository-specific logic, or create/amend/supersede an
ADR.

`/finding` must require an existing canonical BRFX Work Item, accept a finding
slug and concise evidence-backed Markdown, and persist only through the
existing BRFX `work finding` operation. BRFX must choose numbering and the
canonical destination. Missing Work Items and BRFX failures fail closed.
Wayfinder must never manually write under `docs/work/.../findings/`, create a
replacement Work Item, or grant the agent filesystem authority for persistence.

`/audit` remains read-only for the agent. After the agent settles, Wayfinder
must regain a usable execution result, run authoritative verification through
`VerificationPort`, derive zero or more durable conclusions, and invoke the
reusable finding capability through the Work Context port. Zero findings is a
valid successful result. Verification status remains independent of model
self-check claims and findings must not be discarded solely because unrelated
verification fails.

Preserve the existing bounded audit mutation circuit breaker, `/work`,
`/assemble`, `/implement`, and `/amend` behavior. Do not introduce a special
Wayfinder audit envelope, `wayfinder.json`, Tiger Radio-specific logic, or
provider-specific finding behavior. Preserve BRFX audit provenance through
`brfx work run WORK-ID --role audit --root .`; do not manually create run YAML
or use `outcome.md` as an audit report.

Add deterministic coverage for finding persistence through BRFX, Work Item
identity preservation, missing Work Items, BRFX failure, BRFX-owned numbering,
zero/one/multiple findings, blocked audit writes and bounded retries, settled
result capture, verification ordering, non-authoritative model claims, and the
absence of `outcome.md` during normal audit completion. Run the normal targeted
and broader validation where practical, `git diff --check`, and a real Tiger
Radio `/audit`; inspect its canonical Work Item artifacts and report any
remaining blocker.
