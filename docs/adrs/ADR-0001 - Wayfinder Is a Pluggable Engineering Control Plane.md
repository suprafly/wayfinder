---
type: adr
id: ADR-0001
date: 2026-08-18
project: wayfinder
status: accepted
tags: [architecture, control-plane, adapters]
related: []
supersedes:
superseded_by:
---

# ADR-0001 - Wayfinder Is a Pluggable Engineering Control Plane

## Context

Wayfinder began as a Pi extension integrating BRFX and Sextant for local Qwen
execution. Dogfooding established that deterministic work lifecycle,
architectural orientation, mutation policy, verification, and durable evidence
belong in the harness, while agent models should focus on judgment and
implementation. Local-first execution is valuable, and future cloud
escalation should reuse the same durable engineering context rather than
restart work.

The current BRFX + Sextant + Pi/Qwen stack is therefore a reference
implementation, not Wayfinder's architectural identity. Directly coupling
workflow semantics to those process APIs would make future execution or
upstream-context integrations duplicate control-plane behavior.

## Decision

Wayfinder is a pluggable engineering control plane. Its core workflow
semantics are independent of concrete work-context systems,
architecture-context systems, verification mechanisms, evidence stores, model
providers, and agent harnesses.

External systems integrate through explicit ports and adapters:

- BRFX is the reference `WorkContextPort` adapter.
- Sextant is the reference `ArchitectureContextPort` adapter.
- Pi is the reference `AgentExecutionPort` adapter.
- Verification and evidence remain Wayfinder-owned core services with
  provider-neutral result/state shapes.

Agent adapters receive an already-governed task. They do not own Work Item
creation, exact intent capture, architectural orientation, prompt assembly,
mutation authority, verification semantics, durable evidence, or escalation
policy. The governed task contains the workflow kind, repository root, Work
Item identity, exact intent, canonical seed, governing prompt, orientation,
mutation policy, verification policy, and relevant evidence references without
Pi-specific objects.

The composition root assembles Wayfinder Core with the BRFX, Sextant, and Pi
reference adapters. Pi remains the only concrete execution adapter for this
decision. The core is routing-ready but does not add automatic routing or new
agent CLI commands.

## Consequences

### Positive

- Local and future cloud agents can share one engineering workflow.
- Agent harnesses and upstream context providers can be replaced independently.
- BRFX and Sextant semantics remain reusable across execution backends.
- Verification remains authoritative and consistent outside agent adapters.
- Local-first/cloud-escalation can reuse the same Work Item, seed, orientation,
  and evidence.
- Provider-specific mechanics stay isolated behind translation boundaries.

### Costs

- Wayfinder owns explicit adapter contracts and translation layers.
- Agent capabilities require negotiation rather than assuming Pi features.
- Provider-specific evidence remains partially heterogeneous.
- Some Pi-specific code must remain at the composition/integration boundary.

## Non-goals

This ADR does not require:

- immediate support for arbitrary work-management systems;
- replacing BRFX or Sextant;
- Codex or Claude Code adapters;
- automatic model routing or escalation;
- a universal lowest-common-denominator agent API.

## Options considered

### Keep Pi, BRFX, and Sextant as the architecture

Rejected. This would make the reference stack the durable identity of
Wayfinder and require future providers to duplicate workflow semantics.

### Introduce a universal agent abstraction

Rejected. Wayfinder needs only a small lifecycle and capability boundary. It
should not normalize every internal concept of Pi, Codex, or Claude Code.

### Establish narrow ports with reference adapters

Accepted. This proves pluggability while preserving the working Pi/Qwen path
and leaving future provider behavior to future adapters.

## Notes

The intended future escalation path is: exact intent → BRFX/Sextant → governed
task → Pi local attempt → same Work Item and evidence → a future Codex or
Claude Code adapter → Wayfinder verification. Automatic escalation is not
implemented by this ADR.
