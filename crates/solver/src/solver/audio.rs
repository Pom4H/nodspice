//! A mono voltage drive superimposed on the circuit's DC operating point.
use super::*;

pub struct AudioRender {
    circuit: CircuitInput,
    topology: Topology,
    source: usize,
    bias: f64,
    dt: f64,
    probes: Vec<String>,
    baseline: Vec<f64>,
    caps: Vec<(String, String, String)>,
    history: BTreeMap<String, f64>,
    guess: Vec<f64>,
    // For a linear network a timestep is exactly a linear map of drive and
    // previous capacitor voltages. Obtain each column using the same MNA stamps.
    rows: Option<Vec<Vec<f64>>>,
    state: Vec<f64>,
    next: Vec<f64>,
}

impl AudioRender {
    pub fn new(
        mut circuit: CircuitInput,
        source_id: &str,
        probes: Vec<String>,
        rate: f64,
    ) -> Result<Self, SolverError> {
        validate(&circuit)?;
        if !(8000.0..=192000.0).contains(&rate) || probes.is_empty() || probes.len() > 8 {
            return Err(SolverError::InvalidValue(
                "audio sample rate or output count".into(),
            ));
        }
        let source = circuit
            .elements
            .iter()
            .position(|e| matches!(e, Element::VoltageSource { id, .. } if id == source_id))
            .ok_or_else(|| SolverError::InvalidValue("audio input voltage source".into()))?;
        let bias = match circuit.elements[source] {
            Element::VoltageSource { voltage, .. } => voltage,
            _ => unreachable!(),
        };
        let topo = topology(&circuit);
        if probes.iter().any(|p| !topo.node_index.contains_key(p)) {
            return Err(SolverError::InvalidValue("audio output node".into()));
        }
        let mut guess = vec![0.0; topo.nodes.len() + topo.voltage_sources.len()];
        let dc = solve_step(&circuit, &topo, &mut guess, None, None, false)?;
        if !dc.converged {
            return Err(SolverError::AudioConvergence);
        }
        let baseline = probes.iter().map(|p| dc.voltages[p]).collect();
        let caps: Vec<_> = circuit
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Capacitor { id, a, b, .. } => Some((id.clone(), a.clone(), b.clone())),
                _ => None,
            })
            .collect();
        let history = caps
            .iter()
            .map(|(id, a, b)| (id.clone(), voltage_between(&dc.voltages, a, b)))
            .collect();
        let dt = 1.0 / rate;
        let nonlinear = circuit
            .elements
            .iter()
            .any(|e| matches!(e, Element::Diode { .. }));
        let mut rows = None;
        if !nonlinear {
            for e in &mut circuit.elements {
                match e {
                    Element::VoltageSource { voltage, .. } => *voltage = 0.0,
                    Element::CurrentSource { current, .. } => *current = 0.0,
                    _ => {}
                }
            }
            let n = caps.len();
            let mut matrix = vec![vec![0.0; n + 1]; n + probes.len()];
            for col in 0..=n {
                if let Element::VoltageSource { voltage, .. } = &mut circuit.elements[source] {
                    *voltage = if col == n { 1.0 } else { 0.0 };
                }
                let initial = caps
                    .get(col)
                    .map(|(id, _, _)| (id.clone(), 1.0))
                    .into_iter()
                    .collect();
                let step =
                    solve_step(&circuit, &topo, &mut guess, Some(dt), Some(&initial), false)?;
                for (i, (_, a, b)) in caps.iter().enumerate() {
                    matrix[i][col] = voltage_between(&step.voltages, a, b);
                }
                for (i, p) in probes.iter().enumerate() {
                    matrix[n + i][col] = step.voltages[p];
                }
            }
            rows = Some(matrix);
        }
        let n = caps.len();
        let next = vec![0.0; n + probes.len()];
        Ok(Self {
            circuit,
            topology: topo,
            source,
            bias,
            dt,
            probes,
            baseline,
            caps,
            history,
            guess,
            rows,
            state: vec![0.0; n + 1],
            next,
        })
    }

    /// Planar output, in volts relative to the quiescent operating point.
    pub fn process(&mut self, samples: &[f32]) -> Result<Vec<f32>, SolverError> {
        let mut output = vec![0.0; samples.len() * self.probes.len()];
        self.process_into(samples, &mut output)?;
        Ok(output)
    }

    pub fn channels(&self) -> usize {
        self.probes.len()
    }

    pub fn process_into(&mut self, samples: &[f32], output: &mut [f32]) -> Result<(), SolverError> {
        let frames = samples.len();
        if frames.checked_mul(self.channels()) != Some(output.len()) {
            return Err(SolverError::InvalidValue(
                "audio output buffer length".into(),
            ));
        }
        for (frame, &sample) in samples.iter().enumerate() {
            if !sample.is_finite() {
                return Err(SolverError::InvalidValue("audio sample".into()));
            }
            if let Some(rows) = &self.rows {
                let n = self.caps.len();
                self.state[n] = sample as f64;
                for (value, row) in self.next.iter_mut().zip(rows) {
                    *value = row.iter().zip(&self.state).map(|(a, b)| a * b).sum();
                }
                self.state[..n].copy_from_slice(&self.next[..n]);
                for (i, &v) in self.next[n..].iter().enumerate() {
                    output[i * frames + frame] = v as f32;
                }
            } else {
                if let Element::VoltageSource { voltage, .. } =
                    &mut self.circuit.elements[self.source]
                {
                    *voltage = self.bias + sample as f64;
                }
                let step = solve_step(
                    &self.circuit,
                    &self.topology,
                    &mut self.guess,
                    Some(self.dt),
                    Some(&self.history),
                    false,
                )?;
                if !step.converged {
                    return Err(SolverError::AudioConvergence);
                }
                for (id, a, b) in &self.caps {
                    *self.history.get_mut(id).unwrap() = voltage_between(&step.voltages, a, b);
                }
                for (i, p) in self.probes.iter().enumerate() {
                    output[i * frames + frame] = (step.voltages[p] - self.baseline[i]) as f32;
                }
            }
        }
        if output.iter().any(|x| !x.is_finite()) {
            return Err(SolverError::AudioConvergence);
        }
        Ok(())
    }
}
