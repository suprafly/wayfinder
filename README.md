# BRFX/Sextant Pi control plane

Reusable Pi package for entering a deterministic BRFX Work Item → Sextant orientation → Sextant implementation-prompt workflow with `/implement <human intent>`.

## Install

From a published npm package:

```sh
pi install npm:pi-brfx-sextant-control-plane
```

From a git repository during development:

```sh
pi install git:github.com/ORG/pi-brfx-sextant-control-plane
```

The package manifest exposes `extensions/` through Pi's supported `pi` package manifest. It does not install project-specific prompts or architecture configuration: each target repository owns its Sextant configuration and `docs/prompts/implement.md`.

## Flow and contracts

`/implement` preserves the command argument byte-for-byte in a temporary seed, invokes `brfx work new <deterministic-slug> --seed <temp> --root <repo> --format json`, and recovers the Work Item ID and canonical seed only from BRFX's `applied_changes` JSON. BRFX is the sole creator of Work Item files. Repeating an intent creates a new Work Item because the installed CLI has no locate command and `work new` creates a fresh ID for an existing slug.

It then discovers Sextant configuration using the supported repository conventions `architecture.yml`, `.sextant.yml`, and `config/architecture.yml`, in that order. It invokes `sextant explain --root <repo> [--config <discovered-config>] --format json`, followed by `sextant prompt assemble implement --seed <canonical-seed> --root <repo> [--config <discovered-config>]`. No project path is hard-coded. Both BRFX and Sextant run through Pi's public `pi.exec(command, args, { cwd, signal })` API. Pi returns stdout, stderr, exit code, and cancellation state, which are retained for evidence and failure reporting. Assembly stdout is passed to Pi using `pi.sendUserMessage(prompt, { deliverAs: "followUp", expandPromptTemplates: false })`, which always starts the next agent turn. The gate opens only after that call succeeds.

After BRFX succeeds, the extension immediately persists the exact intent, Work Item ID, canonical seed path, and `unresolved` status with `pi.appendEntry()`. A retry of that exact intent in the same session skips `brfx work new` and reuses the recorded Work Item. A successful governing transition records `completed`, allowing a later new `/implement` intent to create a new Work Item. A different intent while an unresolved workflow is active is rejected rather than creating a duplicate; start a new Pi session to explicitly abandon the old session's unresolved workflow.

Before the transition, Pi's `tool_call` hook blocks `write`, `edit`, and common mutating bash commands. Arbitrary shell programs cannot be proven read-only from a command string, so the boundary is conservative but necessarily heuristic for bash; this limitation is recorded in control-plane evidence and does not weaken the built-in write/edit block.

Evidence is persisted as a non-model custom session entry, without storing the assembled prompt body: exact intent, command/result summaries, Work Item ID, canonical seed path, transition state, gate state, and failures.

## Manual Tiger Radio integration

After installing this generic package, in a Tiger Radio checkout:

1. Confirm `brfx`, `sextant`, and `pi` are on `PATH`.
2. Start Pi in the Tiger Radio repository and confirm its repository-owned Sextant config is available (currently `config/architecture.yml`) and `docs/prompts/implement.md` exists.
3. Run `/implement <small bounded task>` such as `/implement add a focused regression test for an existing behavior`.
4. Verify BRFX created one Work Item under `docs/work/WRK-…--implement-…/` and that its `seed.md` contains the exact command intent.
5. Verify the session evidence records successful BRFX creation, Sextant orientation, assembly, and transition, then shows mutation gate `open`.
6. Verify a deliberately attempted write/edit before setup is blocked in a controlled fresh session; after the governed prompt turn begins, verify the agent can make the requested bounded change.

Do not add Tiger Radio paths or semantics to this package.

Remaining scope: `/investigate`, `/amend`, richer Work Item lookup, stronger arbitrary-shell enforcement, and a true prompt-replacement primitive if Pi adds one.
