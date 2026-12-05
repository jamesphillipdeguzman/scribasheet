import { describe, expect, it } from "vitest";
import parityFixtures from "../../../tests/fixtures/quantization/parity_fixtures.json";
import { quantizeMusicalNotes } from "@/features/editor/intelligentQuantizer";

interface ParityFixtureFile {
  fixtures: Array<{
    name: string;
    tempo_bpm: number;
    time_signature: string;
    allow_triplets?: boolean;
    notes: Array<{
      pitch_midi: number;
      onset_sec: number;
      offset_sec: number;
      velocity?: number;
      staff?: number;
      voice?: string;
    }>;
    expected: Array<{
      pitch_midi: number;
      onset_beat: number;
      duration_beats: number;
      measure_index: number;
      beat_in_measure: number;
      ties: number;
    }>;
  }>;
}

describe("IntelligentQuantizer Frontend/Backend Parity & Core Rules", () => {
  it("matches all shared quantization parity fixtures", () => {
    const parsed = parityFixtures as ParityFixtureFile;
    expect(parsed.fixtures.length).toBeGreaterThanOrEqual(5);

    for (const fx of parsed.fixtures) {
      const out = quantizeMusicalNotes(
        fx.notes.map((n) => ({
          pitchMidi: n.pitch_midi,
          onsetSec: n.onset_sec,
          offsetSec: n.offset_sec,
          velocity: n.velocity,
          staff: n.staff,
          voice: n.voice,
        })),
        {
          tempoBpm: fx.tempo_bpm,
          timeSignature: fx.time_signature,
          allowTriplets: Boolean(fx.allow_triplets),
        },
      );
      expect(out.length, fx.name).toBe(fx.expected.length);
      for (let i = 0; i < out.length; i++) {
        const got = out[i];
        const exp = fx.expected[i];
        expect(got.pitchMidi, fx.name).toBe(exp.pitch_midi);
        expect(got.onsetBeat, fx.name).toBeCloseTo(exp.onset_beat, 4);
        expect(got.durationBeats, fx.name).toBeCloseTo(exp.duration_beats, 4);
        expect(got.measureIndex, fx.name).toBe(exp.measure_index);
        expect(got.beatInMeasure, fx.name).toBeCloseTo(exp.beat_in_measure, 4);
        expect(got.tieSegments.length, fx.name).toBe(exp.ties);
      }
    }
  });

  it("is strictly velocity-independent across 30, 60, 90, 110, 127 and preserves intentional 16th pickups", () => {
    const velocities = [30, 60, 90, 110, 127];
    let baseline: string | null = null;
    for (const vel of velocities) {
      const out = quantizeMusicalNotes(
        [
          { pitchMidi: 60, onsetSec: 0.0, offsetSec: 0.455, velocity: vel },
          { pitchMidi: 62, onsetSec: 0.455, offsetSec: 1.06, velocity: vel },
          { pitchMidi: 64, onsetSec: 1.06, offsetSec: 1.545, velocity: vel },
          { pitchMidi: 65, onsetSec: 1.595, offsetSec: 2.01, velocity: vel },
        ],
        { tempoBpm: 120, timeSignature: "4/4" },
      );
      const sig = JSON.stringify(out.map((n) => [n.onsetBeat, n.durationBeats, n.measureIndex]));
      if (baseline === null) baseline = sig;
      else expect(sig).toBe(baseline);
      expect(out.map((n) => n.onsetBeat)).toEqual([0, 1, 2, 3]);
    }

    // Genuine 16th-note pickup at 3.75 beats (1.875s @ 120 BPM) remains on 3.75 with 0.25 duration
    const pickup = quantizeMusicalNotes(
      [
        { pitchMidi: 67, onsetSec: 1.875, offsetSec: 2.0 },
        { pitchMidi: 72, onsetSec: 2.0, offsetSec: 2.5 },
      ],
      { tempoBpm: 120, timeSignature: "4/4" },
    );
    expect(pickup[0].onsetBeat).toBe(3.75);
    expect(pickup[0].durationBeats).toBe(0.25);
    expect(pickup[1].onsetBeat).toBe(4.0);
    expect(pickup[1].measureIndex).toBe(1);
  });
});
