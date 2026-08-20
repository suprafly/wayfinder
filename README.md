# Wayfinder

![Wayfinder — deterministic BRFX and Sextant control plane](docs/assets/wayfinder-banner-2026-08-18-1403.png)

Wayfinder is a pluggable engineering control plane for deterministic work context, architectural governance, agent execution, verification, and evidence.

The current reference stack is:

- Work context: BRFX
- Architecture context: Sextant
- Agent execution: Pi with Qwen

Codex is available through the separate native Wayfinder Codex plugin described below; it is not hosted by Wayfinder or routed through Pi.

## Native Codex plugin

Build and install the local plugin into the personal Codex marketplace:

```sh
just codex-plugin-install
```

Start a normal Codex session in a BRFX repository, then explicitly invoke a skill:

```text
$wayfinder-audit inspect the current architecture
$wayfinder-implement add the focused regression test
$wayfinder-adr investigate whether this boundary needs an ADR
$wayfinder-amend clarify the active Work Item
```

Codex remains the agent host. The plugin supplies skills and a local stdio MCP server; Wayfinder supplies governed preparation, settlement, BRFX/Sextant operations, exact ADR scope checks, findings, amendments, and verification. Start a new Codex thread after reinstalling an updated plugin. Use `just codex-plugin-validate` and `just codex-plugin-uninstall` for local iteration.

The first manual dogfood path is:

```sh
cd ~/projects/wayfinder
just codex-plugin-install

cd ~/projects/tiger_radio
codex
```

Then invoke `$wayfinder-audit` with the Tiger Radio audit intent. The skill prepares the governed task; Codex performs the investigation; `wayfinder_audit_settle` returns the final report to Wayfinder for findings and verification.

## Install

From a published npm package:

```sh
pi install npm:pi-brfx-sextant-control-plane
```

From a git repository during development:

```sh
pi install git:github.com/ORG/pi-brfx-sextant-control-plane
```

The package manifest exposes `extensions/` through Pi's supported `pi` package manifest. It does not install project-specific prompts or architecture configuration: each target repository owns its Sextant configuration and repository prompts, including `docs/prompts/implement.md` and `docs/prompts/audit.md`. `/adr` uses BRFX-owned ADR creation and Sextant orientation without requiring an `adr.md` prompt.

## Command hierarchy

`/work <intent>` is the BRFX primitive. It creates or restores a Work Item, preserves exact intent, persists the canonical identity, and never runs Sextant or enables repository mutation.

`/assemble <prompt-id>` is the Sextant primitive. It requires the active Work Item, orients the repository, and assembles the requested repository-owned prompt without creating a Work Item or enabling mutation.

`/implement <intent>` is the composed implementation workflow: Work Item → orientation → `implement` assembly → governed agent task → implementation mutation policy → Wayfinder verification.

`/audit <intent>` is the composed product-read-only workflow: Work Item → BRFX audit run provenance → orientation → `audit` assembly → governed Pi turn → existing `DURABLE_FINDINGS_JSON` handoff → authoritative harness verification → `/finding` through WorkContext → BRFX. The agent must not write the result, report files, findings, or BRFX paths. Repeated blocked mutations are bounded and circuit-broken. Only the WorkContext adapter may create BRFX control-plane findings after Wayfinder regains control. Zero findings is valid, and finding persistence remains separate from authoritative verification status.

`/finding <slug>\n<markdown>` records concise Markdown against the active or most recently completed canonical BRFX Work Item. It delegates to `brfx work finding`; Wayfinder does not choose the destination or local finding number and never writes under `docs/work/.../findings/` directly.

`/amend <slug>\n<markdown>` resolves the associated Work Item or the greatest canonical BRFX Work Item fallback, then delegates to `brfx work amend --format json`. BRFX owns amendment numbering and destination; Wayfinder never creates a replacement Work Item or writes `amendments/` directly.

Examples:

```text
/work investigate the existing behavior
/assemble audit
/implement add a focused regression test
/audit inspect the current architecture
/amend clarify the existing Work Item after BRFX amendment support is available
```

## Flow and contracts

BRFX-governed repositories are recognized from a valid repository-owned `project.yml`. Wayfinder records that governance context, uses BRFX for Work Items, runs, findings, and amendments, and invokes `brfx validate --root <repo> --format json` after durable control-plane persistence. Validation results remain distinct from product and architecture verification; pre-existing BRFX validation failures stay visible as evidence.

`/implement` preserves the command argument byte-for-byte in a temporary seed, invokes `brfx work new <deterministic-slug> --seed <temp> --root <repo> --format json`, and recovers the Work Item ID and canonical seed only from BRFX's `applied_changes` JSON. BRFX is the sole creator of Work Item files. Repeating an intent creates a new Work Item because the installed CLI has no locate command and `work new` creates a fresh ID for an existing slug.

It then discovers Sextant configuration using the supported repository conventions `architecture.yml`, `.sextant.yml`, and `config/architecture.yml`, in that order. It invokes `sextant explain --root <repo> [--config <discovered-config>] --format json` and searches the structured `concepts[]`, `architectures[]`, and `rule_details[]` inventory. Concepts (maximum 3), architectures (maximum 2), and direct rules (maximum 5) match by whole-token, case-insensitive normalized ID or title. Rules also permit conservative matching of non-stopword title tokens. Rule families (maximum 3) are derived generically only from coherent repository-declared alphabetic-prefix/numeric-suffix rule IDs, so an exact family token such as `SAP` can match without a Wayfinder alias; each family contributes at most 6 relevant rules to the governed projection. Matching is intentionally conservative lexical/structural orientation, not semantic or fuzzy inference: zero matches is valid, aliases are not invented, and deterministic ordering is used. Direct Concepts receive targeted Concept explanations; direct architectures receive targeted architecture explanations. Related context and family members are bounded and expanded only through declared Sextant structure. The harness retains raw Sextant results and supplies the governed model a bounded orientation projection containing Concepts, architectures, rules, families, relationships, and realization paths; projection truncation is deterministic and recorded. Models may request further Sextant explanation when the supplied evidence is insufficient.

The assembled repository prompt remains Sextant-owned: Wayfinder invokes `sextant prompt assemble implement` or `sextant prompt assemble audit` with the canonical seed and passes that output to Pi accompanied by the harness-owned orientation. The exact seed intent is preserved separately and is never truncated or rewritten.

After BRFX succeeds, the extension immediately persists the exact intent, fingerprint, Work Item ID, canonical directory, canonical seed path, workflow kind, prompt state, transition state, mutation policy, and `unresolved` status with `pi.appendEntry()`. A retry of the same unresolved workflow skips `brfx work new` and reuses the recorded Work Item. A successful workflow records `completed` as the most recently completed Work Item association while clearing the active workflow, allowing a later new invocation to create a new Work Item without making the completed item unreachable. Session restoration scans all Wayfinder state entries, recovers both concepts separately, migrates legacy completed entries in memory, and selects the greatest Work Item ULID as the latest completed association for `/amend`. If a new Pi session has no Wayfinder entries, `/amend` deterministically falls back to the greatest canonical `WRK-…` directory with a valid `seed.md` under the repository's `docs/work/`; this is a repository-owned BRFX lookup and never creates a Work Item. A conflicting workflow or intent while an unresolved workflow is active is rejected rather than creating a duplicate; start a new Pi session to explicitly abandon the old session's unresolved workflow.

Before the transition, Pi's supported same-name tool override gives Wayfinder's `write` and `edit` gate a permissive outer schema, so audit mutation policy can reject malformed and valid calls before the built-in tool schema or execution. `/implement` delegates to the captured built-in implementations after transition. The `tool_call` hook remains defense in depth and blocks common mutating bash commands. Arbitrary shell programs cannot be proven read-only from a command string, so the shell boundary remains conservative and heuristic; blocked tool evidence records a bounded safe target, policy, reason, timestamp, and repeat count.

Evidence is persisted as a non-model custom session entry, without storing the assembled prompt body: exact intent and fingerprint, repository inventory, direct/related Concept selection and reasons, targeted Concept command/results, architecture membership, bounded projection and truncation state, Work Item ID, canonical seed path, prompt/transition state, gate state, and failures. Compatible successful orientation is reused on retry/restoration; a different exact intent cannot reuse stale orientation.

The control-plane boundary is provider-neutral: exact intent → work context → architecture context → governed task → agent adapter → verification → evidence/completion. BRFX, Sextant, and Pi are reference adapters assembled by `src/composition-root.js`; core workflow contracts do not contain Pi objects or process-command syntax. A future local-first escalation can reuse the same Work Item, exact seed, orientation, and evidence with a Codex or Claude Code adapter, but routing and escalation are not automatic.

For audits, Wayfinder records parse status, candidate counts, accepted/rejected candidates, verification state, blocked-write events, BRFX command results, and persisted finding keys as control-plane evidence. A restored audit reuses those keys, so a finding successfully recorded before a Pi restart is not created again. Finding creation failures remain visible and are never reported as persisted.

The audit handoff reuses the existing bounded `DURABLE_FINDINGS_JSON` convention. The model's prose remains transient; Wayfinder parses only concise durable candidates, and the model's self-check claims remain separate from authoritative verification. Missing or malformed handoffs remain unverified, while valid candidates remain independently reportable when verification fails or is unavailable.

## Harness-owned verification

After the governed model turn settles, Wayfinder Core invokes its provider-neutral `VerificationPort` through the composition root's real repository runner. The canonical repository-owned contract is JSON in `wayfinder.json` (or `.wayfinder.json`) under `verification.phases[]`; each phase has an ID, exact command/args, optional repository-relative `cwd`, `workflows`, and `required` flag. Wayfinder fingerprints the validated contract, filters phases by workflow, executes them outside the agent adapter, and persists configured metadata plus cwd, output, exit status, duration, and result. A phase is `PASS` only when its actual command exits successfully, `FAIL` when it fails, and `NOT_RUN` when it is absent or skipped. All required applicable phases passing produces `verified`; a required failure produces `verification_failed`; a required phase that does not run, no applicable phases, absent contract, or malformed contract never becomes `PASS`. Optional failures remain visible without invalidating an otherwise passing required set. Agent claims and self-checks are advisory until Wayfinder verification establishes the workflow result. The current repository runs analyzer/check, Sextant architecture check/audit, and diff checking for audits; broad tests remain implement-only. Audit verification is trusted control-plane execution, while the model mutation gate remains closed. Tiger Radio must adopt the same `wayfinder.json` contract; this package does not silently modify that checkout.

## Governed-workflow timing

Wayfinder records wall-clock timing for `/implement`, `/audit`, and `/amend` when it reaches its governed boundary. It records `started_at`, `completed_at` or `failed_at`, `elapsed_ms`, workflow kind, Work Item ID when available, and deterministic phase durations for work, Sextant orientation, prompt assembly, governed model turn, and total. Setup-only `/work` and `/assemble` remain unchanged and are not timed by default.

While a governed run is active, Pi's supported footer status API shows a compact status such as `Wayfinder · implement · 38s`, refreshed at most once per second. When Pi emits `agent_settled`, Wayfinder records the final duration and shows a concise result such as `Wayfinder · implement · 1m 13s`; setup failures include the elapsed failure duration. Active timing resumes from its persisted start timestamp after session restoration, completed timing remains in the completed Work Item state, and session shutdown clears the live timer without changing workflow state. Timing uses harness lifecycle timestamps only; it does not inspect model text or add per-tool UI noise.

## Manual Tiger Radio integration

After installing this generic package, in a Tiger Radio checkout:

1. Confirm `brfx`, `sextant`, and `pi` are on `PATH`.
2. Start Pi in the Tiger Radio repository and confirm its repository-owned Sextant config is available (currently `config/architecture.yml`) and `docs/prompts/implement.md` exists.
3. Run `/implement <small bounded task>` such as `/implement add a focused regression test for an existing behavior`.
4. Verify BRFX created one Work Item under `docs/work/WRK-…--implement-…/` and that its `seed.md` contains the exact command intent.
5. Verify the session evidence records successful BRFX creation, Sextant orientation, assembly, and transition, then shows mutation gate `open`.
6. Verify a deliberately attempted write/edit before setup is blocked in a controlled fresh session; after the governed prompt turn begins, verify the agent can make the requested bounded change.

Do not add Tiger Radio paths or semantics to this package.

Remaining scope: explicit Work Item selection for ambiguous future histories, stronger arbitrary-shell enforcement, and a true prompt-replacement primitive if Pi adds one. `/assemble` performs and persists orientation plus Sextant assembly but does not create a Work Item or start a governed model turn. `/audit` remains permanently read-only after transition, including its setup-failure path. `/adr` performs read-only architectural investigation, presents a bounded proposal, and requires `/adr approve` before invoking canonical BRFX ADR creation; `/adr reject` closes the proposal without creating an ADR.
