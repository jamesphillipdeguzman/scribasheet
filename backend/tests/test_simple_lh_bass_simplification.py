"""Tests for Simple/Syllabic LH sustained bassline simplification across 1/8 quantization,
time signatures (3/4, 4/4, 6/8), measure boundaries, and Apply Arrangement.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET

from app.notation.arrangement import simplify_arrangement
from app.notation.generator import build_score_data, score_data_to_musicxml
from app.transcription.base import DetectedNote


def _auth_headers(client, email: str, password: str = "Password123!") -> dict[str, str]:
    client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "display_name": "BassTester"},
    )
    res = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert res.status_code == 200
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _assert_musicxml_measure_totals_valid(musicxml: str, expected_quarters_per_measure: float) -> None:
    root = ET.fromstring(musicxml)
    parts = root.findall("part")
    assert len(parts) >= 1
    for part in parts:
        divisions = 1
        for measure in part.findall("measure"):
            div_el = measure.find("./attributes/divisions")
            if div_el is not None and div_el.text:
                divisions = int(div_el.text)
            # Sum durations per staff (ignoring <chord/>)
            staff_totals: dict[str, float] = {}
            for note in measure.findall("note"):
                if note.find("chord") is not None:
                    continue
                dur_el = note.find("duration")
                if dur_el is None or not dur_el.text:
                    continue
                staff = (note.findtext("staff") or "1").strip()
                staff_totals[staff] = staff_totals.get(staff, 0.0) + (float(dur_el.text) / divisions)
            for staff, total_q in staff_totals.items():
                assert abs(total_q - expected_quarters_per_measure) < 1e-3, (
                    f"Measure {measure.get('number')} staff {staff} total={total_q} != {expected_quarters_per_measure}"
                )


def test_simple_mode_merges_artificial_repeated_lh_bass_while_preserving_balanced_and_detailed() -> None:
    # 120 BPM => 0.5s/beat, 0.25s = 1/8 note
    notes = [
        # 4 consecutive artificial 1/8 fragments of C2 (MIDI 36) in Measure 1 (decaying vel/conf)
        DetectedNote(pitch_midi=36, onset_sec=0.00, offset_sec=0.24, velocity=86, confidence=0.88),
        DetectedNote(pitch_midi=36, onset_sec=0.25, offset_sec=0.49, velocity=78, confidence=0.80),
        DetectedNote(pitch_midi=36, onset_sec=0.50, offset_sec=0.74, velocity=72, confidence=0.74),
        DetectedNote(pitch_midi=36, onset_sec=0.75, offset_sec=0.98, velocity=68, confidence=0.70),
        # RH melody & harmony must remain untouched
        DetectedNote(pitch_midi=72, onset_sec=0.00, offset_sec=0.50, velocity=92, confidence=0.95),
        DetectedNote(pitch_midi=76, onset_sec=0.50, offset_sec=1.00, velocity=90, confidence=0.94),
    ]

    simple_res = simplify_arrangement(
        notes,
        tempo_bpm=120.0,
        arrangement_detail="simple",
        time_signature="4/4",
    )
    simple_lh = [n for n in simple_res.notes if n.pitch_midi < 60]
    simple_rh = [n for n in simple_res.notes if n.pitch_midi >= 60]
    assert len(simple_lh) == 1
    assert simple_lh[0].onset_sec == 0.0
    assert simple_lh[0].offset_sec >= 0.95
    assert simple_res.stats["lh_sustained_merged"] == 3
    assert [n.pitch_midi for n in simple_rh] == [72, 76]

    # Balanced and Detailed must preserve all 4 LH attacks
    balanced_res = simplify_arrangement(
        notes,
        tempo_bpm=120.0,
        arrangement_detail="balanced",
        time_signature="4/4",
    )
    detailed_res = simplify_arrangement(
        notes,
        tempo_bpm=120.0,
        arrangement_detail="detailed",
        time_signature="4/4",
    )
    assert len([n for n in balanced_res.notes if n.pitch_midi < 60]) == 4
    assert len([n for n in detailed_res.notes if n.pitch_midi < 60]) == 4


def test_simple_mode_preserves_genuine_repeated_lh_attacks() -> None:
    # 120 BPM => 0.5s/beat
    notes = [
        # Case A: Strong velocity surge (+14) indicates genuine re-attack
        DetectedNote(pitch_midi=43, onset_sec=0.00, offset_sec=0.24, velocity=70, confidence=0.80),
        DetectedNote(pitch_midi=43, onset_sec=0.25, offset_sec=0.50, velocity=84, confidence=0.88),
        # Case B: Clear detached gap (>= 0.45 beats) with sustained confident notes
        DetectedNote(pitch_midi=40, onset_sec=0.50, offset_sec=0.75, velocity=80, confidence=0.82),
        DetectedNote(pitch_midi=40, onset_sec=1.00, offset_sec=1.35, velocity=80, confidence=0.84),
    ]

    res = simplify_arrangement(
        notes,
        tempo_bpm=120.0,
        arrangement_detail="simple",
        time_signature="4/4",
    )
    lh = [n for n in res.notes if n.pitch_midi < 60]
    assert len([n for n in lh if n.pitch_midi == 43]) == 2
    assert len([n for n in lh if n.pitch_midi == 40]) == 2
    assert res.stats["lh_sustained_merged"] == 0


def test_simple_mode_never_merges_lh_across_measure_boundaries() -> None:
    # 120 BPM, 4/4 => Measure 1 ends at 2.0s; Beat 4 of M1 is 1.50s, Beat 1 of M2 is 2.00s
    notes = [
        DetectedNote(pitch_midi=36, onset_sec=1.50, offset_sec=1.98, velocity=85, confidence=0.88),
        DetectedNote(pitch_midi=36, onset_sec=2.00, offset_sec=2.48, velocity=80, confidence=0.82),
        DetectedNote(pitch_midi=72, onset_sec=0.00, offset_sec=2.50, velocity=90, confidence=0.92),
    ]

    res = simplify_arrangement(
        notes,
        tempo_bpm=120.0,
        arrangement_detail="simple",
        time_signature="4/4",
    )
    lh = [n for n in res.notes if n.pitch_midi == 36]
    assert len(lh) == 2
    assert lh[0].offset_sec <= 2.0
    assert lh[1].onset_sec == 2.0


def test_simple_eighth_quantization_valid_musicxml_in_3_4_4_4_and_6_8() -> None:
    for ts, expected_q in [("4/4", 4.0), ("3/4", 3.0), ("6/8", 3.0)]:
        raw = [
            # Repeated LH eighth-note fragments in Measure 1
            DetectedNote(pitch_midi=36, onset_sec=0.00, offset_sec=0.24, velocity=86, confidence=0.88),
            DetectedNote(pitch_midi=36, onset_sec=0.25, offset_sec=0.49, velocity=78, confidence=0.80),
            DetectedNote(pitch_midi=36, onset_sec=0.50, offset_sec=0.74, velocity=72, confidence=0.74),
            DetectedNote(pitch_midi=36, onset_sec=0.75, offset_sec=0.98, velocity=68, confidence=0.70),
            # RH melody
            DetectedNote(pitch_midi=72, onset_sec=0.00, offset_sec=0.50, velocity=92, confidence=0.94),
            DetectedNote(pitch_midi=76, onset_sec=0.50, offset_sec=1.00, velocity=90, confidence=0.94),
        ]
        arr = simplify_arrangement(
            raw,
            tempo_bpm=120.0,
            arrangement_detail="simple",
            time_signature=ts,
        )
        score = build_score_data(
            title=f"Bass {ts}",
            detected_notes=arr.notes,
            tempo_bpm=120.0,
            tempo_estimated=False,
            time_signature=ts,
            time_signature_estimated=False,
            key_signature="C major",
            key_signature_estimated=False,
            instrument="piano",
            duration_seconds=3.0,
            quantization="eighth",
        )
        musicxml_str = score_data_to_musicxml(score)
        assert musicxml_str
        _assert_musicxml_measure_totals_valid(musicxml_str, expected_q)


def test_apply_arrangement_endpoint_applies_simple_lh_bass_simplification(client, db_session) -> None:
    headers = _auth_headers(client, "simple_lh_apply@example.com")
    create_res = client.post(
        "/api/v1/projects",
        headers=headers,
        json={"title": "Simple LH Bass Test", "instrument": "piano", "mode": "piano_arrangement"},
    )
    assert create_res.status_code == 201
    pid = create_res.json()["id"]

    # Seed project with repeated artificial LH eighth-note bass fragments + RH melody
    seed_notes = [
        DetectedNote(pitch_midi=36, onset_sec=0.00, offset_sec=0.24, velocity=86, confidence=0.88),
        DetectedNote(pitch_midi=36, onset_sec=0.25, offset_sec=0.49, velocity=78, confidence=0.80),
        DetectedNote(pitch_midi=36, onset_sec=0.50, offset_sec=0.74, velocity=72, confidence=0.74),
        DetectedNote(pitch_midi=36, onset_sec=0.75, offset_sec=0.98, velocity=68, confidence=0.70),
        DetectedNote(pitch_midi=72, onset_sec=0.00, offset_sec=0.50, velocity=92, confidence=0.95),
        DetectedNote(pitch_midi=76, onset_sec=0.50, offset_sec=1.00, velocity=90, confidence=0.94),
    ]
    initial_score = build_score_data(
        title="Simple LH Bass Test",
        detected_notes=seed_notes,
        tempo_bpm=120.0,
        tempo_estimated=False,
        time_signature="4/4",
        time_signature_estimated=False,
        key_signature="C major",
        key_signature_estimated=False,
        instrument="piano",
        duration_seconds=2.5,
        quantization="eighth",
    )
    from app.models import ProjectScore

    db_session.add(
        ProjectScore(
            project_id=pid,
            version=1,
            score_json=initial_score.model_dump(),
        )
    )
    db_session.commit()

    # Apply Arrangement with Simple / Syllabic + 1/8 Note quantization
    apply_res = client.post(
        f"/api/v1/projects/{pid}/score/regenerate",
        headers=headers,
        json={
            "arrangement_detail": "simple",
            "quantization": "eighth",
            "mode": "piano_arrangement",
        },
    )
    assert apply_res.status_code == 200
    body = apply_res.json()
    assert body["score_json"]["analysis"]["arrangement_detail"] == "simple"
    assert body["score_json"]["analysis"]["arrangement"]["lh_sustained_merged"] == 3
    lh_after = [n for n in body["score_json"]["notes"] if n["pitch_midi"] < 60]
    assert len(lh_after) == 1
    assert lh_after[0]["pitch_midi"] == 36
    assert body["musicxml"]
    _assert_musicxml_measure_totals_valid(body["musicxml"], 4.0)
