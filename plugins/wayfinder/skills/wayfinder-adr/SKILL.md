---
name: wayfinder-adr
description: Investigate and author ADRs through Wayfinder's human-approved BRFX lifecycle.
---

# Wayfinder ADR

1. Call `wayfinder_adr_prepare` with the exact architectural intent and current repository root.
2. Investigate read-only using the returned governing prompt and context. Do not choose an ADR number or path.
3. Submit exactly one complete semantic proposal to `wayfinder_adr_settle`.
4. Stop for human approval. Call `wayfinder_adr_approve` or `wayfinder_adr_reject`; never infer approval.
5. After approval, author only the returned BRFX-created `adr_path` with Codex native tools.
6. Call `wayfinder_adr_authoring_settle` to enforce exact-file scope, index, and validate the ADR.

Classification is advisory. BRFX owns ADR identity, path, scaffold, and indexing. Do not call BRFX or Sextant directly.

Wayfinder MCP tools are mandatory. If the required `wayfinder_*` tool is unavailable, stop and report that the Wayfinder MCP surface is unavailable. Do not fall back to direct `brfx` or `sextant` commands, Wayfinder source or Node modules, manual BRFX records, or reimplementing the workflow.
