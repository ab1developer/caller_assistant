import { build } from 'esbuild';
await build({ entryPoints: ['desktop/mcp-host.mjs'], outfile: 'build/mcp-host.cjs', bundle: true,
  platform: 'node', target: 'node24', format: 'cjs' });
