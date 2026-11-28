use nodspice_solver::{CircuitInput, Element, SolveOptions, simulate_driven};
use std::{
    env,
    f64::consts::TAU,
    fs,
    io::{self, Write},
};

fn tone(time: f64) -> f64 {
    let (start, frequency) = if time < 0.05 {
        (0.0, 100.0)
    } else if time < 0.10 {
        (0.05, 600.0)
    } else {
        (0.10, 5000.0)
    };
    0.1 * (TAU * frequency * (time - start)).sin()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = env::args().nth(1).ok_or("expected DraftDrive.cir")?;
    let mut elements = Vec::new();
    for line in fs::read_to_string(path)?.lines().skip(1) {
        let w: Vec<_> = line.split_whitespace().collect();
        if w.is_empty() || w[0].starts_with(['*', '.']) {
            continue;
        }
        let id = w[0].to_owned();
        elements.push(match w[0].as_bytes()[0] {
            b'R' => Element::Resistor {
                id,
                a: w[1].into(),
                b: w[2].into(),
                resistance: w[3].parse()?,
            },
            b'C' => Element::Capacitor {
                id,
                a: w[1].into(),
                b: w[2].into(),
                capacitance: w[3].parse()?,
            },
            b'E' => Element::Vcvs {
                id,
                positive: w[1].into(),
                negative: w[2].into(),
                control_positive: w[3].into(),
                control_negative: w[4].into(),
                gain: w[5].parse()?,
                tempo_bpm: None,
            },
            b'V' | b'B' if w[0] == "Vtest" || w[0] == "Btones" => Element::VoltageSource {
                id,
                positive: w[1].into(),
                negative: w[2].into(),
                voltage: 0.0,
            },
            _ => return Err(format!("unknown element: {line}").into()),
        });
    }
    let source = elements
        .iter()
        .position(|e| e.id() == "Btones")
        .ok_or("missing Btones")?;
    let input = CircuitInput {
        ground: "0".into(),
        elements,
        options: SolveOptions::default(),
    };
    let dt = 0.5e-6;
    let result = simulate_driven(&input, dt, 300000, |elements, time| {
        if let Element::VoltageSource { voltage, .. } = &mut elements[source] {
            *voltage = tone(time);
        }
    })?;
    assert!(result.converged && result.warnings.is_empty());
    let mut out = io::BufWriter::new(io::stdout().lock());
    writeln!(out, "time_s,buf_V,low_V,lp2_V,mid_V,high_V")?;
    for i in (0..result.times.len()).step_by(4) {
        write!(out, "{:.9}", result.times[i])?;
        for name in ["buf", "low", "lp2", "mid", "high"] {
            write!(out, ",{:.10}", result.node_voltages[name][i])?;
        }
        writeln!(out)?;
    }
    Ok(())
}
