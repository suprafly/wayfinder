---
name: wayfinder-amend
description: Record a deterministic append-only amendment through Wayfinder and BRFX.
---

# Wayfinder amendment

Use this skill when the user wants to clarify or amend an existing governed Work Item.

Call `wayfinder_amend` with the exact amendment intent, Markdown, and current repository root. Include `work_item_id` only when the target must be explicit.

This is deterministic control-plane work: no model settlement, no direct file creation, and no direct BRFX command sequence outside the MCP tool.
