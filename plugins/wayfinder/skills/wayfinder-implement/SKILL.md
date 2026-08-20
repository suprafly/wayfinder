---
name: wayfinder-implement
description: Execute a governed implementation through Wayfinder while Codex remains the editing host.
---

# Wayfinder implementation

Use this skill for repository changes that should be tracked and verified by Wayfinder.

1. Call `wayfinder_implement_prepare` with the exact intent and current repository root.
2. Follow the returned governing prompt, orientation, repository context, and mutation policy.
3. Make the requested changes with Codex native tools. Do not create BRFX Work Items, runs, or verification artifacts manually.
4. Call `wayfinder_implement_settle` with the returned `run_id` after the implementation is complete.

Wayfinder owns Work Item provenance, verification, and control-plane evidence. Do not bypass the MCP workflow with direct BRFX/Sextant commands.
