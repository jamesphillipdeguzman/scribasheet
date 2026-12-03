"""Regression tests for Voice 1 / Voice 2 assignment & consolidation in MusicXML generation."""

from __future__ import annotations

import xml.etree.ElementTree as ET

from app.notation.generator import build_score_data, score_data_to_musicxml
from app.transcription.base import DetectedNote


def _build_test_score(notes: list[DetectedNote], clef: str = "treble"):
    duration = max((n.offset_sec for n in notes), default=2.0)
    return build_score_data(
        title="Voice Consolidation Test",
        detected_notes=notes,
        tempo_bpm=120.0,
        tempo_estimated=False,
        time_signature="4/4",
        time_signature_estimated=False,
        key_signature="C major",
        key_signature_estimated=False,
        duration_seconds=duration,
        instrument="piano",
        clef_override=clef,
    )


def _assert_measure_voice_totals(musicxml: str, expected_quarters_per_measure: float) -> None:
    root = ET.fromstring(musicxml)
    for part in root.findall("part"):
        divisions = 1
        for measure in part.findall("measure"):
            div_el = measure.find("./attributes/divisions")
            if div_el is not None and div_el.text:
                divisions = int(div_el.text)
            sv_totals: dict[tuple[str, str], float] = {}
            for note in measure.findall("note"):
                if note.find("chord") is not None:
                    continue
                dur_el = note.find("duration")
                if dur_el is None or not dur_el.text:
                    continue
                staff = (note.findtext("staff") or "1").strip()
                voice = (note.findtext("voice") or "1").strip()
                key = (staff, voice)
                sv_totals[key] = sv_totals.get(key, 0.0) + (float(dur_el.text) / divisions)
            for (staff, voice), total_q in sv_totals.items():
                assert abs(total_q - expected_quarters_per_measure) < 1e-3, (
                    f"Measure {measure.get('number')} staff {staff} voice {voice} "
                    f"total={total_q} != {expected_quarters_per_measure}"
                )


def test_monophonic_eighth_notes_with_tail_overlaps_stay_in_voice_1() -> None:
    # 120 BPM => 0.5s/beat, 0.25s = 1/8 note.
    # Each note lingers ~45ms into the next onset (common piano damper/transcription tail).
    pitches = [72, 74, 76, 77, 79, 77, 76, 74]
    notes = [
        DetectedNote(
            pitch_midi=p,
            onset_sec=i * 0.25,
            offset_sec=(i + 1) * 0.25 + 0.045,
            velocity=84,
            confidence=0.92,
        )
        for i, p in enumerate(pitches)
    ]

    score = _build_test_score(notes, clef="treble")
    xml_str = score_data_to_musicxml(score)

    root = ET.fromstring(xml_str)
    m1 = root.find("./part/measure[@number='1']")
    assert m1 is not None

    pitched_notes = [n for n in m1.findall("note") if n.find("rest") is None]
    assert len(pitched_notes) == len(pitches)
    assert all((n.findtext("voice") or "1").strip() == "1" for n in pitched_notes)
    # No Voice 2 notes or rests should be emitted for a monophonic phrase
    assert not any((n.findtext("voice") or "1").strip() != "1" for n in m1.findall("note"))
    assert m1.find("backup") is None
    # Continuous beaming should be present across the eighth-note groups
    beams = [n.find("beam") for n in pitched_notes if n.find("beam") is not None]
    assert len(beams) >= 4
    _assert_measure_voice_totals(xml_str, 4.0)


def test_lh_staff_monophonic_with_tail_overlaps_stays_in_voice_1() -> None:
    # Piano LH (Staff 2) monophonic bassline with 50ms tail overlaps + 1 RH anchor
    lh_pitches = [48, 50, 52, 53, 55, 53, 52, 50]
    notes = [
        DetectedNote(
            pitch_midi=p,
            onset_sec=i * 0.25,
            offset_sec=(i + 1) * 0.25 + 0.050,
            velocity=78,
            confidence=0.90,
        )
        for i, p in enumerate(lh_pitches)
    ] + [
        DetectedNote(pitch_midi=72, onset_sec=0.0, offset_sec=2.0, velocity=86, confidence=0.95),
    ]

    score = _build_test_score(notes, clef="grand")
    xml_str = score_data_to_musicxml(score)

    root = ET.fromstring(xml_str)
    parts = root.findall("part")
    assert len(parts) >= 1
    # Grand staff may emit separate parts (P1=RH, P2=LH) or a single two-staff part
    if len(parts) >= 2:
        lh_m1 = parts[1].find("./measure[@number='1']")
        assert lh_m1 is not None
        lh_notes = lh_m1.findall("note")
    else:
        m1 = parts[0].find("./measure[@number='1']")
        assert m1 is not None
        lh_notes = [n for n in m1.findall("note") if (n.findtext("staff") or "1").strip() == "2"]
    lh_pitched = [n for n in lh_notes if n.find("rest") is None]
    assert len(lh_pitched) == len(lh_pitches)
    assert all((n.findtext("voice") or "1").strip() == "1" for n in lh_notes)
    _assert_measure_voice_totals(xml_str, 4.0)


def test_genuine_polyphony_preserves_voice_1_and_voice_2() -> None:
    # Sustained half-note melody C5 (0.0-1.0s) over moving eighth-note inner voice (0.0-1.0s)
    notes = [
        DetectedNote(pitch_midi=72, onset_sec=0.0, offset_sec=1.0, velocity=92, confidence=0.96),
        DetectedNote(pitch_midi=64, onset_sec=0.0, offset_sec=0.25, velocity=80, confidence=0.92),
        DetectedNote(pitch_midi=65, onset_sec=0.25, offset_sec=0.50, velocity=80, confidence=0.92),
        DetectedNote(pitch_midi=67, onset_sec=0.50, offset_sec=0.75, velocity=80, confidence=0.92),
        DetectedNote(pitch_midi=69, onset_sec=0.75, offset_sec=1.00, velocity=80, confidence=0.92),
        # Beat 3-4: monophonic quarter notes in RH
        DetectedNote(pitch_midi=74, onset_sec=1.00, offset_sec=1.50, velocity=88, confidence=0.94),
        DetectedNote(pitch_midi=76, onset_sec=1.50, offset_sec=2.00, velocity=88, confidence=0.94),
    ]

    score = _build_test_score(notes, clef="treble")
    xml_str = score_data_to_musicxml(score)

    root = ET.fromstring(xml_str)
    m1 = root.find("./part/measure[@number='1']")
    assert m1 is not None
    voices = {(n.findtext("voice") or "1").strip() for n in m1.findall("note") if n.find("rest") is None}
    assert "1" in voices and "2" in voices, f"Expected both Voice 1 and Voice 2 for genuine polyphony, got {voices}"
    _assert_measure_voice_totals(xml_str, 4.0)


def test_mixed_polyphonic_and_monophonic_measures_valid_totals() -> None:
    # Measure 1 (0.0-2.0s): genuine polyphony; Measure 2 (2.0-4.0s): monophonic with 45ms tail overlaps
    notes = [
        # Measure 1
        DetectedNote(pitch_midi=76, onset_sec=0.0, offset_sec=2.0, velocity=90, confidence=0.95),
        DetectedNote(pitch_midi=67, onset_sec=0.0, offset_sec=0.5, velocity=80, confidence=0.90),
        DetectedNote(pitch_midi=69, onset_sec=0.5, offset_sec=1.0, velocity=80, confidence=0.90),
        DetectedNote(pitch_midi=71, onset_sec=1.0, offset_sec=1.5, velocity=80, confidence=0.90),
        DetectedNote(pitch_midi=72, onset_sec=1.5, offset_sec=2.0, velocity=80, confidence=0.90),
        # Measure 2 (2.0-4.0s)
        DetectedNote(pitch_midi=72, onset_sec=2.00, offset_sec=2.30, velocity=84, confidence=0.92),
        DetectedNote(pitch_midi=74, onset_sec=2.25, offset_sec=2.55, velocity=84, confidence=0.92),
        DetectedNote(pitch_midi=76, onset_sec=2.50, offset_sec=2.80, velocity=84, confidence=0.92),
        DetectedNote(pitch_midi=77, onset_sec=2.75, offset_sec=3.05, velocity=84, confidence=0.92),
        DetectedNote(pitch_midi=79, onset_sec=3.00, offset_sec=4.00, velocity=86, confidence=0.94),
    ]

    score = _build_test_score(notes, clef="treble")
    xml_str = score_data_to_musicxml(score)

    root = ET.fromstring(xml_str)
    m1 = root.find("./part/measure[@number='1']")
    m2 = root.find("./part/measure[@number='2']")
    assert m1 is not None and m2 is not None

    m1_voices = {(n.findtext("voice") or "1").strip() for n in m1.findall("note") if n.find("rest") is None}
    m2_voices = {(n.findtext("voice") or "1").strip() for n in m2.findall("note") if n.find("rest") is None}
    assert "1" in m1_voices and "2" in m1_voices
    assert m2_voices == {"1"}, f"Expected Measure 2 monophonic phrase to stay in Voice 1, got {m2_voices}"
    _assert_measure_voice_totals(xml_str, 4.0)
