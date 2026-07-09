import { defineConfig } from 'tsup';

export default defineConfig({
  treeshake: true,
  splitting: false,
  entry: ['src/index.ts'],
  format: ['esm'], // ESM-only per WDK module requirement
  dts: false, // declarations generated separately by tsc
  minify: false, // consumers bundle and minify; keep source readable
  clean: true,
  external: ['@tetherto/wdk-wallet'],
});
