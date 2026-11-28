// Collect microphone quanta without handing individual 128-frame messages to React.
class InputCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.offset = 0;
    this.pending = 0;
    this.port.onmessage = () => this.pending--;
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    let read = 0;
    while (read < input.length) {
      const take = Math.min(input.length - read, this.block.length - this.offset);
      this.block.set(input.subarray(read, read + take), this.offset);
      this.offset += take;
      read += take;
      if (this.offset === this.block.length) {
        if (this.pending >= 12) {
          this.port.postMessage({ overrun: true });
          return false;
        }
        this.port.postMessage(this.block, [this.block.buffer]);
        this.pending++;
        this.block = new Float32Array(1024);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('nodespice-audio-in', InputCapture);
