import esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['scripts/eval-explain.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['@anthropic-ai/claude-agent-sdk'],
  outfile: 'dist-eval/eval.js',
  logLevel: 'error',
});
console.log('eval bundled');
