export function normalizeGeneratedMarkdown(value) {
	if (typeof value !== "string" || value.length === 0) return value;
	const lines = value.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[ \t]+$/g, ""));
	while (lines.length > 1 && lines.at(-1) === "") lines.pop();
	return `${lines.join("\n")}\n`;
}

export function ensureFinalNewline(value) {
	if (typeof value !== "string" || value.length === 0) return value;
	return value.replace(/\r\n?/g, "\n").replace(/\n*$/, "") + "\n";
}
