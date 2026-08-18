# Fix Wayfinder Pi extension process execution

Fix the Wayfinder Pi extension runtime failure:

    TypeError: ctx.exec is not a function

The failure occurs when `/implement` begins setup. The mutation gate correctly remains closed.

Materialize this seed, assemble it with Sextant using Wayfinder's repository configuration, and treat the assembled prompt as governing. Do not create or modify an ADR without explicit human approval.

Inspect the installed/current Pi extension API and Wayfinder implementation. Determine the supported public mechanism for executing external processes from a Pi extension command, including `pi.exec` if available, public execution helpers, command-handler context responsibilities, cwd handling, stdout/stderr/exit-code semantics, cancellation, and timeout behavior. Do not guess or use private implementation paths.

Replace invalid `ctx.exec` usage so `/implement <intent>` executes BRFX and Sextant from the active repository cwd while preserving exact intent, canonical artifact ownership, evidence, fail-closed behavior, project neutrality, and the mutation gate.

Add regression coverage proving `/implement` does not depend on `ctx.exec`, BRFX and Sextant use the supported Pi execution mechanism with the correct cwd, non-zero exits keep mutation blocked, successful setup reaches the governing transition, and existing gate/evidence tests remain passing.

Run package tests/checks, BRFX validation, Sextant check/audit, and `git diff --check`. Report root cause, chosen API, process contract, gate behavior, validations, reinstall command, and Tiger Radio retest steps.
