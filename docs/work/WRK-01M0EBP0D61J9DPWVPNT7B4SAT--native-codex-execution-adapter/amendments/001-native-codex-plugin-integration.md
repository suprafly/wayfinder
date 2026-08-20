# Native Codex plugin integration

The earlier Wayfinder-to-Codex SDK execution path is superseded by a Codex-native plugin integration. Codex remains the outer agent host. Wayfinder is exposed through native skills and a bundled local stdio MCP server, with prepare/settle boundaries for audit, implementation, and ADR workflows plus deterministic amendment tooling. The SDK adapter, Codex harness selection, SDK dependency, and SDK fake tests are removed. Pi remains the existing separate host integration.
