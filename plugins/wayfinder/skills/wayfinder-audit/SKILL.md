---
name: wayfinder-audit
description: Run a governed, read-only Wayfinder audit with BRFX findings and verification.
---

# Wayfinder audit

Use this skill when the user asks to audit repository behavior or architecture and wants findings governed by Wayfinder.

1. Call `wayfinder_audit_prepare` with the exact user intent and current repository root.
2. Treat the returned governing prompt, Sextant orientation, repository context, and read-only mutation policy as authoritative.
3. Investigate with Codex's native read/search tools only. Do not write findings, reports, Work Items, or BRFX paths.
4. Submit the final bounded report to `wayfinder_audit_settle` using the returned `run_id`.

Wayfinder owns extraction, durability filtering, deduplication, BRFX persistence, and verification. Do not call BRFX or Sextant directly for this workflow.

Wayfinder MCP tools are mandatory. If `wayfinder_audit_prepare` or `wayfinder_audit_settle` is unavailable, stop and report that the Wayfinder MCP surface is unavailable. Do not fall back to direct `brfx` or `sextant` commands, Wayfinder source or Node modules, manual BRFX records, or reimplementing the workflow.
