# Final Wayfinder BRFX orchestration cleanup

Implement the final narrow Wayfinder BRFX orchestration cleanup after the latest `/audit` and `/amend` work.

Do not implement ChatGPT/OpenAI in this run. Do not modify, amend, supersede, or create any ADR without explicit human approval. Preserve the existing BRFX governance detection, canonical `/amend`, shared BRFX adapter, `/finding`, `/audit`, mutation blocking, authoritative verification, canonical `WRK-<ULID>` propagation, and Pi settlement behavior.

Prevent incidental orphan Work Items on `/audit` and `/implement` execution setup failure by resolving the execution adapter/provider and performing a small provider-neutral readiness preflight before creating an incidental Work Item. Preserve `/work` as persistence-only intent creation, and preserve provider-independent `/finding` and `/amend` persistence operations. Add regression coverage for the ordering and Work Item reuse behavior.

Migrate primary Work Item discovery and inspection to canonical BRFX APIs: `brfx work list --format json`, `brfx work inspect`, and `brfx work validate`. Preserve session-associated resolution and the greatest canonical ULID repository fallback only where compatibility requires it, deriving candidates from BRFX inventory rather than directory-name parsing. Keep Work Item identity separate from metadata/path and propagate only canonical `WRK-<26-character ULID>` IDs to BRFX mutation commands.

Extend the shared BRFX control-plane adapter narrowly for canonical lifecycle reads. Do not add Wayfinder-authored `work decide` or `work close` operations.

Capture the canonical run ID returned by `brfx work run` for `/audit`, retain it in governed execution state, and pass it as `--run RUN-ID` to every finding established by that run. Preserve unlinked independent `/finding` behavior when no run exists and preserve zero-finding audits.

Preserve the audit authority model, mutation enforcement, authoritative VerificationPort semantics, Sextant front-loading, transient audit responses, and the absence of `outcome.md` for a completed audit. Do not create or hide the existing failed-dogfood orphan Work Item `WRK-01M0DK5STT0BBNBYYRZ7MQCGC4`.

Use the known-good Pi/Qwen invocation for dogfood: `pi --provider ollama --model qwen3-coder:30b-32k --thinking off`, with the repository's established extension and skill loading mechanism. Run the real Tiger Radio `/audit` and `/amend` flows, inspect resulting Work Items through canonical BRFX APIs, and run the required package, check, diff, BRFX, and Sextant validations. Distinguish regressions from pre-existing failures.
