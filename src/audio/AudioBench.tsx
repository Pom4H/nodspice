import { useEffect, useMemo, useRef, useState } from 'react';
import type { CircuitDocument, CircuitComponent } from '../domain/types';
import { EXAMPLES, type ExampleId } from '../domain/examples';
import { compileCircuit } from '../domain/netlist';
import { decodeClip, demoClip, MAX_SECONDS, RATE, toWave, type Clip } from './source';
import { useMonitor } from './useMonitor';
import { LiveInput } from './LiveInput';
import './bench.css';

const EMPTY: Float32Array[] = [];
const colors = ['#c3f16c', '#70cfff', '#b49aff', '#ffab73', '#ffca77'];
const paths = {
  wave: 'M2 13h3l2-8 3 15 3-17 3 16 2-8h4',
  folder: 'M3 7h6l2 2h10v10H3z M3 7V5h7l2 2h8v2',
  mic: 'M9 6a3 3 0 016 0v6a3 3 0 01-6 0z M6 11v1a6 6 0 0012 0v-1 M12 18v3 M9 21h6',
  circuit: 'M3 6h5v5h8v6h5 M5 4v4 M19 15v4 M10 8v6 M13 8v6',
  download: 'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',
  play: 'M7 4l13 8-13 8z',
  pause: 'M7 5v14 M16 5v14',
  loop: 'M4 9l3-3h12v4 M20 15l-3 3H5v-4 M16 8l3 3 3-3 M8 16l-3-3-3 3',
  volume: 'M3 9h4l5-4v14l-5-4H3z M16 8q4 4 0 8 M19 5q7 7 0 14',
  headphones: 'M4 14v-2a8 8 0 0116 0v2 M4 13h4v7H4z M16 13h4v7h-4z',
};
function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
function clock(seconds: number) {
  return (
    Math.floor(seconds / 60) +
    ':' +
    String(Math.floor(seconds) % 60).padStart(2, '0') +
    '.' +
    (Math.floor(seconds * 10) % 10)
  );
}
function envelope(samples: Float32Array, bins: number) {
  let path = '';
  for (let i = 0; i < bins; i++) {
    const a = Math.floor((i * samples.length) / bins),
      b = Math.min(samples.length, Math.max(a + 1, Math.floor(((i + 1) * samples.length) / bins)));
    let lo = 0,
      hi = 0;
    for (let j = a; j < b; j++) {
      lo = Math.min(lo, samples[j]);
      hi = Math.max(hi, samples[j]);
    }
    path += 'M' + i + ' ' + (-hi * 37 + 40).toFixed(2) + 'V' + (-lo * 37 + 40).toFixed(2);
  }
  return path;
}
function trace(samples: Float32Array | undefined, position: number, scale: number) {
  if (!samples) return '';
  const span = 960,
    start = Math.min(Math.floor(position * RATE), Math.max(0, samples.length - span));
  let d = '';
  for (let i = 0; i < span; i += 2) {
    const v = samples[Math.min(start + i, samples.length - 1)];
    d += (i ? 'L' : 'M') + i + ' ' + (100 - (100 * v) / scale).toFixed(2);
  }
  return d;
}
function saveWave(track: Float32Array, name: string) {
  const url = URL.createObjectURL(toWave(track));
  const a = document.createElement('a');
  a.href = url;
  a.download = name + '.wav';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

type Props = {
  circuit: CircuitDocument;
  example: ExampleId | null;
  onUpdateComponent: (part: CircuitComponent) => void;
  onExample: (id: ExampleId) => void;
  onEditor: () => void;
  onAudio: () => void;
  editing: boolean;
  live: boolean;
  setLive: (open:boolean) => void;
  clip: Clip;
  onClip: (clip: Clip) => void;
};
export function AudioBench({ circuit, example, onUpdateComponent, onExample, onEditor, onAudio, editing, live, setLive, clip, onClip }: Props) {
  const compiled = useMemo(() => compileCircuit(circuit), [circuit]);
  const sources = circuit.components.filter((p) => p.kind === 'voltageSource');
  const [selectedSource, setSource] = useState(''),
    [probe, setProbe] = useState(''),
    [bus, setBus] = useState(0);
  const source = sources.some((p) => p.id === selectedSource)
    ? selectedSource
    : (sources[0]?.id ?? '');
  const nodes = Object.keys(compiled.nodeToPorts).filter((n) => n !== '0');
  const named = useMemo(
    () =>
      (circuit.audioProbes ?? [])
        .flatMap((p) => {
          const node = compiled.portToNode[p.componentId + ':' + p.portId];
          return node && node !== '0' ? [{ name: p.label, node, key: p.componentId + ':' + p.portId }] : [];
        })
        .slice(0, 7),
    [circuit.audioProbes, compiled],
  );
  const pinLabels = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(compiled.nodeToPorts).map(([n, pins]) => [
          n,
          pins
            .slice(0, 2)
            .map((pin) => {
              const pos = pin.lastIndexOf(':');
              return (
                (circuit.components.find((p) => p.id === pin.slice(0, pos))?.label ??
                  pin.slice(0, pos)) +
                '.' +
                pin.slice(pos + 1)
              );
            })
            .join(' · '),
        ]),
      ),
    [compiled, circuit.components],
  );
  const [liveSource, setLiveSource] = useState<'device' | 'clip' | 'guitar'>(() => {
    const mode = new URLSearchParams(location.search).get('source');
    return mode === 'guitar' || mode === 'clip' ? mode : 'device';
  });
  const pinnedNode = compiled.portToNode[probe];
  const extra = nodes.includes(pinnedNode)
    ? pinnedNode
    : !named.length
      ? (nodes.find((n) => n !== compiled.portToNode[source + ':positive']) ?? nodes[0])
      : '';
  const outputs = useMemo(
    () =>
      extra && !named.some((p) => p.node === extra)
        ? [...named, { name: pinLabels[extra], node: extra, key: probe || compiled.nodeToPorts[extra][0] }]
        : named,
    [extra, named, pinLabels, probe, compiled],
  );
  const pedal = circuit.components.find(p => p.kind === 'potentiometer' &&
    outputs.some(o => o.key === p.id + ':wiper'));
  const [render, setRender] = useState<{
    tracks: Float32Array[];
    progress: number;
    error?: string;
  }>({ tracks: EMPTY, progress: 0 });
  useEffect(() => {
    setRender({ tracks: EMPTY, progress: 0 });
    if (editing || live || !source || !outputs.length) return;
    const worker = new Worker(new URL('audio-worker.js', document.baseURI), { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.result) setRender({ tracks: [clip.samples, ...data.result], progress: 1 });
      else if (data.error) setRender({ tracks: EMPTY, progress: 0, error: data.error });
      else setRender({ tracks: EMPTY, progress: data.progress });
    };
    worker.onerror = (e) =>
      setRender({
        tracks: EMPTY,
        progress: 0,
        error: e.message || 'Could not start the audio solver.',
      });
    worker.postMessage({
      input: compiled.input,
      source,
      probes: outputs.map((p) => p.node),
      samples: clip.samples,
      rate: RATE,
    });
    return () => worker.terminate();
  }, [compiled, source, outputs, clip, editing, live]);
  const labels = ['Input', ...outputs.map((p) => p.name)];
  const selected = Math.min(bus, labels.length - 1);
  const data = render.tracks[selected],
    color = colors[selected % colors.length];
  const player = useMonitor(render.tracks, selected);
  const shapes = useMemo(() => render.tracks.map((t) => envelope(t, 120)), [render.tracks]);
  const timeline = useMemo(() => envelope(clip.samples, 720), [clip]);
  const [message, setMessage] = useState(''),
    [loading, setLoading] = useState(false),
    [recording, setRecording] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    ticket = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null),
    streamRef = useRef<MediaStream | null>(null);
  const timer = useRef<number | undefined>(undefined);
  function releaseMic() {
    clearTimeout(timer.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }
  useEffect(
    () => () => {
      ticket.current++;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      releaseMic();
    },
    [],
  );
  async function load(blob: Blob, name: string, id: number) {
    setLoading(true);
    setMessage('Decoding audio…');
    try {
      const decoded = await decodeClip(blob, name);
      if (ticket.current === id) {
        onClip(decoded);
        setMessage('');
      }
    } catch {
      if (ticket.current === id)
        setMessage('Could not decode this file. Try WAV, MP3 or another browser-supported format.');
    } finally {
      if (ticket.current === id) setLoading(false);
    }
  }
  async function openFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 128 * 1024 * 1024) {
      setMessage('Choose a file smaller than 128 MB.');
      return;
    }
    player.stop();
    await load(f, f.name, ++ticket.current);
  }
  async function microphone() {
    if (recorder.current?.state === 'recording') {
      recorder.current.stop();
      return;
    }
    const id = ++ticket.current;
    player.stop();
    setMessage('Waiting for microphone…');
    setLoading(true);
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
        throw new Error('Microphone recording requires a supported browser on HTTPS or localhost.');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (id !== ticket.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const rec = new MediaRecorder(stream),
        chunks: BlobPart[] = [];
      recorder.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.onstop = () => {
        releaseMic();
        if (id !== ticket.current) return;
        setRecording(false);
        void load(new Blob(chunks, { type: rec.mimeType }), 'Microphone take', id);
      };
      rec.onerror = () => {
        ticket.current++;
        releaseMic();
        setLoading(false);
        setRecording(false);
        setMessage('Recording failed. Check the selected input device.');
      };
      rec.start();
      setMessage('Recording microphone · up to 30 s');
      setRecording(true);
      setLoading(false);
      timer.current = window.setTimeout(() => {
        if (rec.state === 'recording') rec.stop();
      }, MAX_SECONDS * 1000);
    } catch (e) {
      if (id === ticket.current) {
        releaseMic();
        setLoading(false);
        setMessage(e instanceof Error ? e.message : String(e));
      }
    }
  }
  const ready = !!data && !loading && !recording;
  const duration = clip.samples.length / RATE;
  const peak = useMemo(() => {
    let p = 0;
    if (data) for (const x of data) p = Math.max(p, Math.abs(x));
    return p;
  }, [data]);
  const inputPeak = useMemo(() => {
    let v = 0;
    for (const x of clip.samples) v = Math.max(v, Math.abs(x));
    return v;
  }, [clip]);
  const scale = Math.max(1, Math.ceil(Math.max(peak, selected ? inputPeak : 0)));
  return (
    <div className={editing ? "ab ab-docked" : "ab"}>
      {live && (
        <LiveInput
          pedal={pedal?.kind === 'potentiometer' ? pedal : undefined}
          initialMode={liveSource}
          onUpdatePedal={onUpdateComponent}
          clip={clip}
          onFile={openFile}
          fileStatus={message}
          decoding={loading}
          editing={editing}
          onEditor={onEditor}
          onAudio={onAudio}
          initialBus={selected || (outputs.length ? 1 : 0)}
          input={compiled.input}
          source={source}
          sourceLabel={sources.find((s) => s.id === source)?.label ?? source}
          outputs={outputs}
          onClose={() => setLive(false)}
        />
      )}
      {!editing && <>
      <header className="ab-head">
        <div className="ab-head-inner">
          <a className="ab-brand" href="#editor" onClick={onEditor}>
            <i>
              <Icon name="wave" />
            </i>
            NodeSpice
          </a>
          <nav aria-label="Workspace">
            <button onClick={onEditor}>
              <Icon name="circuit" /> Schematic
            </button>
            <button aria-current="page">
              <Icon name="wave" /> Audio bench
            </button>
          </nav>
          <span className="ab-engine">
            <i /> Rust / WASM
          </span>
        </div>
      </header>
      <main className="ab-main">
        <div className="ab-title">
          <div>
            <h1>Audio bench</h1>
            <p>Listen to a signal at different points in your circuit.</p>
          </div>
          <label className="ab-circuit">
            Circuit
            <select
              aria-label="Audio circuit"
              value={example ?? ''}
              onChange={(e) => {
                setProbe('');
                setSource('');
                setBus(0);
                onExample(e.target.value as ExampleId);
              }}
            >
              {!example && <option value="">{circuit.name}</option>}
              {EXAMPLES.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <section
          className="ab-source"
          aria-label="Audio source"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!recording && !loading) void openFile(e.dataTransfer.files[0]);
          }}
        >
          <div className="ab-disc">
            <Icon name="wave" />
          </div>
          <div className="ab-source-name">
            <small>AUDIO SOURCE</small>
            <strong title={clip.name}>{clip.name}</strong>
            <span>
              {clip.detail} · {duration.toFixed(1)} s · 48 kHz mono
            </span>
          </div>
          <div className="ab-source-actions">
            <button disabled={loading || recording} onClick={() => file.current?.click()}>
              <Icon name="folder" />
              Open file
            </button>
            <button
              className={recording ? 'ab-recording' : ''}
              disabled={loading}
              onClick={() => void microphone()}
            >
              <Icon name="mic" />
              {recording ? 'Finish take' : 'Record mic'}
            </button>
            {pedal && <button disabled={loading || recording} onClick={() => {
              player.stop();
              setBus(outputs.findIndex(output => output.key === pedal.id + ':wiper') + 1);
              setLiveSource(clip.detail === 'Built-in loop' ? 'guitar' : 'clip');
              setLive(true);
            }}>Open pedal</button>}
            <button
              disabled={loading || recording || !source || !outputs.length}
              onClick={() => {
                player.stop();
                setLiveSource('device');
                setLive(true);
              }}
            >
              <Icon name="headphones" />
              Live input
            </button>
          </div>
          <input
            ref={file}
            type="file"
            hidden
            accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm"
            aria-label="Open audio file"
            onChange={(e) => {
              void openFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </section>
        {message && (
          <div className="ab-message" role="status">
            {message}
          </div>
        )}
        <div className="ab-grid">
          <section className="ab-panel ab-scope">
            <div className="ab-panel-head">
              <h2>Oscilloscope</h2>
              <span className="ab-led" style={{ color }}>
                <i />
                {labels[selected]}
              </span>
            </div>
            <div className="ab-screen">
              <div className="ab-y">
                <span>+{scale} V</span>
                <span>0 V</span>
                <span>−{scale} V</span>
              </div>
              <svg
                viewBox="0 0 960 200"
                preserveAspectRatio="none"
                role="img"
                aria-label="20 millisecond voltage trace"
              >
                <path d="M0 100H960" stroke="#344549" strokeDasharray="4 5" />
                {selected !== 0 && (
                  <path
                    d={trace(clip.samples, player.position, scale)}
                    fill="none"
                    stroke="#455356"
                    strokeWidth="1.3"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                <path
                  d={trace(data, player.position, scale)}
                  stroke={color}
                  fill="none"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            </div>
            <div className="ab-axis">
              {[0, 5, 10, 15, 20].map((i) => (
                <span key={i}>{i} ms</span>
              ))}
            </div>
            <div className="ab-scope-foot">
              <span>
                <b style={{ background: color }} />
                {labels[selected]}
              </span>
              {selected !== 0 && (
                <span>
                  <b />
                  Input reference
                </span>
              )}
              <span className="ab-peak">
                Peak {peak.toFixed(3)} V{peak > 1 ? ' · WAV clips' : ''}
              </span>
            </div>
          </section>
          <aside className="ab-panel ab-rack">
            <div className="ab-panel-head">
              <h2>Monitor bus</h2>
              <Icon name="headphones" />
            </div>
            <div className="ab-buses">
              {labels.map((label, i) => (
                <button
                  key={i}
                  aria-pressed={selected === i}
                  aria-label={'Monitor ' + label}
                  onClick={() => setBus(i)}
                  style={{ '--channel': colors[i % colors.length] } as React.CSSProperties}
                >
                  <i />
                  <span>{label}</span>
                  <svg aria-hidden="true" viewBox="0 0 120 80" preserveAspectRatio="none">
                    <path d={shapes[i] ?? ''} stroke="currentColor" strokeWidth="1.3" />
                  </svg>
                  <strong>{i === selected ? '●' : '○'}</strong>
                </button>
              ))}
            </div>
            <details>
              <summary>
                Routing · {sources.find((s) => s.id === source)?.label ?? 'Choose input'}
              </summary>
              <label>
                Drive source
                <select
                  aria-label="Drive source"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  {sources.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Probe node
                <select
                  aria-label="Probe node"
                  value={extra}
                  onChange={(e) => {
                    setProbe(compiled.nodeToPorts[e.target.value]?.[0] ?? '');
                    const n = named.findIndex((p) => p.node === e.target.value);
                    setBus(!e.target.value ? 0 : n >= 0 ? n + 1 : named.length + 1);
                  }}
                >
                  {named.length > 0 && <option value="">Preset outputs</option>}
                  {nodes.map((n) => (
                    <option key={n} value={n}>
                      {pinLabels[n]}
                    </option>
                  ))}
                </select>
              </label>
            </details>
          </aside>
        </div>
        <section className="ab-panel ab-transport" aria-label="Audio transport">
          <div className="ab-timebar">
            <span>Clip timeline</span>
            <output>
              {clock(player.position)} <em>/ {clock(duration)}</em>
            </output>
          </div>
          <div className="ab-timeline">
            <svg viewBox="0 0 720 80" preserveAspectRatio="none" aria-hidden="true">
              <path d={timeline} stroke="#88aa6b" strokeWidth="1.1" />
            </svg>
            <i style={{ left: (100 * player.position) / duration + '%' }} />
            <input
              type="range"
              disabled={!ready}
              aria-label="Seek audio"
              min="0"
              max={duration}
              step=".01"
              value={player.position}
              onChange={(e) => player.seek(+e.target.value)}
            />
          </div>
          <div className="ab-controls">
            <button
              className="ab-play"
              disabled={!ready}
              onClick={() =>
                player.playing
                  ? player.stop()
                  : void player.start().catch((e) => setMessage(String(e)))
              }
            >
              <Icon name={player.playing ? 'pause' : 'play'} />
              {player.playing ? 'Pause' : 'Play'}
            </button>
            <button
              aria-pressed={player.loop}
              className="ab-loop"
              onClick={() => player.setLoop(!player.loop)}
            >
              <Icon name="loop" />
              Loop
            </button>
            <label className="ab-volume">
              <Icon name="volume" />
              <input
                aria-label="Monitor volume"
                type="range"
                min="0"
                max="1"
                step=".01"
                value={player.volume}
                onChange={(e) => player.setVolume(+e.target.value)}
              />
            </label>
            <button
              className="ab-export"
              disabled={!ready}
              onClick={() => data && saveWave(data, clip.name + ' - ' + labels[selected])}
            >
              <Icon name="download" />
              Export WAV
            </button>
          </div>
        </section>
        <div className="ab-bottom">
          <span role="status">
            {render.error ??
              (!source
                ? 'Add a voltage source in the schematic.'
                : !outputs.length
                  ? 'Connect an output node in the schematic.'
                  : !render.tracks.length
                    ? 'Rendering circuit · ' + Math.round(render.progress * 100) + '%'
                    : 'Audio ready · 1 V per full scale')}
          </span>
          {clip.detail !== 'Built-in loop' && (
            <button
              disabled={loading || recording}
              onClick={() => {
                onClip(demoClip());
                setMessage('');
              }}
            >
              Use demo loop
            </button>
          )}
          <span>Local audio · 30 s preview</span>
        </div>
      </main></>}
    </div>
  );
}
