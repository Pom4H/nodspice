import { useRef, useState } from 'react';
import type { PedalPot } from '../domain/types';
import './pedal.css';

type Props = { pedal: PedalPot; onUpdate: (part: PedalPot) => void };

export function PedalControl({ pedal, onUpdate }: Props) {
  const { position, tempo = 120, bypassed = false } = pedal.properties;
  const taps = useRef<number[]>([]);
  const [waiting, setWaiting] = useState(false);
  function update(change: Partial<PedalPot['properties']>) {
    onUpdate({ ...pedal, properties: { ...pedal.properties, ...change } });
  }
  function tap() {
    const now = performance.now();
    const last = taps.current.at(-1);
    if (last === undefined || now - last > 1500) taps.current = [];
    else if (now - last < 240) return;
    taps.current = [...taps.current.slice(-4), now];
    const count = taps.current.length - 1;
    setWaiting(!count);
    if (count) update({ tempo: Math.min(240, Math.max(40, Math.round(60_000 * count / (now - taps.current[0])))) });
  }
  const tone = 100 - position;
  return (
    <div className="pedal-controls" data-bypassed={bypassed}>
      <label className="pedal-param">
        <span><strong>Tone</strong><b>{tone}%</b></span>
        <input aria-label="Tone" type="range" min="0" max="100" value={tone}
          aria-valuetext={tone + ' percent brightness'} onChange={e => update({ position: 100 - e.currentTarget.valueAsNumber })} />
        <small><span>Темнее</span><span>Ярче</span></small>
      </label>
      <label className="pedal-param">
        <span><strong>Tempo</strong><b>{pedal.properties.tempo === undefined ? 'Off' : tempo + ' BPM'}</b></span>
        <input aria-label="Tempo" type="range" min="40" max="240" value={tempo}
          aria-valuetext={tempo + ' beats per minute'} onChange={e => {
            taps.current = []; setWaiting(false); update({ tempo: e.currentTarget.valueAsNumber });
          }} />
        <small><span>40</span><span>240</span></small>
      </label>
      <div className="pedal-actions">
        <button type="button" className="pedal-tap" aria-label="Настучать темп" title="Нажмите дважды или больше в такт" onClick={tap}>
          {waiting ? 'Ещё раз' : 'Настучать темп'}
        </button>
        <button type="button" className="pedal-switch" aria-label="Обход эффекта" aria-pressed={bypassed}
          onClick={() => update({ bypassed: !bypassed })}>
          <i aria-hidden="true" />{bypassed ? 'Обход включён' : 'Обход'}
        </button>
      </div>
    </div>
  );
}
