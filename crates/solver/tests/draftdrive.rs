use approx::assert_abs_diff_eq;
use nodspice_solver::{CircuitInput, Element, SolveOptions, simulate_driven};

#[test]
fn differential_source_tracks_each_driven_sample_with_the_correct_polarity() {
    let source = |id: &str, positive: &str, voltage: f64| Element::VoltageSource {
        id: id.into(),
        positive: positive.into(),
        negative: "0".into(),
        voltage,
    };
    let input = CircuitInput {
        ground: "0".into(),
        elements: vec![
            source("Vin", "in", 0.0),
            source("Vref", "ref", 0.25),
            Element::Vcvs {
                id: "E".into(),
                positive: "out".into(),
                negative: "ref".into(),
                control_positive: "in".into(),
                control_negative: "ref".into(),
                gain: 2.0,
                tempo_bpm: None,
            },
        ],
        options: SolveOptions::default(),
    };
    let result = simulate_driven(&input, 0.1, 5, |elements, time| {
        if let Element::VoltageSource { voltage, .. } = &mut elements[0] {
            *voltage = 0.3 + time;
        }
    })
    .unwrap();
    assert!(result.converged);
    for (&time, &out) in result.times.iter().zip(&result.node_voltages["out"]) {
        assert_abs_diff_eq!(out, 0.35 + 2.0 * time, epsilon = 1e-10);
    }
}

#[test]
fn audio_preserves_rc_state_across_blocks_and_removes_dc() {
    use nodspice_solver::AudioRender;
    let circuit = CircuitInput {
        ground: "0".into(),
        options: SolveOptions::default(),
        elements: vec![
            Element::VoltageSource {
                id: "v".into(),
                positive: "in".into(),
                negative: "0".into(),
                voltage: 3.0,
            },
            Element::Resistor {
                id: "r".into(),
                a: "in".into(),
                b: "out".into(),
                resistance: 1000.0,
            },
            Element::Capacitor {
                id: "c".into(),
                a: "out".into(),
                b: "0".into(),
                capacitance: 1e-6,
            },
        ],
    };
    let mut render =
        AudioRender::new(circuit, "v", vec!["in".into(), "out".into()], 10000.).unwrap();
    assert_eq!(render.process(&[0.0]).unwrap(), [0., 0.]);
    let a = render.process(&[1.0]).unwrap();
    let b = render.process(&[1.0]).unwrap();
    assert_abs_diff_eq!(a[1], 1. / 11., epsilon = 1e-6);
    assert_abs_diff_eq!(b[1], 21. / 121., epsilon = 1e-6);
}

#[test]
fn nonlinear_audio_uses_biased_diode_operating_point() {
    use nodspice_solver::{AudioRender, solve_dc_native};
    let mut circuit = CircuitInput {
        ground: "0".into(),
        options: SolveOptions::default(),
        elements: vec![
            Element::VoltageSource {
                id: "v".into(),
                positive: "in".into(),
                negative: "0".into(),
                voltage: 0.5,
            },
            Element::Resistor {
                id: "r".into(),
                a: "in".into(),
                b: "out".into(),
                resistance: 1000.0,
            },
            Element::Diode {
                id: "d".into(),
                anode: "out".into(),
                cathode: "0".into(),
                saturation_current: 1e-12,
                ideality: 1.0,
            },
        ],
    };
    let dc = solve_dc_native(&circuit).unwrap().node_voltages["out"];
    let mut audio = AudioRender::new(circuit.clone(), "v", vec!["out".into()], 48000.).unwrap();
    let values = audio.process(&[0.0, 0.25, -0.25]).unwrap();
    for (&drive, &sample) in [0., 0.25, -0.25].iter().zip(&values) {
        if let Element::VoltageSource { voltage, .. } = &mut circuit.elements[0] {
            *voltage = 0.5 + drive;
        }
        let expected = solve_dc_native(&circuit).unwrap().node_voltages["out"] - dc;
        assert_abs_diff_eq!(sample as f64, expected, epsilon = 1e-6);
    }
}

#[test]
fn realtime_quanta_match_a_continuous_rc_render() {
    use nodspice_solver::AudioRender;
    let circuit = CircuitInput {
        ground: "0".into(),
        options: SolveOptions::default(),
        elements: vec![
            Element::VoltageSource {
                id: "v".into(),
                positive: "in".into(),
                negative: "0".into(),
                voltage: 0.0,
            },
            Element::Resistor {
                id: "r".into(),
                a: "in".into(),
                b: "out".into(),
                resistance: 9100.0,
            },
            Element::Capacitor {
                id: "c".into(),
                a: "out".into(),
                b: "0".into(),
                capacitance: 47e-9,
            },
        ],
    };
    let make = || {
        AudioRender::new(
            circuit.clone(),
            "v",
            vec!["in".into(), "out".into()],
            48000.,
        )
        .unwrap()
    };
    let samples: Vec<_> = (0..777).map(|i| (i as f32 * 0.23).sin()).collect();
    let expected = make().process(&samples).unwrap();
    let mut live = make();
    let mut storage = [0f32; 256];
    for (index, chunk) in samples.chunks(128).enumerate() {
        let n = chunk.len();
        live.process_into(chunk, &mut storage[..n * 2]).unwrap();
        for bus in 0..2 {
            let at = bus * samples.len() + index * 128;
            assert_eq!(&storage[bus * n..(bus + 1) * n], &expected[at..at + n]);
        }
    }
    assert!(live.process_into(&[0.0], &mut []).is_err());
}

#[test]
fn tremolo_tracks_tempo_across_blocks_and_drives_downstream_components() {
    use nodspice_solver::AudioRender;
    for bpm in [60., 120., 180.] {
        let resistor = |id: &str, a: &str, b: &str| Element::Resistor {
            id: id.into(),
            a: a.into(),
            b: b.into(),
            resistance: 1000.0,
        };
        let circuit = CircuitInput {
            ground: "0".into(),
            options: SolveOptions::default(),
            elements: vec![
                Element::VoltageSource {
                    id: "vin".into(),
                    positive: "in".into(),
                    negative: "0".into(),
                    voltage: 0.0,
                },
                Element::Vcvs {
                    id: "pedal".into(),
                    positive: "out".into(),
                    negative: "0".into(),
                    control_positive: "in".into(),
                    control_negative: "0".into(),
                    gain: 1.0,
                    tempo_bpm: Some(bpm),
                },
                resistor("r1", "out", "tap"),
                resistor("r2", "tap", "0"),
            ],
        };
        let mut render = AudioRender::new(circuit, "vin", vec!["tap".into()], 8000.).unwrap();
        for block in 0..125 {
            let samples = render.process(&[1.; 128]).unwrap();
            for (i, v) in samples.iter().enumerate() {
                let phase = (128 * block + i) as f64 / 8000. * bpm / 60.;
                let gain = 0.65 + 0.35 * (phase * std::f64::consts::TAU).cos();
                assert_abs_diff_eq!(*v as f64, 0.5 * gain, epsilon = 1e-6);
            }
        }
    }
}
