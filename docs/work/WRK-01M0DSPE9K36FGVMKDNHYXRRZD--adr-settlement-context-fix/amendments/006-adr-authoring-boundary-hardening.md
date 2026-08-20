# ADR authoring boundary hardening

## Problem

ADR authoring could restore a Work Item from another repository or continue with a missing Work Item, creating a scaffold that failed later validation. ADR investigation also treated an assistant-turn completion as terminal settlement, so intermediate prose could be parsed as the final proposal.

## Change

Control-plane state retains repository identity and filters restored state by repository root. Detected BRFX Work Items are validated before ADR scaffold creation. ADR proposal parsing runs only at `agent_settled`, with exactly-once finalization and the latest assistant messages retained as terminal input. Generated Markdown passed through ADR authoring, findings, and amendments is normalized to remove trailing spaces and end with one newline.

## Verification

Deterministic tests cover terminal versus intermediate ADR turns, terminal malformed results, exact-once settlement, generated Markdown normalization, and existing audit/BRFX lifecycle behavior.
