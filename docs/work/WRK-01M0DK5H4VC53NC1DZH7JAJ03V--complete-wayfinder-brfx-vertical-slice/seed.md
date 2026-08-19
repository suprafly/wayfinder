# Complete the Wayfinder BRFX vertical slice

Complete the provider-neutral Wayfinder BRFX vertical slice for first-class
`/finding`, canonical `/audit` findings and audit run provenance, and
canonical `/amend` through the newly available `brfx work amend` operation.

Wayfinder must detect valid BRFX repositories through repository-owned
`project.yml` context and consistently use BRFX Work Items, runs, findings,
and amendments. BRFX owns durable record placement, numbering, slug
normalization, append-only persistence, and conflict handling. Wayfinder owns
governed execution, mutation authority, orchestration, and post-agent
authoritative verification. Pi/Qwen remains the only execution adapter in
scope; do not implement an OpenAI/ChatGPT adapter.

`/finding` must resolve an existing Work Item and persist concise Markdown only
through `brfx work finding`, never by writing `findings/` directly or creating
a replacement Work Item. `/audit` must record `brfx work run --role audit`,
remain repository read-only, regain a usable settled result, verify through
`VerificationPort`, and persist zero or more durable conclusions through the
reusable finding capability. The full audit response remains transient and
normal completion must not create `outcome.md`.

`/amend` must resolve the existing associated Work Item or deterministic
greatest canonical Work Item fallback, then persist supplied amendment
Markdown only through `brfx work amend --format json`. It must never create a
replacement Work Item or manually write `amendments/`.

Preserve Sextant front-loaded orientation, provider-neutral ports, Pi
mutation enforcement, authoritative verification, existing `/work`,
`/assemble`, `/implement`, `/audit`, and `/amend` behavior, and the no-ADR
constraint. Add deterministic coverage for BRFX project governance, finding
and amendment persistence/failures, audit settlement and provenance, zero or
multiple findings, verification independence, bounded mutation handling, and
canonical BRFX validation. Dogfood both `/audit` and `/amend` through the
real Tiger Radio user-facing flow when Pi/Qwen credentials are available.
