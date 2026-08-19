# ADR terminal settlement and repository read boundary correction

## Discovered issue

Tiger Radio dogfood showed that a directory read could be guarded for one known path but fall through to the provider for another directory omitted from the bounded manifest, producing `EISDIR`. The same run showed ADR proposal parsing triggered during an intermediate assistant investigation message before the terminal result existed.

## Required resolution

Use one governed repository-read boundary for all read tool requests, including alternate provider request envelopes. Preserve complete-manifest absence rejection and partial-manifest uncertainty, while safely checking unknown in-repository paths for directories so real directories never reach the provider file reader.

Treat `agent_end` as the terminal Pi agent-loop boundary for ADR investigation. Intermediate `agent_settled` messages do not parse proposals. Terminal ADR settlement parses exactly once, retains stable runtime state, and still fails correctly for terminal malformed results.

## Scope boundary

No ADR lifecycle, semantic proposal contract, BRFX ownership, capability policy, audit behavior, or amend semantics were changed. No ADR was created.
