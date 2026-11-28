import { audioProcessor } from '../solver';
import type { SolverCircuitInput } from '../domain/types';

export type AudioJob = {
  input: SolverCircuitInput;
  source: string;
  probes: string[];
  rate: number;
  samples?: Float32Array;
  live?: boolean;
};
self.onmessage = async ({ data }: { data: AudioJob }) => {
  let processor;
  try {
    processor = await audioProcessor(data.input, data.source, data.probes, data.rate);
    if (data.live) {
      const live = processor;
      processor = undefined;
      self.onmessage = ({ data: block }: { data: Float32Array }) => {
        try {
          const output = live.process(block);
          self.postMessage({ block, output }, { transfer: [block.buffer, output.buffer] });
        } catch (error) {
          self.postMessage({ error: String(error) });
        }
      };
      self.postMessage({ ready: true });
      return;
    }
    if (!data.samples) throw new Error('Missing audio clip');
    const samples = data.samples;
    const result = data.probes.map(() => new Float32Array(samples.length));
    let last = 0;
    for (let off = 0; off < samples.length; off += 2048) {
      const block = samples.subarray(off, off + 2048);
      const rendered = processor.process(block);
      for (let i = 0; i < result.length; i++)
        result[i].set(rendered.subarray(i * block.length, (i + 1) * block.length), off);
      if (performance.now() - last > 150) {
        self.postMessage({ progress: off / samples.length });
        last = performance.now();
      }
    }
    self.postMessage({ result }, { transfer: result.map((x) => x.buffer) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  } finally {
    processor?.free();
  }
};
