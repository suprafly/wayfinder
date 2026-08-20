codex-plugin-build:
	node scripts/build-codex-plugin.mjs

codex-plugin-validate:
	node scripts/validate-codex-plugin.mjs

codex-plugin-smoke:
	sh scripts/test-codex-plugin-wrapper.sh

codex-plugin-install: codex-plugin-validate
	node scripts/install-codex-plugin.mjs

codex-plugin-uninstall:
	node scripts/uninstall-codex-plugin.mjs
