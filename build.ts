import { cp, mkdir, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });

const result = await Bun.build({
  entrypoints: ['./index.html'],
  outdir: './dist',
  minify: true,
  sourcemap: 'linked',
  target: 'browser',
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const worker = await Bun.build({entrypoints: ['./src/audio/worker.ts'], outdir: './dist', naming:'audio-worker.js', target:'browser', minify:true});
if (!worker.success) throw new Error(worker.logs.join('\n'));

await Promise.all([
  cp('src/audio/live-worklet.js','dist/live-worklet.js'),
  cp('public/favicon.svg', 'dist/favicon.svg'),
  cp('src/wasm/pkg/nodspice_solver_bg.wasm', 'dist/nodspice_solver_bg.wasm'),
]);

for (const output of result.outputs) {
  console.log(`${output.path}  ${(output.size / 1024).toFixed(1)} KB`);
}
