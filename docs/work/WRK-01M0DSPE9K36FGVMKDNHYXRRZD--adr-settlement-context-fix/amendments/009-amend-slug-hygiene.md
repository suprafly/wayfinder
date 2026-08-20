# Amend slug hygiene

The `/amend` boundary now derives a bounded deterministic BRFX-safe slug from the human amendment label or intent. Unsupported punctuation, Unicode punctuation, whitespace, and repeated separators become single hyphens; results are lowercase ASCII kebab-case, capped at the existing 120-character convention, with `amendment` as the deterministic fallback. Amendment Markdown remains unchanged apart from the existing generated-file newline normalization.
