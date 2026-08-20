const AMENDMENT_SLUG_MAX_LENGTH = 120;
const AMENDMENT_SLUG_SOURCE_LENGTH = 160;

export function slugifyAmendmentIntent(value) {
	const source = String(value ?? "").normalize("NFKC").trim().slice(0, AMENDMENT_SLUG_SOURCE_LENGTH).toLowerCase();
	const slug = source
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, AMENDMENT_SLUG_MAX_LENGTH)
		.replace(/-+$/g, "");
	return slug || "amendment";
}

export { AMENDMENT_SLUG_MAX_LENGTH };
