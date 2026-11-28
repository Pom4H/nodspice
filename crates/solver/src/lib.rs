mod model;
mod solver;

pub use model::{CircuitInput, Element, SolveOptions, SolveResult, TransientResult};
pub use solver::{
    SolverError, simulate_driven, simulate_transient as simulate_transient_native,
    solve_dc as solve_dc_native,
};
use wasm_bindgen::prelude::*;

fn serialize<T: serde::Serialize>(value: &T) -> Result<JsValue, JsValue> {
    let serializer = serde_wasm_bindgen::Serializer::new().serialize_maps_as_objects(true);
    value
        .serialize(&serializer)
        .map_err(|error| JsValue::from_str(&error.to_string()))
}

#[wasm_bindgen]
pub fn engine_version() -> String {
    env!("CARGO_PKG_VERSION").to_owned()
}

#[wasm_bindgen]
pub fn solve_dc(input: JsValue) -> Result<JsValue, JsValue> {
    let input: CircuitInput = serde_wasm_bindgen::from_value(input)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let result = solver::solve_dc(&input).map_err(|error| JsValue::from_str(&error.to_string()))?;
    serialize(&result)
}

#[wasm_bindgen]
pub fn simulate_transient(input: JsValue, timestep: f64, steps: usize) -> Result<JsValue, JsValue> {
    let input: CircuitInput = serde_wasm_bindgen::from_value(input)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    let result = solver::simulate_transient(&input, timestep, steps)
        .map_err(|error| JsValue::from_str(&error.to_string()))?;
    serialize(&result)
}

pub use solver::audio::AudioRender;

#[wasm_bindgen]
pub struct AudioProcessor {
    render: AudioRender,
    input: Vec<f32>,
    output: Vec<f32>,
}

#[wasm_bindgen]
impl AudioProcessor {
    #[wasm_bindgen(constructor)]
    pub fn new(
        input: JsValue,
        source: &str,
        probes: Vec<String>,
        rate: f64,
    ) -> Result<AudioProcessor, JsValue> {
        let circuit =
            serde_wasm_bindgen::from_value(input).map_err(|e| JsValue::from_str(&e.to_string()))?;
        AudioRender::new(circuit, source, probes, rate)
            .map(|render| Self {
                render,
                input: Vec::new(),
                output: Vec::new(),
            })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
    // The live worklet writes into reusable buffers in WASM memory. The clip
    // worker keeps the allocating process() API for transferable results.
    pub fn prepare_quantum(&mut self, frames: usize) {
        self.input.resize(frames, 0.0);
        self.output.resize(frames * self.render.channels(), 0.0);
    }
    pub fn inherit_phases(&mut self, previous: &AudioProcessor) {
        self.render.inherit_phases(&previous.render);
    }
    pub fn input_ptr(&self) -> *const f32 {
        self.input.as_ptr()
    }
    pub fn output_ptr(&self) -> *const f32 {
        self.output.as_ptr()
    }
    pub fn process_quantum(&mut self) -> Result<(), JsValue> {
        self.render
            .process_into(&self.input, &mut self.output)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
    pub fn process(&mut self, samples: &[f32]) -> Result<Vec<f32>, JsValue> {
        self.render
            .process(samples)
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}
