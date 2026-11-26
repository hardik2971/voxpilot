import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', worker: 'src/worker.ts', migrate: 'src/db/migrate.ts', seed: 'src/db/seed/index.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  splitting: true,
  // Bundle the workspace package; keep real npm dependencies external.
  noExternal: ['@voxpilot/shared'],
});
