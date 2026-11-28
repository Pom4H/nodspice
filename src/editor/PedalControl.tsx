import type { CSSProperties, PointerEvent } from 'react';
import './pedal.css';

type Props = { value: number; onChange: (value: number) => void; tone?: boolean };

export function PedalControl({ value, onChange, tone = false }: Props) {
  function setFromTreadle(event: PointerEvent<HTMLSpanElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    onChange(Math.max(0, Math.min(100, Math.round(100 * (rect.bottom - event.clientY) / rect.height))));
  }
  return (
    <label className="pedal-control" style={{ '--travel': value + '%' } as CSSProperties}>
      <span className="pedal-treadle" aria-hidden="true" title="Drag up for more intensity"
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          setFromTreadle(event);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setFromTreadle(event);
        }}>
        <i style={{ transform: 'perspective(90px) rotateX(' + (25 - value / 2) + 'deg)' }} />
      </span>
      <span className="pedal-track">
        <span className="pedal-heading">
          <strong>{tone ? 'Tone pedal' : 'Pedal intensity'}</strong><b>{value}%</b>
        </span>
        <input type="range" min="0" max="100" step="1" value={value}
          aria-label="Pedal intensity" aria-valuetext={value + ' percent'}
          onChange={e => onChange(e.currentTarget.valueAsNumber)} />
        <span className="pedal-ends"><span>{tone ? 'Dry' : 'Heel · A'}</span><span>{tone ? 'Low-pass' : 'Toe · B'}</span></span>
      </span>
    </label>
  );
}
