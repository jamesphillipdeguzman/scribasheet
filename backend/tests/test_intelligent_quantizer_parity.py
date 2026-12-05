"""Tests for backend intelligent_quantizer and shared parity fixtures."""

from __future__ import annotations

import json
from pathlib import Path

from app.notation.intelligent_quantizer import (
    RawQuantizerNoteInput,
    quantize_musical_notes,
)

FIXTURE_PATH = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "quantization" / "parity_fixtures.json"


def test_shared_quantization_parity_fixtures() -> None:
    data = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    for fx in data["fixtures"]:
        raw = [
            RawQuantizerNoteInput(
                pitch_midi=n["pitch_midi"],
                onset_sec=n["onset_sec"],
                offset_sec=n["offset_sec"],
                velocity=n.get("velocity", 85),
                staff=n.get("staff", 1),
                voice=n.get("voice", "1"),
            )
            for n in fx["notes"]
        ]
        out = quantize_musical_notes(
            raw,
            tempo_bpm=fx["tempo_bpm"],
            time_signature=fx["time_signature"],
            allow_triplets=fx.get("allow_triplets", False),
        )
        assert len(out) == len(fx["expected"]), f"{fx['name']}: length mismatch"
        for got, exp in zip(out, fx["expected"], strict=True):
            assert got.pitch_midi == exp["pitch_midi"], fx["name"]
            assert abs(got.onset_beat - exp["onset_beat"]) < 1e-4, f"{fx['name']}: onset {got.onset_beat} != {exp['onset_beat']}"
            assert abs(got.duration_beats - exp["duration_beats"]) < 1e-4, f"{fx['name']}: dur {got.duration_beats} != {exp['duration_beats']}"
            assert got.measure_index == exp["measure_index"], fx["name"]
            assert abs(got.beat_in_measure - exp["beat_in_measure"]) < 1e-4, fx["name"]
            assert len(got.tie_segments) == exp["ties"], fx["name"]


def test_velocity_independence_and_drift_recovery() -> None:
    # Identical timing with velocities 30, 60, 90, 110, 127 must yield identical rhythms
    velocities = [30, 60, 90, 110, 127]
    baseline = None
    for vel in velocities:
        raw = [
            RawQuantizerNoteInput(pitch_midi=60, onset_sec=0.000, offset_sec=0.455, velocity=vel),
            RawQuantizerNoteInput(pitch_midi=62, onset_sec=0.455, offset_sec=1.060, velocity=vel),
            RawQuantizerNoteInput(pitch_midi=64, onset_sec=1.060, offset_sec=1.545, velocity=vel),
            RawQuantizerNoteInput(pitch_midi=65, onset_sec=1.595, offset_sec=2.010, velocity=vel),
        ]
        res = quantize_musical_notes(raw, tempo_bpm=120.0, time_signature="4/4")
        sig = [(r.onset_beat, r.duration_beats, r.measure_index) for r in res]
        if baseline is None:
            baseline = sig
        else:
            assert sig == baseline

    # Gradually rushing performance across 4 measures stays barline-aligned
    rushing = [
        RawQuantizerNoteInput(
            pitch_midi=60 + (i % 4),
            onset_sec=i * 0.5 - min(0.08, i * 0.005),
            offset_sec=(i + 1) * 0.5 - min(0.08, i * 0.005) - 0.02,
            velocity=85,
        )
        for i in range(16)
    ]
    rushed_out = quantize_musical_notes(rushing, tempo_bpm=120.0, time_signature="4/4")
    assert [n.onset_beat for n in rushed_out] == [float(i) for i in range(16)]
    assert [n.measure_index for n in rushed_out] == [i // 4 for i in range(16)]


def test_backend_pipeline_build_score_and_idempotency() -> None:
    import xml.etree.ElementTree as ET
    from app.notation.arrangement import simplify_arrangement
    from app.notation.generator import build_score_data, score_data_to_musicxml
    from app.transcription.base import DetectedNote

    detected = [
        DetectedNote(pitch_midi=60, onset_sec=0.000, offset_sec=0.455, velocity=85, confidence=0.92),
        DetectedNote(pitch_midi=62, onset_sec=0.455, offset_sec=1.060, velocity=85, confidence=0.91),
        DetectedNote(pitch_midi=64, onset_sec=1.060, offset_sec=1.545, velocity=85, confidence=0.93),
        DetectedNote(pitch_midi=65, onset_sec=1.595, offset_sec=2.010, velocity=85, confidence=0.90),
    ]

    arr1 = simplify_arrangement(detected, tempo_bpm=120.0, arrangement_detail="balanced", time_signature="4/4")
    score1 = build_score_data(
        title="Quantizer Pipeline",
        detected_notes=arr1.notes,
        tempo_bpm=120.0,
        tempo_estimated=False,
        time_signature="4/4",
        time_signature_estimated=False,
        key_signature="C major",
        key_signature_estimated=False,
        duration_seconds=2.5,
        instrument="piano",
    )
    xml1 = score_data_to_musicxml(score1)
    root1 = ET.fromstring(xml1)
    assert root1.find("./part/measure[@number='1']") is not None

    # Repeated arrangement + build_score_data is idempotent on rhythmic onset/offset
    re_detected = [
        DetectedNote(
            pitch_midi=n.pitch_midi,
            onset_sec=n.onset_sec,
            offset_sec=n.offset_sec,
            velocity=n.velocity,
            confidence=n.confidence or 0.9,
        )
        for n in score1.notes
    ]
    arr2 = simplify_arrangement(re_detected, tempo_bpm=120.0, arrangement_detail="balanced", time_signature="4/4")
    score2 = build_score_data(
        title="Quantizer Pipeline",
        detected_notes=arr2.notes,
        tempo_bpm=120.0,
        tempo_estimated=False,
        time_signature="4/4",
        time_signature_estimated=False,
        key_signature="C major",
        key_signature_estimated=False,
        duration_seconds=2.5,
        instrument="piano",
    )
    assert [(n.onset_sec, n.offset_sec, n.pitch_midi) for n in score2.notes] == [
        (n.onset_sec, n.offset_sec, n.pitch_midi) for n in score1.notes
    ]
