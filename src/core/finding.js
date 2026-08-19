import { assertPort, PORT_NAMES } from "./ports.js";

export function slugifyFindingTitle(value) {
	const slug = String(value ?? "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 120)
		.replace(/-+$/g, "");
	if (!slug) throw new Error("finding requires a non-empty slug");
	return slug;
}

export function createFindingWorkflow({ workContext }) {
	assertPort(workContext, ["recordFinding"], PORT_NAMES.WORK_CONTEXT);
	return {
		name: "finding",
		async execute(workItem, input) {
			if (!workItem?.workItemId) throw new Error("finding persistence requires an existing Work Item");
			if (!input?.markdown || typeof input.markdown !== "string") throw new Error("finding persistence requires Markdown content");
			const slug = input.slug ?? slugifyFindingTitle(input.title);
			if (typeof slug !== "string" || slug.trim().length === 0) throw new Error("finding requires a non-empty slug");
			return workContext.recordFinding(workItem, { ...input, slug, markdown: input.markdown });
		},
	};
}
