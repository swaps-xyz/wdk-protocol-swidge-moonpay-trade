import { defineConfig } from 'tsup';

export default defineConfig({
  treeshake: true,
  splitting: false,
  entry: ['index.ts', 'bare.ts'],
  format: ['esm'], // ESM-only per WDK module requirement
  outExtension: () => ({ js: '.mjs' }), // emit .mjs to match package.json main/exports
  dts: false, // declarations generated separately by tsc
  minify: false, // consumers bundle and minify; keep source readable
  clean: true,
  external: ['@tetherto/wdk-wallet', 'bare-node-runtime'],
});
