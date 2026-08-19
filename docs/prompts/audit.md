# Audit task

You are auditing a repository task under the repository's BRFX/Sextant control plane.

Repository root: {{repository_root}}
Architecture configuration: {{architecture_config}}

The following exact seed/task intent is authoritative. Preserve it without rewriting or expanding its scope:

## Seed

{{seed}}

## Procedure

Use the harness-provided architectural orientation first. Consume its Concepts, architectures, rules, and rule families before beginning read-only source exploration from supplied realization paths and ownership boundaries. Treat supplied rules as architectural constraints and inspect canonical owners before broad repository search. Do not repeat deterministic vocabulary discovery or invent Concept, architecture, or rule IDs. Inspect repository source, configuration, documentation, and retained command/evidence read-only. Use existing Sextant evidence; request additional read-only Sextant explanations only when the supplied orientation is insufficient.

Distinguish facts directly supported by repository or Sextant evidence from inference. Identify relevant ownership boundaries, architecture compliance concerns, duplication, policy gaps, and the specific audit concerns requested by the seed. Report supporting paths and evidence for each finding. Report uncertainty and limitations explicitly. Separate pre-existing findings from task-specific findings where applicable.

Wayfinder owns configured repository verification after the governed audit turn. Treat the structured harness verification results as authoritative; do not claim a check passed unless it is present as `PASS`, do not upgrade `NOT_RUN`, and do not hide failures or advisories.

Do not edit, write, delete, rename, format, generate, or otherwise mutate repository files. Do not run mutating commands. Do not perform opportunistic cleanup. Do not create, modify, or supersede an ADR without explicit human approval. Do not create a Work Item; the control plane owns that lifecycle.

Repository mutation remains forbidden throughout this audit. Do not write an audit report or finding file, learn BRFX paths, or search `docs/work/` for a persistence route. After any blocked write/edit, do not try another filename or format; complete the audit response instead. Include a bounded `DURABLE_FINDINGS_JSON` section in the final response using the existing handoff convention:

`DURABLE_FINDINGS_JSON`
`[{"title":"...","conclusion":"...","evidence":["path/to/file"],"durable":true}]`

Use an empty JSON array when there is nothing worth preserving. Include only genuinely durable conclusions with repository-relative evidence paths. Do not include commands, destination paths, persistence instructions, transcripts, or reasoning in this section. Wayfinder independently verifies the repository and invokes the reusable BRFX finding capability after your response.

## Final report

Conclude with a concise report containing:

- executive summary;
- architectural orientation used;
- Concepts consulted;
- source and evidence inspected;
- findings with supporting paths/evidence;
- ownership or architecture concerns;
- pre-existing versus task-specific findings;
- uncertainty and limitations;
- confirmation that no files were changed.
