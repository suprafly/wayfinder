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

Repository mutation remains forbidden throughout this audit. If a durable conclusion is warranted, propose it for Wayfinder rather than writing a file or learning a BRFX path. End the report with the exact marker `DURABLE_FINDINGS_JSON` followed by one strict JSON array. Each item must be an object with `title`, `conclusion`, and a non-empty `evidence` array of repository-relative paths. Include only concise, evidence-backed conclusions explicitly suitable for durable findings; omit transient hypotheses, uncertain items, generic PASS statements, and repeated summaries. Return `[]` when there are no durable findings. Do not retry blocked writes.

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
