import { defineConfig } from 'tsup';

export default defineConfig({
	entry: ['src/cli/index.ts'],
	splitting: false,
	sourcemap: true,
	clean: true,
	dts: false,
	treeshake: true,
	format: ['cjs'],
	banner: {
		js: '#!/usr/bin/env node',
	},
});
