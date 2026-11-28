import type { CircuitComponent, CircuitDocument, TerminalRef, Wire } from './types';

// Stage positions are schematic coordinates. Net names only group editor wires.
const components: CircuitComponent[] = [];
const nets = new Map<string, TerminalRef[]>();
function add(part: CircuitComponent, terminals: Record<string, string>) {
  components.push(part);
  for (const [portId, net] of Object.entries(terminals)) {
    const pins = nets.get(net) ?? [];
    pins.push({ componentId: part.id, portId });
    nets.set(net, pins);
  }
}
function r(id: string, x: number, y: number, resistance: number, a: string, b: string) {
  add({ id, label: id, kind: 'resistor', x, y, properties: { resistance } }, { a, b });
}
function c(id: string, x: number, y: number, capacitance: number, a: string, b: string) {
  add({ id, label: id, kind: 'capacitor', x, y, properties: { capacitance } }, { a, b });
}
function op(id: string, x: number, y: number, plus: string, minus: string, out: string) {
  add({ id, label: id, kind: 'opamp', x, y, properties: { gain: 1e6 } }, { plus, minus, out });
}
add(
  {
    id: 'Vin',
    label: 'Audio in',
    kind: 'voltageSource',
    x: 70,
    y: 380,
    properties: { voltage: 0 },
  },
  { positive: 'buf', negative: '0' },
);
r('R1', 250, 120, 9100, 'buf', 'a');
r('R5', 440, 120, 9100, 'a', 'p3');
c('C5', 440, 0, 100e-9, 'a', 'low');
c('C2', 610, 240, 47e-9, 'p3', '0');
op('U3', 650, 105, 'p3', 'low', 'low');
r('R6', 250, 480, 7500, 'buf', 'b');
r('R7', 440, 480, 7500, 'b', 'p4');
c('C7', 440, 360, 22e-9, 'b', 'lp2');
c('C6', 610, 610, 10e-9, 'p4', '0');
op('U4', 650, 465, 'p4', 'lp2', 'lp2');
r('R13', 870, 120, 1e4, 'low', 'm5');
r('R15', 1070, 0, 1e4, 'm5', 'mid');
r('R14', 870, 250, 1e4, 'lp2', 'p5');
r('R19', 1070, 300, 1e4, 'p5', '0');
op('U5', 1270, 130, 'p5', 'm5', 'mid');
r('R16', 870, 480, 1e4, 'lp2', 'm6');
r('R18', 1070, 380, 1e4, 'm6', 'high');
r('R17', 870, 630, 1e4, 'buf', 'p6');
r('R20', 1070, 680, 1e4, 'p6', '0');
op('U6', 1270, 500, 'p6', 'm6', 'high');
add({ id: 'GND', label: 'Vref', kind: 'ground', x: 660, y: 785, properties: {} }, { gnd: '0' });
// The treadle blends the buffered input and the U3 low-pass output.
add({
  id: 'RV1', label: 'Tone Tremolo', kind: 'potentiometer', x: 209, y: 234,
  properties: { resistance: 100_000, position: 50, tempo: 120 },
}, { a: 'buf', b: 'low', wiper: 'pedal' });
const wires: Wire[] = [];
for (const [net, pins] of nets) {
  const [from, ...others] = pins;
  others.forEach((to, i) => wires.push({ id: net + '-' + i, from, to }));
}
export const draftDrive: CircuitDocument = {
  version: 1,
  name: 'DraftDrive',
  analysis: { mode: 'dc' },
  components,
  wires,
  audioProbes: [
    { componentId: 'RV1', portId: 'wiper', label: 'Pedal out' },
    { componentId: 'U3', portId: 'out', label: 'Low' },
    { componentId: 'U5', portId: 'out', label: 'Mid' },
    { componentId: 'U6', portId: 'out', label: 'High' },
  ],
};
