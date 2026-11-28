import './worklet-encoding.js';
import { AudioProcessor, initSync } from '../wasm/pkg/nodspice_solver.js';

class CircuitMonitor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    const { wasm, circuit, source, probes, bus } = processorOptions;
    this.memory = initSync({ module: wasm }).memory;
    this.solver = new AudioProcessor(circuit, source, probes, sampleRate);
    this.channels = probes.length;
    this.bus = this.previous = bus;
    this.frames = 0;
    this.scope = new Float32Array(1024);
    this.cursor = 0;
    this.peak = 0;
    this.nextScope = 0;
    this.port.onmessage = ({ data }) => {
      if (data.close) {
        this.solver?.free();
        this.solver = null;
      } else if (Number.isInteger(data.bus) && data.bus >= 0 && data.bus <= this.channels) {
        this.bus = data.bus;
      }
    };
    this.port.postMessage({ ready: true });
  }

  bindBuffers(frames) {
    this.frames = frames;
    this.input = new Float32Array(this.memory.buffer, this.solver.input_ptr(), frames);
    this.output = new Float32Array(
      this.memory.buffer,
      this.solver.output_ptr(),
      frames * this.channels,
    );
  }

  process(inputs, outputs) {
    if (!this.solver) return false;
    const src = inputs[0]?.[0],
      dst = outputs[0]?.[0];
    if (!src || !dst) return true;
    try {
      const n = dst.length;
      if (n !== this.frames) {
        this.solver.prepare_quantum(n);
        this.bindBuffers(n);
      }
      if (this.input.buffer !== this.memory.buffer) this.bindBuffers(n);
      this.input.set(src);
      this.solver.process_quantum();
      // Nonlinear solves may grow memory and invalidate the typed array views.
      if (this.output.buffer !== this.memory.buffer) this.bindBuffers(n);
      const wet = this.output,
        bus = this.bus,
        prev = this.previous;
      for (let i = 0; i < n; i++) {
        let value = bus ? wet[(bus - 1) * n + i] : src[i];
        if (prev !== bus) {
          const before = prev ? wet[(prev - 1) * n + i] : src[i];
          value = before + ((value - before) * (i + 1)) / n;
        }
        dst[i] = value;
        this.scope[this.cursor] = value;
        this.cursor = (this.cursor + 1) % this.scope.length;
        this.peak = Math.max(this.peak, Math.abs(value));
      }
      this.previous = bus;
      if (currentFrame >= this.nextScope) {
        this.port.postMessage({
          scope: this.scope,
          cursor: this.cursor,
          peak: this.peak,
          frames: n,
        });
        this.peak = 0;
        this.nextScope = currentFrame + sampleRate / 12;
      }
      return true;
    } catch (error) {
      dst.fill(0);
      this.port.postMessage({ error: String(error) });
      this.solver.free();
      this.solver = null;
      return false;
    }
  }
}
registerProcessor('nodespice-circuit-monitor', CircuitMonitor);
