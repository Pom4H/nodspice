export const RATE = 48000;
export const MAX_SECONDS = 30;
export type Clip = { name: string; samples: Float32Array; detail: string };

export function demoClip(): Clip {
  const samples = new Float32Array(RATE * 12);
  const bass = [55, 55, 65.406, 49, 55, 73.416, 65.406, 49];
  const lead = [330, 392, 494, 440, 392, 330, 294, 392];
  let seed = 1234,
    previous = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / RATE,
      beat = Math.floor(t * 2),
      b = t % 0.5,
      e = t % 0.25,
      note = Math.floor(t * 4);
    const tau = 2 * Math.PI;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    const kick =
      0.48 * Math.exp(-b * 15) * Math.sin(tau * (46 * b + 2.8 * (1 - Math.exp(-b * 30))));
    const bassline = 0.29 * Math.exp(-b * 5) * Math.sin(tau * bass[beat % 8] * b);
    const melody =
      0.16 *
      Math.exp(-e * 10) *
      Math.min(1, e * 220) *
      (Math.sin(tau * lead[note % 8] * e) + 0.33 * Math.sin(tau * 2 * lead[note % 8] * e));
    const hat = (noise - previous) * Math.exp(-e * 65) * 0.12;
    const snare = beat % 2 ? noise * Math.exp(-b * 24) * 0.16 : 0;
    samples[i] =
      0.82 * (kick + bassline + melody + hat + snare) * Math.min(1, t * 100, (12 - t) * 18);
    previous = noise;
  }
  return { name: 'Circuit groove', samples, detail: 'Built-in loop' };
}

export async function decodeClip(blob: Blob, name: string): Promise<Clip> {
  const decoder = new OfflineAudioContext(1, 1, RATE);
  const audio = await decoder.decodeAudioData(await blob.arrayBuffer());
  const frames = Math.min(audio.length, RATE * MAX_SECONDS);
  if (!frames) throw new Error('The audio file is empty.');
  const samples = new Float32Array(frames);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < frames; i++) samples[i] += data[i] / audio.numberOfChannels;
  }
  return {
    name,
    samples,
    detail:
      audio.length > frames
        ? 'First 30 s'
        : name === 'Microphone take'
          ? 'Microphone recording'
          : 'Local file',
  };
}

export function toWave(samples: Float32Array) {
  const bytes = new ArrayBuffer(44 + samples.length * 2),
    v = new DataView(bytes);
  function tag(pos: number, txt: string) {
    for (let i = 0; i < txt.length; i++) v.setUint8(pos + i, txt.charCodeAt(i));
  }
  tag(0, 'RIFF');
  v.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s * (s < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}
