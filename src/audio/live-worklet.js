import './worklet-encoding.js';
import { AudioProcessor, initSync } from '../wasm/pkg/nodspice_solver.js';

// Each model keeps its own capacitor history and views into WASM memory.
class MonitorModel {
  constructor(memory, { circuit, source, probes, bus }) {
    this.memory = memory;
    this.solver = new AudioProcessor(circuit, source, probes, sampleRate);
    this.channels = probes.length;
    this.bus = this.previous = Math.min(bus, this.channels);
    this.frames = 0;
  }

  bindBuffers(n) {
    this.frames = n;
    this.input = new Float32Array(this.memory.buffer, this.solver.input_ptr(), n);
    this.output = new Float32Array(this.memory.buffer, this.solver.output_ptr(), n * this.channels);
  }

  render(src, dst) {
    const n = dst.length;
    if (n !== this.frames) {
      this.solver.prepare_quantum(n);
      this.bindBuffers(n);
    }
    if (this.input.buffer !== this.memory.buffer) this.bindBuffers(n);
    this.input.set(src);
    this.solver.process_quantum();
    if (this.output.buffer !== this.memory.buffer) this.bindBuffers(n);
    const bus = this.bus,
      prev = this.previous,
      wet = this.output;
    for (let i = 0; i < n; i++) {
      const value = bus ? wet[(bus - 1) * n + i] : src[i];
      if (prev === bus) dst[i] = value;
      else {
        const before = prev ? wet[(prev - 1) * n + i] : src[i];
        dst[i] = before + ((value - before) * (i + 1)) / n;
      }
    }
    this.previous = bus;
  }
  free() {
    this.solver.free();
  }
}

class CircuitMonitor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.memory = initSync({ module: processorOptions.wasm }).memory;
    this.model = new MonitorModel(this.memory, processorOptions);
    this.old = null;
    this.fadeFrames = Math.ceil(sampleRate * 0.008);
    this.scope = new Float32Array(1024);
    this.cursor = this.peak = this.nextScope = 0;
    this.port.onmessage = ({ data }) => {
      if (data.close) {
        this.old?.free();
        this.old = null;
        this.model?.free();
        this.model = null;
      } else if (data.patch && this.model) {
        try {
          const next = new MonitorModel(this.memory, data.patch);
          next.solver.inherit_phases(this.model.solver);
          this.old?.free();
          this.old = this.model;
          this.model = next;
          this.fadePosition = 0;
          this.revision = data.revision;
        } catch (error) {
          this.port.postMessage({ patchError: String(error), revision: data.revision });
        }
      } else if (
        this.model &&
        Number.isInteger(data.bus) &&
        data.bus >= 0 &&
        data.bus <= this.model.channels
      ) {
        this.model.bus = data.bus;
      }
    };
    this.port.postMessage({ ready: true });
  }

  process(inputs, outputs) {
    if (!this.model) return false;
    const src = inputs[0]?.[0],
      dst = outputs[0]?.[0];
    if (!src || !dst) return true;
    try {
      if (this.old) {
        if (this.tail?.length !== dst.length) this.tail = new Float32Array(dst.length);
        this.old.render(src, this.tail);
        try {
          this.model.render(src, dst);
          for (let i = 0; i < dst.length; i++) {
            const blend = Math.min(1, ++this.fadePosition / this.fadeFrames);
            dst[i] = this.tail[i] + (dst[i] - this.tail[i]) * blend;
          }
          if (this.fadePosition >= this.fadeFrames) {
            this.old.free();
            this.old = null;
            this.port.postMessage({ applied: true, revision: this.revision });
          }
        } catch (error) {
          this.model.free();
          this.model = this.old;
          this.old = null;
          dst.set(this.tail);
          this.port.postMessage({ patchError: String(error), revision: this.revision });
        }
      } else this.model.render(src, dst);
      for (const value of dst) {
        this.scope[this.cursor] = value;
        this.cursor = (this.cursor + 1) % this.scope.length;
        this.peak = Math.max(this.peak, Math.abs(value));
      }
      if (currentFrame >= this.nextScope) {
        this.port.postMessage({
          scope: this.scope,
          cursor: this.cursor,
          peak: this.peak,
          frames: dst.length,
        });
        this.peak = 0;
        this.nextScope = currentFrame + sampleRate / 12;
      }
      return true;
    } catch (error) {
      dst.fill(0);
      this.port.postMessage({ error: String(error) });
      this.model.free();
      this.model = null;
      this.old?.free();
      this.old = null;
      return false;
    }
  }
}
registerProcessor('nodespice-circuit-monitor', CircuitMonitor);
