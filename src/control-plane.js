import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export class ControlPlaneError extends Error {}

export async function discoverSextantConfig(cwd) {
	for (const relativePath of ["architecture.yml", ".sextant.yml", "config/architecture.yml"]) {
		try {
			await access(resolve(cwd, relativePath));
			return resolve(cwd, relativePath);
		} catch { /* Try the next supported repository convention. */ }
	}
	return undefined;
}

const output = (r) => [r.stdout, r.stderr].filter(Boolean).join("\n").trim();
const json = (r, label) => {
	if (r.code !== 0) throw new ControlPlaneError(`${label} failed (exit ${r.code}): ${output(r)}`);
	try { return JSON.parse(r.stdout); } catch { throw new ControlPlaneError(`${label} returned non-JSON output: ${output(r)}`); }
};

function workItem(value, cwd) {
	const change = (value.applied_changes ?? []).find((x) => typeof x.path === "string" && /^docs\/work\/WRK-[^/]+\/seed\.md$/.test(x.path));
	if (!change) throw new ControlPlaneError("BRFX output did not identify a canonical Work Item seed");
	const match = change.path.match(/^docs\/work\/(WRK-[^/]+)\/seed\.md$/);
	return { id: match[1], seedPath: resolve(cwd, change.path) };
}

export function isMutatingBash(command) {
	const s = command.replace(/\s+/g, " ").trim();
	if (/(^|\s)(rm|rmdir|mv|cp|install|mkdir|touch|chmod|chown|truncate|dd|tee)(\s|$)/.test(s)) return true;
	if (/(^|\s)(sed|perl)\s+[^\n]*(?:-i|--in-place)/.test(s)) return true;
	if (/(^|\s)git\s+(add|commit|merge|rebase|reset|checkout|switch|restore|clean|cherry-pick|apply|mv|rm|am|pull|push)(\s|$)/.test(s)) return true;
	if (/(^|[^<])>>?\s*[^&|;]+/.test(command) || /\b(?:>|\|)\s*tee\b/.test(command)) return true;
	return /(^|\s)(npm|pnpm|yarn|bun)\s+(install|add|remove|uninstall|update|link|publish)(\s|$)/.test(s);
}

export async function runImplementation(intent, cwd, runner, transitioner, onEvidence, options = {}) {
	if (intent.trim().length === 0) throw new ControlPlaneError("/implement requires human intent");
	if (options.existingWorkItem && options.existingWorkItem.intent !== intent) {
		throw new ControlPlaneError("An unresolved /implement workflow already exists in this Pi session; retry its exact intent or start a new session.");
	}
	const evidence = { intent, mutationGate: "closed" };
	onEvidence(evidence);
	let tempRoot;
	try {
		const sextantConfig = await discoverSextantConfig(cwd);
		let item;
		if (options.existingWorkItem) {
			item = { id: options.existingWorkItem.workItemId, seedPath: options.existingWorkItem.seedPath };
			evidence.brfx = { reused: true, command: [], result: null, workItemId: item.id, seedPath: item.seedPath };
		} else {
			tempRoot = await mkdtemp(join(tmpdir(), "pi-brfx-seed-"));
			const seed = join(tempRoot, "seed.md");
			await writeFile(seed, intent, "utf8");
			const slug = `implement-${createHash("sha256").update(intent).digest("hex").slice(0, 16)}`;
			const brfxArgs = ["work", "new", slug, "--seed", seed, "--root", cwd, "--format", "json"];
			const brfxResult = await runner.run("brfx", brfxArgs, cwd);
			item = workItem(json(brfxResult, "BRFX Work Item creation"), cwd);
			evidence.brfx = { command: ["brfx", ...brfxArgs], result: brfxResult, workItemId: item.id, seedPath: item.seedPath };
			options.onWorkItem?.({ intent, workItemId: item.id, seedPath: item.seedPath, status: "unresolved" });
		}
		onEvidence({ ...evidence });
		const orientationArgs = ["explain", "--root", cwd, ...(sextantConfig ? ["--config", sextantConfig] : []), "--format", "json"];
		const orientationResult = await runner.run("sextant", orientationArgs, cwd);
		json(orientationResult, "Sextant architectural orientation");
		evidence.orientation = { command: ["sextant", ...orientationArgs], result: orientationResult };
		onEvidence({ ...evidence });
		const assemblyArgs = ["prompt", "assemble", "implement", "--seed", item.seedPath, "--root", cwd, ...(sextantConfig ? ["--config", sextantConfig] : [])];
		const assemblyResult = await runner.run("sextant", assemblyArgs, cwd);
		if (assemblyResult.code !== 0) throw new ControlPlaneError(`Sextant prompt assembly failed (exit ${assemblyResult.code}): ${output(assemblyResult)}`);
		if (!assemblyResult.stdout) throw new ControlPlaneError("Sextant prompt assembly returned an empty prompt");
		evidence.assembly = { command: ["sextant", ...assemblyArgs], result: { ...assemblyResult, stdout: "[assembled prompt delivered to Pi]" }, promptPath: "stdout" };
		onEvidence({ ...evidence });
		await transitioner.sendUserMessage(assemblyResult.stdout, { deliverAs: "followUp", expandPromptTemplates: false });
		evidence.transition = "completed";
		evidence.mutationGate = "open";
		onEvidence({ ...evidence });
		return evidence;
	} catch (error) {
		evidence.failure = error instanceof Error ? error.message : String(error);
		onEvidence({ ...evidence });
		throw error;
	} finally {
		if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
	}
}
