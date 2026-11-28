import index from './index.html';

const server = Bun.serve({
  port: Number(process.env.PORT ?? 3000),
  development: {
    hmr: true,
    console: true,
  },
  routes: {
    '/live-worklet.js': () => new Response(Bun.file('./src/audio/live-worklet.js'),{headers:{'Content-Type':'text/javascript'}}),
    '/audio-worker.js': async () => {
      const result = await Bun.build({entrypoints:['./src/audio/worker.ts'],target:'browser'});
      return result.success ? new Response(result.outputs[0], {headers:{'Content-Type':'text/javascript'}}) : new Response(result.logs.join('\n'),{status:500});
    },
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
