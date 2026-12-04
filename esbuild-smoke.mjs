import esbuild from 'esbuild';

// Bundles the real-Claude checks:
//   dist-smoke/smoke.js  provider smoke test (scripts/smoke-real.ts). Run: npm run smoke
//     (needs ANTHROPIC_API_KEY; on a restricted key/gateway set JIT_SMOKE_MODEL=claude-sonnet-4-6).
//   dist-smoke/repro.js  Solve hydration anchoring on vscode-demo (scripts/repro-hydrate.ts).
//     Run: JIT_CASES=scripts/hydrate-cases.json node dist-smoke/repro.js
await esbuild.build({
  entryPoints: { smoke: 'scripts/smoke-real.ts', repro: 'scripts/repro-hydrate.ts' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['@anthropic-ai/claude-agent-sdk'],
  outdir: 'dist-smoke',
  logLevel: 'error',
});
console.log('smoke bundled');
