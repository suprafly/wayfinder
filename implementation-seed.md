# BRFX/Sextant Pi Extension

Build a reusable Pi extension that integrates BRFX Work Items and Sextant as a deterministic engineering control plane for local coding agents.

This is not a Tiger Radio-specific feature.

The target is a standalone reusable package/extension that can be installed into Pi and used across BRFX/Sextant-managed repositories.

## Governing workflow

1. Materialize this seed as a real file.
2. Run `sextant prompt assemble` against that seed in the implementation repository.
3. Treat the assembled output as the governing implementation prompt.
4. Inspect the actual Pi extension APIs, BRFX CLI, and Sextant CLI before designing interfaces.
5. Do not guess CLI syntax or Pi APIs.
6. Do not create or modify an ADR without explicit human approval.

## Goal

Implement a Pi command:

    /implement <human intent>

that deterministically performs:

    human intent
      ↓
    BRFX Work Item
      ↓
    canonical Work Item seed
      ↓
    Sextant architectural orientation
      ↓
    Sextant implement prompt assembly
      ↓
    governing prompt transition
      ↓
    coding agent execution

The model must not be responsible for remembering or approximating the BRFX/Sextant workflow.

The harness owns procedure.
The model owns judgment.

## Requirements

Implement only `/implement`, with exact intent capture, BRFX CLI ownership, Sextant discovery/orientation/assembly, a fail-closed mutation gate, project-neutral behavior, observability, deterministic mocked tests, package/install documentation, and a manual Tiger Radio integration procedure. Do not add other commands or create/modify ADRs.
