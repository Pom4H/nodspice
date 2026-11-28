import { describe, expect, test } from 'bun:test';
import { cloneExample } from './examples';

describe('hardware wallet power example', () => {
  test('uses resistive loads behind the display and signing switches', () => {
    const circuit = cloneExample('hardware-wallet-power');
    const byId = new Map(circuit.components.map((component) => [component.id, component]));

    expect(byId.get('r-mcu-active')).toMatchObject({
      kind: 'resistor',
      properties: { resistance: 73.3 },
    });
    expect(byId.get('r-mcu-sleep')).toMatchObject({
      kind: 'resistor',
      properties: { resistance: 33_000 },
    });
    expect(byId.get('s-mcu-active')).toMatchObject({
      kind: 'switch',
      properties: { closed: true, offResistance: 10e6 },
    });
    expect(byId.get('s-mcu-sleep')).toMatchObject({
      kind: 'switch',
      properties: { closed: false, offResistance: 10e6 },
    });
    expect(byId.get('r-display')).toMatchObject({
      kind: 'resistor',
      properties: { resistance: 150 },
    });
    expect(byId.get('r-sign')).toMatchObject({
      kind: 'resistor',
      properties: { resistance: 183.3 },
    });
    expect(byId.get('s-display')).toMatchObject({
      kind: 'switch',
      properties: { closed: true, offResistance: 10e6 },
    });
    expect(byId.get('s-sign')).toMatchObject({
      kind: 'switch',
      properties: { closed: false, offResistance: 10e6 },
    });

    expect(circuit.components.filter((component) => component.kind === 'currentSource')).toHaveLength(0);
  });

  test('connects each switched load between its switch and ground', () => {
    const circuit = cloneExample('hardware-wallet-power');
    const endpoints = new Set(
      circuit.wires.map(
        (wire) => `${wire.from.componentId}.${wire.from.portId}->${wire.to.componentId}.${wire.to.portId}`,
      ),
    );

    expect(endpoints).toContain('s-mcu-active.b->r-mcu-active.a');
    expect(endpoints).toContain('r-mcu-active.b->g-wallet.gnd');
    expect(endpoints).toContain('s-mcu-sleep.b->r-mcu-sleep.a');
    expect(endpoints).toContain('r-mcu-sleep.b->g-wallet.gnd');
    expect(endpoints).toContain('s-display.b->r-display.a');
    expect(endpoints).toContain('r-display.b->g-wallet.gnd');
    expect(endpoints).toContain('s-sign.b->r-sign.a');
    expect(endpoints).toContain('r-sign.b->g-wallet.gnd');
  });
});

import { compileCircuit } from './netlist';

test('DraftDrive exposes three distinct, driven op-amp outputs', () => {
  const doc = cloneExample('draftdrive');
  const c = compileCircuit(doc);
  expect(c.diagnostics).toEqual([]);
  const amps = c.input.elements.filter(e => e.type === 'vcvs').filter(e => !e.tempoBpm);
  expect(amps).toHaveLength(4);
  expect(new Set(doc.audioProbes?.filter(p=>p.portId === 'out').map(p=>c.portToNode[p.componentId+':'+p.portId])).size).toBe(3);
  expect(amps.find(e=>e.id==='U3')?.controlNegative).toBe(c.portToNode['U3:out']);
  expect(amps.find(e=>e.id==='U4')?.controlNegative).toBe(c.portToNode['U4:out']);
});

test('DraftDrive pedal wiper sweeps between the input and low-pass output', () => {
  const doc = cloneExample('draftdrive');
  const pedal = doc.components.find(p => p.kind === 'potentiometer');
  if (!pedal || pedal.kind !== 'potentiometer') throw new Error('Missing pedal');
  for (const position of [0, 25, 50, 100]) {
    pedal.properties.position = position;
    const { input, portToNode } = compileCircuit(doc);
    for (const [side, pin, fraction] of [
      ['a', 'Vin:positive', position / 100], ['b', 'U3:out', 1 - position / 100],
    ] as const) {
      expect(input.elements.find(e => e.id === pedal.id + ':' + side)).toMatchObject({
        type: 'resistor', a: portToNode[pin], b: pedal.id + ':tone',
        resistance: Math.max(0.001, fraction * pedal.properties.resistance),
      });
    }
  }
});

test('bypass routes A to the wiper and preserves the active setting', () => {
  const doc = cloneExample('draftdrive');
  const pot = doc.components.find(p => p.kind === 'potentiometer');
  if (!pot || pot.kind !== 'potentiometer') throw new Error('Missing pedal');
  pot.properties.position = 72;
  const active = compileCircuit(doc).input;
  pot.properties.bypassed = true;
  const { input, portToNode } = compileCircuit(doc);
  expect(input.elements.find(e => e.id === pot.id + ':a')).toMatchObject({
    a: portToNode['Vin:positive'], b: portToNode[pot.id + ':wiper'], resistance: 0.001,
  });
  expect(input.elements.some(e => e.id === pot.id + ':b')).toBe(false);
  pot.properties.bypassed = false;
  expect(compileCircuit(doc).input).toEqual(active);
});
