import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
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
  clip: Clip;
  onFile: (file: File) => Promise<Clip | undefined>;
  decoding: boolean;
  fileStatus: string;
  initialBus: number;
  recording: boolean;
  onStart: () => void;
  onMonitorActive: (active: boolean) => void;
  toolsOpen: boolean;
  onToolsToggle: (open: boolean) => void;
  children: ReactNode;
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
  onFile,
  decoding,
  fileStatus,
  recording, onStart, onMonitorActive, toolsOpen, onToolsToggle, children,
}: Props) {
  const active = useRef<Session | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sourceChoice = useRef(0);
  const [mode, setMode] = useState<Mode>(initialMode),
    [device, setDevice] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]),
    [probeKey, setProbeKey] = useState(outputs[initialBus - 1]?.key ?? '');
  const matchedBus = outputs.findIndex(p => p.key === probeKey);
  const bus = probeKey && matchedBus < 0 ? Math.min(1, outputs.length) : matchedBus + 1;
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
  const showingScope = useRef(false);
  showingScope.current = toolsOpen && !editing;
  const busRef = useRef(bus),
    levelRef = useRef(volume);
  useEffect(() => { onMonitorActive(phase !== 'idle'); }, [phase, onMonitorActive]);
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
  async function start(selectedMode = mode, selectedDevice = device, selectedClip = clip) {
    onStart();
    stop();
    let run: Session | null = null;
    try {
      if (selectedMode === 'device' && !navigator.mediaDevices?.getUserMedia)
        throw new Error('Для входа с устройства откройте страницу по HTTPS или на localhost.');
      const context = new AudioContext({ latencyHint: 'interactive' });
      run = { context, cancel: new AbortController() };
      active.current = run;
      const session = run,
        signal = session.cancel.signal;
      setPhase('starting');
      setStatus(selectedMode === 'device' ? 'Подключение входа…' : 'Загрузка звука…');
      // Resume in the click handler, before awaiting permission or assets (mobile browsers).
      const resumed = context.resume();
      const prepareDrive = async () => {
        if (selectedMode !== 'device') {
          let buffer: AudioBuffer;
          if (selectedMode === 'guitar') {
            const res = await fetch(new URL('strat-loop.mp3', document.baseURI), { signal });
            if (!res.ok) throw new Error('Не удалось загрузить гитарный луп.');
            buffer = await context.decodeAudioData(await res.arrayBuffer());
            if (signal.aborted) return;
          } else {
            buffer = context.createBuffer(1, selectedClip.samples.length, RATE);
            buffer.getChannelData(0).set(selectedClip.samples);
          }
          const player = context.createBufferSource();
          player.buffer = buffer;
          player.loop = true;
          session.drive = player;
          return { label: selectedMode === 'guitar' ? 'Stratocaster DI' : selectedClip.name, player };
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
          if (active.current === session) stop('Вход отключён. Выберите другое устройство.');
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
          stop('Обработка звука остановилась. Запустите её снова.');
      };
      node.port.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data.patchError || data.applied) {
          if (data.revision === session.revision)
            setEditNotice(
              data.patchError ? 'Сохранён последний рабочий вариант · ' + data.patchError : 'Edit applied',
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
        if (data.scope && showingScope.current) {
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
            ? 'Разрешите доступ к микрофону или выберите гитарный луп.'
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
  const playButton = (
    <button type="button" className="stage-play" onClick={() => phase === 'idle' ? void start() : stop()}
      disabled={phase === 'idle' && (recording || decoding || !source || !outputs.length)}>
      <span aria-hidden="true">{phase === 'idle' ? '▶' : '■'}</span>
      {phase === 'starting' ? 'Отмена' : phase === 'live' ? 'Стоп' : mode === 'device' ? 'Слушать вход' : 'Играть'}
    </button>
  );
  const notice = editNotice.startsWith('Сохранён') ? editNotice : status;
  if (editing) {
    if (phase === 'idle' && !notice) return null;
    return <section className="live-edit-bar" aria-label="Звук схемы">
      <strong>{phase === 'live' ? 'Звук включён' : 'Звук'}</strong>
      <span role="status">{notice}</span>{playButton}
    </section>;
  }
  return (
    <main className="pedal-stage">
      <header className="stage-header">
        <span className="stage-brand">NodeSpice</span>
        <button type="button" disabled={recording || decoding} onClick={onEditor}>Схема</button>
      </header>
      <div className="stage-content">
        <section className="stage-instrument" aria-label="Педаль">
          <h1>{pedal?.label ?? 'Монитор схемы'}</h1>
          {pedalControl}
        </section>
        <div className="stage-source">
          <label className="stage-input">Источник
            <select value={mode} onChange={e => {
              sourceChoice.current++;
              if (e.target.value === 'pick') {
                fileInput.current?.click();
                return;
              }
              const next = e.target.value as Mode;
              setMode(next);
              setStatus('');
              setEditNotice('');
              if (phase !== 'idle') void start(next, device);
            }}>
              <option value="guitar">Гитарный луп · Stratocaster</option>
              <option value="device">Микрофон / аудиоинтерфейс</option>
              {(mode === 'clip' || clip.detail !== 'Built-in loop') && <option value="clip">{clip.name}</option>}
              <option value="pick">Открыть аудиофайл…</option>
            </select>
          </label>
          {playButton}
        </div>
        <input ref={fileInput} type="file" hidden aria-label="Аудиофайл"
          accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm"
          onChange={async e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            const request = ++sourceChoice.current;
            const run = active.current;
            const decoded = await onFile(file);
            if (!decoded || request !== sourceChoice.current || active.current !== run) return;
            setMode('clip');
            if (run) void start('clip', device, decoded);
          }} />
        {fileStatus && <p className="stage-status" role="status">{fileStatus}</p>}
        {mode === 'device' && (
          <label className="stage-input">
            Входное устройство
            <select
              value={device}
              onChange={(e) => {
                setDevice(e.target.value);
                if (phase !== 'idle') void start(mode, e.target.value);
              }}
            >
              <option value="">Системный вход</option>
              {devices.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Audio input ' + (i + 1)}
                </option>
              ))}
            </select>
          </label>
        )}
        {(!source || !outputs.length || recording || (notice && (phase !== 'live' || notice === editNotice)) || (mode === 'device' && phase === 'idle')) && (
          <p className="stage-status" role="status">{!source || !outputs.length ? 'Для прослушивания подключите источник напряжения и выход схемы.' :
            recording ? 'Идёт запись клипа.' : notice || 'Подключите инструмент и наденьте наушники.'}</p>
        )}
        <details className="stage-tools" open={toolsOpen} onToggle={e => onToolsToggle(e.currentTarget.open)}>
          <summary>Инструменты звука</summary>
          {toolsOpen && <div className="stage-tools-body">
          <h2>Прямой мониторинг</h2>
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
          <label className="ab-live-volume">
            Громкость{' '}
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
          {children}
          </div>}
        </details>
      </div>
    </main>
  );
}
