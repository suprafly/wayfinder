codex-plugin-build:
	node scripts/build-codex-plugin.mjs

codex-plugin-validate:
	node scripts/validate-codex-plugin.mjs

codex-plugin-install: codex-plugin-validate
	node scripts/install-codex-plugin.mjs

codex-plugin-uninstall:
	node scripts/uninstall-codex-plugin.mjs
