# Make `/audit` finding persistence harness-owned

Finish the remaining Wayfinder audit finding path. During governed audits the
agent may investigate, reason, report, and propose bounded durable conclusions,
but it must not receive repository mutation capabilities or persist findings.
Wayfinder must extract settled durable candidates and invoke the composed
FindingWorkflow; BRFX must allocate canonical finding paths and numbers.

Use the existing bounded structured finding result when present and support the
settled audit findings section without persisting full prose, generic praise,
temporary hypotheses, or transcripts. Preserve Work Item and audit Run ID
provenance, independent `/finding`, BRFX ownership, and no additional model turn
for persistence or verification. Keep authoritative VerificationPort execution
separate from agent self-checks and preserve the existing repository
verification discovery.

Do not implement ChatGPT/OpenAI. Do not modify, create, amend, or supersede any
ADR. Add focused regression coverage for audit tool capabilities, settled
candidate extraction, FindingWorkflow composition, run linkage, no persistence
turn, and the no-write thrash path. Run package, BRFX, Sextant, diff, and Tiger
Radio validations.
