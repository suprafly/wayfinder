# ADR proposal integrity and repository navigation hardening

## Discovered issue

Real Tiger Radio `/adr` dogfood reached the intended human approval gate, but the generated semantic proposal was not approval-ready. The model returned `alternatives` and `existing_authority` as newline-delimited strings; Wayfinder normalized those malformed values to empty arrays, hiding authority relied upon by the reasoning. The same run showed failed reads of guessed files and directories, an unavailable `execute` attempt, and an unsupported universal claim about all action implementations.

## Required resolution

Keep the human-intent ownership and approval semantics intact. Enforce the exact ADR semantic proposal contract before settlement, fail closed with field-specific type diagnostics, and never normalize malformed structured fields into empty values. Govern ADR investigation with an explicit raw JSON schema and evidence-bounded claim instructions. Materialize bounded, ranked repository topology with file/directory labels, child manifests, complete/partial status, and actual active capability guidance so the model navigates known landmarks instead of guessing paths or unavailable tools.

## Scope boundary

ADR investigation remains read-only. BRFX remains the owner of ADR identity, scaffold, metadata, and post-approval persistence. No Tiger Radio ADR is created by this amendment.
