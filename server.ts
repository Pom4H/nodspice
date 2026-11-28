import index from './index.html';

async function audioBundle(entry: string) {
  const result = await Bun.build({entrypoints:[entry], target:'browser'});
  return result.success ? new Response(result.outputs[0], {headers:{'Content-Type':'text/javascript'}}) : new Response(result.logs.join('\n'),{status:500});
}

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  development: {
    hmr: true,
    console: true,
  },
  routes: {
    '/strat-loop.mp3': () => new Response(Bun.file('./public/strat-loop.mp3')),
    '/live-worklet.js': () => audioBundle('./src/audio/live-worklet.js'),
    '/audio-worker.js': () => audioBundle('./src/audio/worker.ts'),
    '/nodspice_solver_bg.wasm': () => new Response(Bun.file('./src/wasm/pkg/nodspice_solver_bg.wasm')),
    '/api/health': () =>
      Response.json({
        ok: true,
        runtime: `bun ${Bun.version}`,
        service: 'nodspice',
      }),
    '/*': index,
  },
});

console.log(`nodspice dev server: ${server.url}`);
