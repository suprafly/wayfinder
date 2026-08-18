# BRFX/Sextant Pi control plane

Reusable Pi package for deterministic BRFX Work Item and Sextant prompt workflows.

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

## Command hierarchy

`/work <intent>` is the BRFX primitive. It creates or restores a Work Item, preserves exact intent, persists the canonical identity, and never runs Sextant or enables repository mutation.

`/assemble <prompt-id>` is the Sextant primitive. It requires the active Work Item, orients the repository, and assembles the requested repository-owned prompt without creating a Work Item or enabling mutation.

`/implement <intent>` is the composed implementation workflow: Work Item → orientation → `implement` assembly → governed Pi turn → implementation mutation policy.

`/audit <intent>` is the composed read-only workflow: Work Item → orientation → `audit` assembly → governed Pi turn. Its mutation policy remains closed after transition.

`/amend <intent>` resolves the Work Item associated with the active workflow or most recently completed workflow, then falls back to the greatest canonical BRFX Work Item ULID under the current repository's `docs/work/` when a new Pi session has no Wayfinder entries. It then enters the BRFX amendment boundary. The installed BRFX CLI currently exposes `work new`, `work finding`, and `work run`, but no supported amendment operation, so this command reports that capability gap without creating or modifying amendment files. It does not create a Work Item.

Examples:

```text
/work investigate the existing behavior
/assemble audit
/implement add a focused regression test
/audit inspect the current architecture
/amend clarify the existing Work Item after BRFX amendment support is available
```

## Flow and contracts

`/implement` preserves the command argument byte-for-byte in a temporary seed, invokes `brfx work new <deterministic-slug> --seed <temp> --root <repo> --format json`, and recovers the Work Item ID and canonical seed only from BRFX's `applied_changes` JSON. BRFX is the sole creator of Work Item files. Repeating an intent creates a new Work Item because the installed CLI has no locate command and `work new` creates a fresh ID for an existing slug.

It then discovers Sextant configuration using the supported repository conventions `architecture.yml`, `.sextant.yml`, and `config/architecture.yml`, in that order. It invokes `sextant explain --root <repo> [--config <discovered-config>] --format json`, followed by `sextant prompt assemble implement --seed <canonical-seed> --root <repo> [--config <discovered-config>]`. No project path is hard-coded. Both BRFX and Sextant run through Pi's public `pi.exec(command, args, { cwd, signal })` API. Pi returns stdout, stderr, exit code, and cancellation state, which are retained for evidence and failure reporting. Assembly stdout is passed to Pi using `pi.sendUserMessage(prompt, { deliverAs: "followUp", expandPromptTemplates: false })`, which always starts the next agent turn. The gate opens only after that call succeeds.

After BRFX succeeds, the extension immediately persists the exact intent, fingerprint, Work Item ID, canonical directory, canonical seed path, workflow kind, prompt state, transition state, mutation policy, and `unresolved` status with `pi.appendEntry()`. A retry of the same unresolved workflow skips `brfx work new` and reuses the recorded Work Item. A successful workflow records `completed` as the most recently completed Work Item association while clearing the active workflow, allowing a later new invocation to create a new Work Item without making the completed item unreachable. Session restoration scans all Wayfinder state entries, recovers both concepts separately, migrates legacy completed entries in memory, and selects the greatest Work Item ULID as the latest completed association for `/amend`. If a new Pi session has no Wayfinder entries, `/amend` deterministically falls back to the greatest canonical `WRK-…` directory with a valid `seed.md` under the repository's `docs/work/`; this is a repository-owned BRFX lookup and never creates a Work Item. A conflicting workflow or intent while an unresolved workflow is active is rejected rather than creating a duplicate; start a new Pi session to explicitly abandon the old session's unresolved workflow.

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

Remaining scope: supported BRFX amendment lifecycle, explicit Work Item selection for ambiguous future histories, stronger arbitrary-shell enforcement, and a true prompt-replacement primitive if Pi adds one.
