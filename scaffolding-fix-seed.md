# Wayfinder BRFX scaffolding correction

Fix the remaining BRFX repository-scaffolding validation failure in Wayfinder.

Wayfinder contains a reusable Pi BRFX/Sextant control-plane package. The implementation passes package tests, syntax checks, Sextant checks/audit, and `git diff --check`.

BRFX validation reports missing standard BRFX documentation scaffolding in this new package repository.

## Required workflow

1. Materialize this seed as a real file.
2. Run `sextant prompt assemble` on this seed using Wayfinder's repository configuration.
3. Treat the assembled output as the governing implementation prompt.
4. Inspect the actual BRFX validation failure and repository structure.
5. Determine missing standard BRFX documentation scaffolding.
6. Use supported BRFX workflow/CLI to add or repair scaffolding where possible.
7. Do not manually approximate BRFX-owned generated structure if BRFX can materialize it.
8. Do not change Pi extension behavior except where genuinely required by scaffolding.
9. Do not create, amend, or supersede an ADR without explicit human approval.

## Goal and scope

Make Wayfinder a valid BRFX-managed repository and pass standard BRFX validation. Prefer the smallest repository-consistent scaffolding correction. Do not redesign Wayfinder, alter `/implement`, change BRFX/Sextant, add application-specific documentation, add speculative architecture, or weaken validation.

## Validation and report

Run BRFX validation, package tests/checks, Sextant check/audit, and `git diff --check`. Report the pre-fix failure, missing scaffolding, BRFX commands, changed files, post-fix results, bootstrap gaps, and a suggested commit message.
