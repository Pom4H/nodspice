import { useEffect, useRef, useState } from 'react';
import type { SolverCircuitInput } from '../domain/types';

type Props = {
  input: SolverCircuitInput;
  source: string;
  sourceLabel: string;
  outputs: { node: string; name: string }[];
  onClose: () => void;
};
type Scope = { wave: string; peak: number };
export function LiveInput({ input, source, sourceLabel, outputs, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [device, setDevice] = useState(''),
    [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [status, setStatus] = useState('Opening audio input…'),
    [ready, setReady] = useState(false);
  const [bus, setBus] = useState(0),
    [audible, setAudible] = useState(false);
  const [scope, setScope] = useState<Scope>({ wave: '', peak: 0 });
  const monitor = useRef({ bus, audible });
  monitor.current = { bus, audible };
  const volume = useRef<GainNode | null>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    const gain = volume.current;
    if (gain) gain.gain.setTargetAtTime(audible ? 0.6 : 0, gain.context.currentTime, 0.008);
  }, [audible]);
  useEffect(() => {
    let closed = false,
      stream: MediaStream | undefined,
      ctx: AudioContext | undefined,
      worker: Worker | undefined;
    let capture: AudioWorkletNode | undefined;
    let previousBus = 0,
      nextTime = 0,
      lastScope = 0;
    setReady(false);
    setAudible(false);
    setStatus('Opening audio input…');
    setScope({ wave: '', peak: 0 });
    const shutdown = () => {
      closed = true;
      stream?.getTracks().forEach((t) => t.stop());
      worker?.terminate();
      capture?.disconnect();
      volume.current = null;
      if (ctx && ctx.state !== 'closed') void ctx.close();
    };
    const fail = (reason: string) => {
      if (closed) return;
      shutdown();
      setReady(false);
      setAudible(false);
      setStatus(reason);
    };
    async function open() {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error('Live input needs HTTPS or localhost.');
      ctx = new AudioContext({ latencyHint: 'interactive' });
      await ctx.resume();
      if (closed) return;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: device ? { exact: device } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      if (closed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const track = stream.getAudioTracks()[0];
      track.onended = () => fail('Input disconnected. Select another device.');
      const found = await navigator.mediaDevices.enumerateDevices();
      if (closed) return;
      setDevices(found.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default'));
      const ac = ctx;
      await ac.audioWorklet.addModule(new URL('live-worklet.js', document.baseURI));
      if (closed) return;
      const gain = ac.createGain();
      gain.gain.value = 0;
      gain.connect(ac.destination);
      volume.current = gain;
      capture = new AudioWorkletNode(ac, 'nodespice-audio-in', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      const tap = capture;
      worker = new Worker(new URL('audio-worker.js', document.baseURI), { type: 'module' });
      const job = worker;
      job.onerror = (e) => fail(e.message || 'Audio worker failed.');
      tap.onprocessorerror = () => fail('Audio capture stopped.');
      tap.port.onmessage = ({ data }) => {
        if (closed) return;
        if (data.overrun) {
          fail('This circuit takes longer than real time. Use Record mic to render a take.');
          return;
        }
        job.postMessage(data, [data.buffer]);
      };
      job.onmessage = ({ data }) => {
        if (closed) return;
        if (data.error) {
          fail(data.error);
          return;
        }
        if (data.ready) {
          ac.createMediaStreamSource(stream!).connect(tap);
          tap.connect(ac.destination);
          setReady(true);
          setStatus(track.label || 'System input');
          return;
        }
        tap.port.postMessage(1);
        const dry: Float32Array = data.block,
          wet: Float32Array = data.output,
          n = dry.length;
        const selected = monitor.current.bus;
        const channel = (index: number) => (index ? wet.subarray((index - 1) * n, index * n) : dry);
        const samples = channel(selected);
        if (performance.now() - lastScope > 65) {
          let wave = '',
            peak = 0;
          for (let i = 0; i < n; i++) {
            peak = Math.max(peak, Math.abs(samples[i]));
            if (i % 3 === 0)
              wave +=
                (i ? 'L' : 'M') +
                i +
                ' ' +
                (70 - 65 * Math.max(-1, Math.min(1, samples[i]))).toFixed(2);
          }
          setScope({ wave, peak });
          lastScope = performance.now();
        }
        if (monitor.current.audible) {
          const buffer = ac.createBuffer(1, n, ac.sampleRate),
            dst = buffer.getChannelData(0);
          dst.set(samples);
          if (previousBus !== selected) {
            const old = channel(previousBus);
            for (let i = 0; i < Math.min(128, n); i++)
              dst[i] = old[i] + ((samples[i] - old[i]) * i) / 128;
          }
          const node = ac.createBufferSource();
          node.buffer = buffer;
          node.connect(gain);
          if (nextTime < ac.currentTime + 0.003) nextTime = ac.currentTime + 0.045;
          node.start(nextTime);
          nextTime += n / ac.sampleRate;
          node.onended = () => node.disconnect();
        } else nextTime = 0;
        previousBus = selected;
      };
      job.postMessage({
        live: true,
        input,
        source,
        probes: outputs.map((o) => o.node),
        rate: ac.sampleRate,
      });
    }
    void open().catch((e) => fail(e instanceof Error ? e.message : String(e)));
    return shutdown;
  }, [device, input, source, outputs]);
  return (
    <dialog ref={dialog} className="ab-live" onCancel={onClose} aria-labelledby="live-title">
      <div className="ab-panel-head">
        <h2 id="live-title">Live input</h2>
        <button autoFocus onClick={onClose} aria-label="Close live input">
          ×
        </button>
      </div>
      <div className="ab-live-body">
        <label>
          Input device
          <select value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="">System default</option>
            {devices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || 'Audio input ' + (i + 1)}
              </option>
            ))}
          </select>
        </label>
        <div className="ab-timebar">
          <span>
            {sourceLabel} → {bus ? outputs[bus - 1]?.name : 'Input'}
          </span>
          <output>{scope.peak.toFixed(3)} V peak</output>
        </div>
        <svg
          className="ab-live-wave"
          viewBox="0 0 1024 140"
          preserveAspectRatio="none"
          aria-label="Live input scope"
        >
          <path d="M0 70H1024" stroke="#425348" />
          <path
            d={scope.wave}
            stroke="#c3f16c"
            fill="none"
            strokeWidth="1.6"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="ab-live-buses">
          {['Input', ...outputs.map((o) => o.name)].map((name, i) => (
            <button key={i} aria-pressed={i === bus} onClick={() => setBus(i)}>
              {name}
            </button>
          ))}
        </div>
        <p role="status">{status}</p>
        <div className="ab-controls">
          <button
            disabled={!ready}
            aria-pressed={audible}
            className="ab-play"
            onClick={() => setAudible((v) => !v)}
          >
            {audible ? 'Mute monitor' : 'Listen live'}
          </button>
          <span>Headphone monitoring</span>
        </div>
      </div>
    </dialog>
  );
}
