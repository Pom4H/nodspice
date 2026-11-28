import { useEffect, useMemo, useRef, useState } from 'react';
import { PedalControl } from '../editor/PedalControl';
import type { SolverCircuitInput, PedalPot } from '../domain/types';
import { RATE, type Clip } from './source';

type Props = {
  initialMode: Mode;
  pedal?: PedalPot;
  onUpdatePedal: (part: PedalPot) => void;
  input: SolverCircuitInput;
  source: string;
  sourceLabel: string;
  outputs: { node: string; name: string; key: string }[];
  editing: boolean;
  onEditor: () => void;
  onAudio: () => void;
  clip: Clip;
  onFile: (file: File) => Promise<void>;
  decoding: boolean;
  fileStatus: string;
  initialBus: number;
  onClose: () => void;
};
type Mode = 'device' | 'clip' | 'guitar';
type Session = {
  context: AudioContext;
  cancel: AbortController;
  stream?: MediaStream;
  drive?: AudioNode;
  player?: AudioBufferSourceNode;
  node?: AudioWorkletNode;
  gain?: GainNode;
  signature?: string;
  revision?: number;
  patchTimer?: number;
};
type Reading = { scope: Float32Array; cursor: number; peak: number; frames: number };

function scopePath(samples: Float32Array, cursor: number) {
  let wave = '';
  for (let x = 0; x < samples.length; x += 3) {
    const value = samples[(cursor + x) % samples.length];
    wave += (x ? 'L' : 'M') + x + ' ' + (70 - 65 * Math.max(-1, Math.min(1, value))).toFixed(2);
  }
  return wave;
}

function release(run: Session | null) {
  if (!run || run.cancel.signal.aborted) return;
  run.cancel.abort();
  clearTimeout(run.patchTimer);
  run.stream?.getTracks().forEach((t) => t.stop());
  run.player?.stop();
  run.drive?.disconnect();
  if (run.node) {
    run.node.port.postMessage({ close: true });
    run.node.port.close();
    run.node.disconnect();
  }
  run.gain?.disconnect();
  if (run.context.state !== 'closed') void run.context.close();
}

export function LiveInput({
  pedal,
  onUpdatePedal,
  initialMode,
  input,
  source,
  sourceLabel,
  outputs,
  clip,
  initialBus,
  editing,
  onEditor,
  onAudio,
  onFile,
  decoding,
  fileStatus,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null),
    active = useRef<Session | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>(initialMode),
    [device, setDevice] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]),
    [probeKey, setProbeKey] = useState(outputs[initialBus - 1]?.key ?? '');
  const bus = outputs.findIndex((p) => p.key === probeKey) + 1;
  const setBus = (index: number) => setProbeKey(outputs[index - 1]?.key ?? '');
  const signature = useMemo(
    () => JSON.stringify({ circuit: input, source, probes: outputs.map((o) => o.node) }),
    [input, source, outputs],
  );
  const desired = useRef(signature);
  desired.current = signature;
  const [editNotice, setEditNotice] = useState('');
  const [phase, setPhase] = useState<'idle' | 'starting' | 'live'>('idle'),
    [status, setStatus] = useState('');
  const [volume, setVolume] = useState(0.6),
    [reading, setReading] = useState({ wave: '', peak: 0, frames: 0, rate: 0 });
  const busRef = useRef(bus),
    levelRef = useRef(volume);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, [editing]);
  useEffect(
    () => () => {
      release(active.current);
      active.current = null;
    },
    [],
  );
  useEffect(() => {
    const run = active.current;
    if (phase !== 'live' || !run?.node || run.signature === signature) return;
    // Throttle rather than debounce so the model follows a moving treadle.
    if (run.patchTimer !== undefined) return;
    run.patchTimer = window.setTimeout(() => {
      run.patchTimer = undefined;
      if (run !== active.current || run.signature === desired.current) return;
      run.signature = desired.current;
      run.revision = (run.revision ?? 0) + 1;
      setEditNotice('Applying edit…');
      run.node!.port.postMessage({
        patch: { ...JSON.parse(run.signature), bus: busRef.current },
        revision: run.revision,
      });
    }, 32);
  }, [signature, phase]);
  useEffect(() => {
    busRef.current = bus;
    active.current?.node?.port.postMessage({ bus });
  }, [bus]);
  useEffect(() => {
    levelRef.current = volume;
    const s = active.current;
    if (s?.gain) s.gain.gain.setTargetAtTime(volume, s.context.currentTime, 0.008);
  }, [volume]);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let mounted = true;
    const refresh = async () => {
      try {
        const list = await media.enumerateDevices();
        if (mounted)
          setDevices(
            list.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'),
          );
      } catch {
        /* System default remains usable. */
      }
    };
    void refresh();
    media.addEventListener('devicechange', refresh);
    return () => {
      mounted = false;
      media.removeEventListener('devicechange', refresh);
    };
  }, []);
  function stop(message = '') {
    release(active.current);
    active.current = null;
    setEditNotice('');
    setPhase('idle');
    setStatus(message);
    setReading({ wave: '', peak: 0, frames: 0, rate: 0 });
  }
  async function start(selectedMode = mode, selectedDevice = device) {
    stop();
    let run: Session | null = null;
    try {
      if (selectedMode === 'device' && !navigator.mediaDevices?.getUserMedia)
        throw new Error('Device input requires HTTPS or localhost.');
      const context = new AudioContext({ latencyHint: 'interactive' });
      run = { context, cancel: new AbortController() };
      active.current = run;
      const session = run,
        signal = session.cancel.signal;
      setPhase('starting');
      setStatus(selectedMode === 'device' ? 'Connecting input device…' : 'Connecting clip…');
      // Resume in the click handler, before awaiting permission or assets (mobile browsers).
      const resumed = context.resume();
      const prepareDrive = async () => {
        if (selectedMode !== 'device') {
          let buffer: AudioBuffer;
          if (selectedMode === 'guitar') {
            const res = await fetch(new URL('strat-loop.mp3', document.baseURI), { signal });
            if (!res.ok) throw new Error('Could not load the guitar loop.');
            buffer = await context.decodeAudioData(await res.arrayBuffer());
            if (signal.aborted) return;
          } else {
            buffer = context.createBuffer(1, clip.samples.length, RATE);
            buffer.getChannelData(0).set(clip.samples);
          }
          const player = context.createBufferSource();
          player.buffer = buffer;
          player.loop = true;
          session.drive = player;
          return { label: selectedMode === 'guitar' ? 'Stratocaster DI' : clip.name, player };
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: selectedDevice ? { exact: selectedDevice } : undefined,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (signal.aborted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        session.stream = stream;
        const track = stream.getAudioTracks()[0];
        track.onended = () => {
          if (active.current === session) stop('Input disconnected. Choose another device.');
        };
        session.drive = context.createMediaStreamSource(stream);
        const all = await navigator.mediaDevices.enumerateDevices();
        if (!signal.aborted)
          setDevices(
            all.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'),
          );
        return { label: track.label || 'System default', player: undefined };
      };
      const loadWasm = async () => {
        const response = await fetch(new URL('nodspice_solver_bg.wasm', document.baseURI), {
          signal,
        });
        if (!response.ok) throw new Error('Cannot load the circuit solver.');
        return response.arrayBuffer();
      };
      const [drive, wasm] = await Promise.all([
        prepareDrive(),
        loadWasm(),
        resumed,
        context.audioWorklet.addModule(new URL('live-worklet.js', document.baseURI)),
      ]);
      if (signal.aborted || !drive) return;
      const gain = context.createGain();
      gain.gain.value = 0;
      session.gain = gain;
      const currentSignature = desired.current;
      session.signature = currentSignature;
      const node = new AudioWorkletNode(context, 'nodespice-circuit-monitor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: {
          wasm,
          ...JSON.parse(currentSignature),
          bus: busRef.current,
        },
      });
      session.node = node;
      node.onprocessorerror = () => {
        if (active.current === session)
          stop('The live circuit processor stopped. Try reconnecting.');
      };
      node.port.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data.patchError || data.applied) {
          if (data.revision === session.revision)
            setEditNotice(
              data.patchError ? 'Last valid circuit playing · ' + data.patchError : 'Edit applied',
            );
          return;
        }
        if (data.error) {
          stop(data.error);
          return;
        }
        if (data.ready) {
          session.drive!.connect(node).connect(gain).connect(context.destination);
          if (drive.player) {
            drive.player.start();
            session.player = drive.player;
          }
          gain.gain.setTargetAtTime(levelRef.current, context.currentTime, 0.008);
          setPhase('live');
          setStatus(drive.label);
          return;
        }
        if (data.scope) {
          const r = data as Reading;
          setReading({
            wave: scopePath(r.scope, r.cursor),
            peak: r.peak,
            rate: context.sampleRate,
            frames: r.frames,
          });
        }
      };
    } catch (e) {
      if (active.current === run)
        stop(
          e instanceof DOMException && e.name === 'NotAllowedError' && selectedMode === 'device'
            ? 'Allow microphone access in your browser, or select Loaded clip to listen to a file.'
            : e instanceof Error
              ? e.message
              : String(e),
        );
    }
  }
  const pedalControl = pedal && (
    <PedalControl pedal={pedal}
      onUpdate={(next) => {
        setProbeKey(pedal.id + ':wiper');
        onUpdatePedal(next);
      }} />
  );
  if (editing)
    return (
      <section className="live-edit-bar" aria-label="Live circuit monitor">
        <strong>Live monitor</strong>
        {pedalControl}
        <label>
          Output{' '}
          <select
            aria-label="Live monitor output"
            value={bus}
            onChange={(e) => setBus(+e.target.value)}
          >
            {['Input (dry)', ...outputs.map((o) => o.name)].map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <output>{reading.peak.toFixed(3)} V peak</output>
        <span role="status" title={editNotice || status}>
          {editNotice || status || 'Ready'}
        </span>
        <button onClick={onAudio}>Audio setup</button>
        <button onClick={() => (phase === 'idle' ? void start() : stop())}>
          {phase === 'idle' ? 'Listen live' : phase === 'starting' ? 'Cancel' : 'Stop monitoring'}
        </button>
        <button onClick={onClose} aria-label="Close live monitor">
          ×
        </button>
      </section>
    );
  return (
    <dialog ref={dialog} className="ab-live" onCancel={onClose} aria-labelledby="live-title">
      <div className="ab-panel-head">
        <h2 id="live-title">{pedal ? pedal.label : 'Live input'}</h2>
        <button autoFocus onClick={onClose} aria-label="Close live input">
          ×
        </button>
      </div>
      <div className="ab-live-body">
        <label>
          Sound source
          <select
            value={mode}
            onChange={(e) => {
              const next = e.target.value as Mode;
              setMode(next);
              if (phase !== 'idle') void start(next, device);
              else setStatus('');
            }}
          >
            <option value="device">Microphone / audio interface</option>
            <option value="guitar">Guitar loop · Stratocaster DI</option>
            <option value="clip">Loaded clip · {clip.name}</option>
          </select>
        </label>
        {mode === 'clip' && (
          <div>
            <button disabled={decoding} onClick={() => fileInput.current?.click()}>
              Open audio file
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              aria-label="Live audio file"
              accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) {
                  stop();
                  void onFile(f);
                }
              }}
            />
            {fileStatus && <p role="status">{fileStatus}</p>}
          </div>
        )}
        {mode === 'device' && (
          <label>
            Input device
            <select
              value={device}
              onChange={(e) => {
                setDevice(e.target.value);
                if (phase !== 'idle') void start(mode, e.target.value);
              }}
            >
              <option value="">System default</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Audio input ' + (i + 1)}
                </option>
              ))}
            </select>
          </label>
        )}
        {pedalControl}
        <div className="ab-timebar">
          <span>
            {sourceLabel} → {bus ? outputs[bus - 1]?.name : 'Input'}
          </span>
          <output>{reading.peak.toFixed(3)} V peak</output>
        </div>
        <svg
          className="ab-live-wave"
          viewBox="0 0 1024 140"
          preserveAspectRatio="none"
          aria-label="Live input scope"
        >
          <path d="M0 70H1024" stroke="#425348" />
          <path
            d={reading.wave}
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
        <p role="status">
          {editNotice ||
            status ||
            (mode === 'device'
              ? 'Connect your instrument and listen on headphones.'
              : 'Press Listen live to play the loop through the pedal.')}
          {phase === 'live' && reading.frames > 0
            ? ' · ' + reading.rate / 1000 + ' kHz · ' + reading.frames + ' frames'
            : ''}
        </p>
        <div className="ab-controls">
          <button
            disabled={decoding && mode === 'clip'}
            className="ab-play"
            onClick={() => (phase === 'idle' ? void start() : stop())}
          >
            {phase === 'live' ? 'Stop monitoring' : phase === 'starting' ? 'Cancel' : 'Listen live'}
          </button>
          <button onClick={onEditor}>Edit schematic</button>
          <label className="ab-live-volume">
            Volume{' '}
            <input
              type="range"
              aria-label="Live monitor volume"
              min="0"
              max="1"
              step=".01"
              value={volume}
              onChange={(e) => setVolume(+e.target.value)}
            />
          </label>
        </div>
      </div>
    </dialog>
  );
}
