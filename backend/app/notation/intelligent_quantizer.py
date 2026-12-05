"""Unified Intelligent Musical Quantizer (Backend Python).

Parity-aligned with frontend/src/features/editor/intelligentQuantizer.ts.
Operates internally in quarter-note beat units, supports hierarchical
beat-gravity snapping, velocity-independent duration normalization,
bounded phase/drift tracking, legato gap healing, compound/simple meters,
opt-in triplets, and barline tie splitting.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Sequence


CANONICAL_DURATIONS_BEATS: tuple[float, ...] = (
    4.0,
    3.0,
    2.0,
    1.5,
    1.0,
    0.75,
    0.5,
    0.25,
)

TRIPLET_DURATIONS_BEATS: tuple[float, ...] = (
    2.0 / 3.0,
    1.0 / 3.0,
)

_DURATION_SIMPLICITY_PENALTY: tuple[tuple[float, float], ...] = (
    (1.0, 0.0),
    (0.5, 0.002),
    (2.0, 0.004),
    (4.0, 0.006),
    (1.5, 0.008),
    (3.0, 0.01),
    (0.25, 0.012),
    (0.75, 0.014),
)


@dataclass
class RawQuantizerNoteInput:
    pitch_midi: int
    onset_sec: float
    offset_sec: float
    velocity: int = 85
    confidence: float | None = None
    staff: int = 1
    voice: str = "1"
    track_index: int = 0


@dataclass
class TieSegment:
    measure_index: int
    beat_in_measure: float
    duration_beats: float
    tie_start: bool
    tie_stop: bool


@dataclass
class QuantizedMusicalNote:
    pitch_midi: int
    velocity: int
    confidence: float | None
    staff: int
    voice: str
    track_index: int
    raw_onset_sec: float
    raw_offset_sec: float
    onset_beat: float
    duration_beats: float
    onset_sec: float
    offset_sec: float
    measure_index: int
    beat_in_measure: float
    is_triplet: bool
    tie_segments: list[TieSegment]


def _round_beat6(value: float) -> float:
    return round(value * 1_000_000) / 1_000_000


def _clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


def parse_quantizer_time_signature(time_signature: str = "4/4") -> tuple[int, int, float, bool]:
    parts = (time_signature or "4/4").split("/", 1)
    try:
        parsed_beats = int(parts[0].strip())
    except (ValueError, IndexError):
        parsed_beats = 4
    try:
        parsed_beat_type = int(parts[1].strip()) if len(parts) > 1 else 4
    except ValueError:
        parsed_beat_type = 4
    beats = parsed_beats if 1 <= parsed_beats <= 16 else 4
    beat_type = parsed_beat_type if 1 <= parsed_beat_type <= 16 else 4
    measure_beats = _round_beat6(beats * (4.0 / beat_type))
    is_compound = beat_type == 8 and beats >= 6 and beats % 3 == 0
    return beats, beat_type, measure_beats, is_compound


def get_metrical_strength(beat_pos: float, measure_beats: float, is_compound: bool) -> float:
    pos_in_bar = ((beat_pos % measure_beats) + measure_beats) % measure_beats
    if abs(pos_in_bar) < 1e-4 or abs(pos_in_bar - measure_beats) < 1e-4:
        return 1.0

    if is_compound:
        main_mod = pos_in_bar % 1.5
        if main_mod < 1e-4 or abs(main_mod - 1.5) < 1e-4:
            return 0.5
    else:
        main_mod = pos_in_bar % 1.0
        if main_mod < 1e-4 or abs(main_mod - 1.0) < 1e-4:
            return 0.5

    eighth_mod = pos_in_bar % 0.5
    if eighth_mod < 1e-4 or abs(eighth_mod - 0.5) < 1e-4:
        return 0.25

    triplet_mod = pos_in_bar % (1.0 / 3.0)
    if triplet_mod < 2e-4 or abs(triplet_mod - (1.0 / 3.0)) < 2e-4:
        return 0.2

    return 0.125


def normalize_canonical_duration(
    raw_duration_beats: float,
    allow_triplets: bool = False,
) -> tuple[float, bool]:
    safe_raw = max(0.15, float(raw_duration_beats))
    if safe_raw > 4.25:
        whole_count = int(math.floor(safe_raw / 4.0))
        rem = safe_raw - whole_count * 4.0
        if rem < 0.2:
            return _round_beat6(whole_count * 4.0), False
        rem_dur, rem_tri = normalize_canonical_duration(rem, allow_triplets)
        return _round_beat6(whole_count * 4.0 + rem_dur), rem_tri

    candidates: list[tuple[float, bool]] = [(d, False) for d in CANONICAL_DURATIONS_BEATS]
    if allow_triplets:
        for td in TRIPLET_DURATIONS_BEATS:
            candidates.append((td, True))

    best = candidates[0]
    best_cost = float("inf")
    for cand_dur, is_tri in candidates:
        simplicity = 0.008 if is_tri else 0.015
        for ref_dur, pen in _DURATION_SIMPLICITY_PENALTY:
            if abs(ref_dur - cand_dur) < 1e-4:
                simplicity = pen
                break
        cost = abs(cand_dur - safe_raw) + simplicity
        if cost < best_cost:
            best_cost = cost
            best = (cand_dur, is_tri)

    return _round_beat6(best[0]), best[1]


def split_note_across_barlines(
    onset_beat: float,
    duration_beats: float,
    measure_beats: float,
) -> list[TieSegment]:
    safe_onset = max(0.0, float(onset_beat))
    remaining = max(0.125, float(duration_beats))
    cur_beat = safe_onset
    raw_segments: list[tuple[int, float, float]] = []

    safety = 0
    while remaining > 1e-5 and safety < 128:
        safety += 1
        measure_index = int(math.floor((cur_beat + 1e-6) / measure_beats))
        measure_start = measure_index * measure_beats
        measure_end = (measure_index + 1) * measure_beats
        beat_in_measure = _round_beat6(max(0.0, cur_beat - measure_start))
        room_in_measure = max(1e-6, measure_end - cur_beat)
        seg_dur = _round_beat6(min(remaining, room_in_measure))
        raw_segments.append((measure_index, beat_in_measure, seg_dur))
        remaining = _round_beat6(remaining - seg_dur)
        cur_beat = _round_beat6(cur_beat + seg_dur)

    total = len(raw_segments)
    return [
        TieSegment(
            measure_index=m_idx,
            beat_in_measure=b_in_m,
            duration_beats=s_dur,
            tie_start=idx < total - 1,
            tie_stop=idx > 0,
        )
        for idx, (m_idx, b_in_m, s_dur) in enumerate(raw_segments)
    ]


def _build_grid_anchors_around(
    beat: float,
    max_radius_beats: float,
    grid_step_beats: float,
    allow_triplets: bool,
) -> list[float]:
    anchors: set[float] = set()
    min_step = max(0, int(math.floor((beat - max_radius_beats) / grid_step_beats)))
    max_step = int(math.ceil((beat + max_radius_beats) / grid_step_beats))
    for i in range(min_step, max_step + 1):
        anchors.add(_round_beat6(i * grid_step_beats))

    if allow_triplets:
        tri_step = 1.0 / 3.0
        t_min = max(0, int(math.floor((beat - max_radius_beats) / tri_step)))
        t_max = int(math.ceil((beat + max_radius_beats) / tri_step))
        for i in range(t_min, t_max + 1):
            anchors.add(_round_beat6(i * tri_step))

    return sorted(anchors)


def quantize_musical_notes(
    raw_notes: Sequence[RawQuantizerNoteInput],
    *,
    tempo_bpm: float,
    time_signature: str = "4/4",
    allow_triplets: bool = False,
    legato_gap_threshold_beats: float = 0.18,
    chord_cluster_window_sec: float = 0.035,
    grid_step_beats: float = 0.25,
) -> list[QuantizedMusicalNote]:
    if not raw_notes:
        return []

    bpm = _clamp(float(tempo_bpm) if math.isfinite(tempo_bpm) else 120.0, 20.0, 300.0)
    sec_per_beat = 60.0 / bpm
    _, _, measure_beats, is_compound = parse_quantizer_time_signature(time_signature)
    grid_step = _clamp(float(grid_step_beats), 0.125, 1.0)
    legato_thresh = max(0.0, float(legato_gap_threshold_beats))
    chord_window = max(0.01, float(chord_cluster_window_sec))

    ordered = sorted(
        [
            RawQuantizerNoteInput(
                pitch_midi=max(0, min(127, int(round(n.pitch_midi)))),
                onset_sec=max(0.0, float(n.onset_sec)),
                offset_sec=max(max(0.0, float(n.onset_sec)) + 0.04, float(n.offset_sec)),
                velocity=max(1, min(127, int(round(n.velocity or 85)))),
                confidence=(
                    float(n.confidence)
                    if n.confidence is not None and math.isfinite(float(n.confidence))
                    else None
                ),
                staff=int(n.staff or 1),
                voice=(n.voice or "1").strip() or "1",
                track_index=int(n.track_index or 0),
            )
            for n in raw_notes
        ],
        key=lambda x: (x.onset_sec, x.pitch_midi),
    )

    cluster_groups: list[list[RawQuantizerNoteInput]] = []
    cursor = 0
    while cursor < len(ordered):
        anchor_t = ordered[cursor].onset_sec
        group = [ordered[cursor]]
        next_idx = cursor + 1
        while next_idx < len(ordered) and ordered[next_idx].onset_sec - anchor_t <= chord_window:
            group.append(ordered[next_idx])
            next_idx += 1
        cluster_groups.append(group)
        cursor = next_idx

    base_max_snap = _clamp((0.11 * bpm) / 60.0, 0.16, 0.24)
    phase_offset_beats = 0.0
    prev_group_end_sec = 0.0
    intermediate: list[QuantizedMusicalNote] = []

    for group in cluster_groups:
        mean_onset_sec = sum(item.onset_sec for item in group) / max(1, len(group))
        if mean_onset_sec - prev_group_end_sec > max(2.0, 2.5 * sec_per_beat):
            phase_offset_beats = 0.0

        raw_beat = mean_onset_sec / sec_per_beat
        corrected_beat = max(0.0, raw_beat - phase_offset_beats)

        confs = [g.confidence for g in group if g.confidence is not None]
        min_conf = min(confs) if confs else 1.0
        effective_max_snap = base_max_snap * 0.65 if min_conf < 0.55 else base_max_snap

        anchors = _build_grid_anchors_around(
            corrected_beat,
            effective_max_snap + 0.05,
            grid_step,
            allow_triplets,
        )

        best_anchor = _round_beat6(max(0.0, round(corrected_beat / grid_step) * grid_step))
        best_cost = float("inf")
        found_within_tol = False

        for anchor in anchors:
            dist = abs(corrected_beat - anchor)
            if dist > effective_max_snap + 1e-6:
                continue
            found_within_tol = True
            strength = get_metrical_strength(anchor, measure_beats, is_compound)
            cost = dist - (strength * 0.52)
            if cost < best_cost - 1e-6:
                best_cost = cost
                best_anchor = anchor

        snapped_onset_beat = (
            best_anchor
            if found_within_tol
            else _round_beat6(max(0.0, round(corrected_beat / grid_step) * grid_step))
        )

        phase_residual = raw_beat - phase_offset_beats - snapped_onset_beat
        if abs(phase_residual) <= 0.22:
            phase_offset_beats = _clamp(phase_offset_beats + 0.18 * phase_residual, -0.25, 0.25)

        for item in group:
            prev_group_end_sec = max(prev_group_end_sec, item.offset_sec)
            raw_dur_beats = max(0.05 / sec_per_beat, (item.offset_sec - item.onset_sec) / sec_per_beat)
            dur_beats, is_triplet = normalize_canonical_duration(raw_dur_beats, allow_triplets)
            onset_sec = round(snapped_onset_beat * sec_per_beat, 4)
            offset_sec = round((snapped_onset_beat + dur_beats) * sec_per_beat, 4)
            tie_segments = split_note_across_barlines(snapped_onset_beat, dur_beats, measure_beats)
            intermediate.append(
                QuantizedMusicalNote(
                    pitch_midi=item.pitch_midi,
                    velocity=item.velocity,
                    confidence=item.confidence,
                    staff=item.staff,
                    voice=item.voice,
                    track_index=item.track_index,
                    raw_onset_sec=round(item.onset_sec, 4),
                    raw_offset_sec=round(item.offset_sec, 4),
                    onset_beat=snapped_onset_beat,
                    duration_beats=dur_beats,
                    onset_sec=onset_sec,
                    offset_sec=offset_sec,
                    measure_index=tie_segments[0].measure_index if tie_segments else 0,
                    beat_in_measure=tie_segments[0].beat_in_measure if tie_segments else 0.0,
                    is_triplet=is_triplet,
                    tie_segments=tie_segments,
                )
            )

    if legato_thresh > 0.0 and len(intermediate) > 1:
        by_lane: dict[tuple[int, str], list[QuantizedMusicalNote]] = {}
        for n in intermediate:
            by_lane.setdefault((n.staff, n.voice), []).append(n)

        for lane_notes in by_lane.values():
            lane_notes.sort(key=lambda x: (x.onset_beat, x.pitch_midi))
            onset_slots: list[list[QuantizedMusicalNote]] = []
            for n in lane_notes:
                if onset_slots and abs(onset_slots[-1][0].onset_beat - n.onset_beat) < 1e-4:
                    onset_slots[-1].append(n)
                else:
                    onset_slots.append([n])

            for i in range(len(onset_slots) - 1):
                cur_slot = onset_slots[i]
                next_onset = onset_slots[i + 1][0].onset_beat
                for n in cur_slot:
                    cur_end = _round_beat6(n.onset_beat + n.duration_beats)
                    raw_end_beat = n.raw_offset_sec / sec_per_beat
                    gap = _round_beat6(next_onset - cur_end)
                    raw_gap = _round_beat6(next_onset - raw_end_beat)
                    should_heal = (1e-5 < gap <= legato_thresh + 1e-6) or (
                        1e-5 < gap <= legato_thresh + 0.08
                        and -1e-4 < raw_gap <= legato_thresh + 1e-6
                    )
                    if should_heal:
                        next_dur = _round_beat6(next_onset - n.onset_beat)
                        n.duration_beats = next_dur
                        n.offset_sec = round((n.onset_beat + next_dur) * sec_per_beat, 4)
                        n.tie_segments = split_note_across_barlines(
                            n.onset_beat, next_dur, measure_beats
                        )

    intermediate.sort(key=lambda x: (x.onset_beat, x.staff, x.pitch_midi))
    return intermediate
