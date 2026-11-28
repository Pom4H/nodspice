import type {
  SolveResult,
  SolverCircuitInput,
  TransientResult,
} from '../domain/types';

type WasmSolverModule = {
  default: (input?: { module_or_path: URL }) => Promise<unknown>;
  AudioProcessor: new (input: SolverCircuitInput, source: string, probes: string[], rate: number) => {
    process(samples: Float32Array): Float32Array; free(): void;
  };
  engine_version: () => string;
  solve_dc: (input: SolverCircuitInput) => SolveResult;
  simulate_transient: (
    input: SolverCircuitInput,
    timestep: number,
    steps: number,
  ) => TransientResult;
};

let modulePromise: Promise<WasmSolverModule> | null = null;

async function loadModule(): Promise<WasmSolverModule> {
  if (!modulePromise) {
    modulePromise = import('../wasm/pkg/nodspice_solver.js').then(async (module) => {
      const typed = module as unknown as WasmSolverModule;
      // The dev HMR bundle rewrites import.meta.url to the source file path.
      // Both the page and the audio worker serve their WASM alongside the entry.
      await typed.default({module_or_path: new URL('nodspice_solver_bg.wasm',globalThis.location.href)});
      return typed;
    });
  }
  return modulePromise;
}

export async function solverVersion(): Promise<string> {
  return (await loadModule()).engine_version();
}

export async function solveDc(input: SolverCircuitInput): Promise<SolveResult> {
  return (await loadModule()).solve_dc(input);
}

export async function simulateTransient(
  input: SolverCircuitInput,
  timestep: number,
  steps: number,
): Promise<TransientResult> {
  return (await loadModule()).simulate_transient(input, timestep, steps);
}

export async function audioProcessor(input: SolverCircuitInput, source: string, probes: string[], rate: number) {
  const { AudioProcessor } = await loadModule();
  return new AudioProcessor(input, source, probes, rate);
}
