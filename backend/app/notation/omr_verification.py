"""Structural OMR validation, Gemini Vision verification, and safe MusicXML correction."""

from __future__ import annotations

import base64
import copy
import hashlib
import json
import logging
import math
import random
import re
import tempfile
import time
import uuid
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlencode, urlsplit

import httpx
from PIL import Image
from pydantic import BaseModel, Field, ValidationError

from app.core.config import (
    DEFAULT_GEMINI_25_THINKING_BUDGET,
    DEFAULT_GEMINI_CONNECT_TIMEOUT_SECONDS,
    DEFAULT_GEMINI_POOL_TIMEOUT_SECONDS,
    DEFAULT_GEMINI_READ_TIMEOUT_SECONDS,
    DEFAULT_GEMINI_THINKING_LEVEL,
    DEFAULT_GEMINI_VISION_MODEL,
    DEFAULT_GEMINI_WRITE_TIMEOUT_SECONDS,
    GEMINI_VISION_PREFERRED_MODELS,
    SUPPORTED_GEMINI_3_THINKING_LEVELS,
    Settings,
    get_settings,
)

logger = logging.getLogger(__name__)

VALID_STEPS = frozenset({"A", "B", "C", "D", "E", "F", "G"})
VALID_CLEFS = frozenset({"G", "F", "C", "percussion", "TAB", "jianpu", "none"})
ALTER_TO_ACCIDENTAL = {
    -2: "flat-flat",
    -1: "flat",
    0: "natural",
    1: "sharp",
    2: "double-sharp",
}
SCORING_FORMULA_NOTE = (
    "Preliminary OMR Match = min(92, round(0.65 * RhythmValidity + 0.35 * StructuralConsistency)) "
    "until AI Vision verification succeeds. Verified OMR Match = round(0.40 * StructuralScore + "
    "0.60 * AiVisionConfidence), reduced by unresolved high/medium visual discrepancy penalties."
)
PDF_VERIFICATION_RENDER_DPI = 200
MAX_VERIFICATION_IMAGE_SIDE = 1600
HIGH_RES_VERIFICATION_IMAGE_SIDE = 2400
VERIFICATION_IMAGE_JPEG_QUALITY = 88
HIGH_RES_VERIFICATION_JPEG_QUALITY = 92
VERIFICATION_IMAGE_MIME_TYPE = "image/jpeg"
HIGH_RES_CONFIDENCE_THRESHOLD = 65.0
MAX_DIRECT_PDF_BYTES = 14 * 1024 * 1024
MAX_DIRECT_PDF_PAGES = 100
GEMINI_LIST_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models"
MAX_LIST_MODELS_PAGES = 10
TRANSIENT_GEMINI_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
DEFAULT_GEMINI_RETRY_BACKOFF_SECONDS: tuple[float, ...] = (1.5, 3.5)
MAX_FALLBACK_CANDIDATE_MODELS = 3


def build_gemini_http_timeout(settings: Settings | None = None) -> httpx.Timeout:
    """Build explicit HTTPX connect/read/write/pool timeouts for Gemini Vision requests."""
    raw_read = settings.GEMINI_API_TIMEOUT_SECONDS if settings is not None else None
    read_sec = float(raw_read if raw_read is not None and raw_read > 0 else DEFAULT_GEMINI_READ_TIMEOUT_SECONDS)
    return httpx.Timeout(
        connect=DEFAULT_GEMINI_CONNECT_TIMEOUT_SECONDS,
        read=read_sec,
        write=DEFAULT_GEMINI_WRITE_TIMEOUT_SECONDS,
        pool=DEFAULT_GEMINI_POOL_TIMEOUT_SECONDS,
    )


_NOTE_TYPE_QUARTERS: dict[str, float] = {
    "maxima": 32.0,
    "long": 16.0,
    "breve": 8.0,
    "whole": 4.0,
    "half": 2.0,
    "quarter": 1.0,
    "eighth": 0.5,
    "16th": 0.25,
    "32nd": 0.125,
    "64th": 0.0625,
    "128th": 0.03125,
}
_VALID_SYLLABIC = frozenset({"single", "begin", "middle", "end"})


class OmrProposedFix(BaseModel):
    action: Literal[
        "set_accidental",
        "set_pitch",
        "add_tie",
        "add_fingering",
        "add_pedal",
        "replace_measure",
    ]
    origin: Literal["gemini_vision", "deterministic_fallback"] = "gemini_vision"
    part_id: str | None = None
    measure: int = Field(ge=0, le=9999)
    staff: int | None = Field(default=None, ge=1, le=16)
    voice: str | None = None
    note_index: int | None = Field(default=None, ge=0, le=500)
    step: str | None = None
    alter: int | None = Field(default=None, ge=-2, le=2)
    octave: int | None = Field(default=None, ge=0, le=9)
    fingering: str | None = None
    pedal_type: Literal["start", "stop"] | None = None
    measure_xml: str | None = Field(default=None, max_length=65536)
    change_summary: str | None = Field(default=None, max_length=300)
    validated: bool = True


class OmrFinding(BaseModel):
    id: str
    source: Literal["structural", "ai_vision", "deterministic_fallback"]
    page: int | None = None
    measure: int = Field(ge=0)
    part_id: str | None = None
    staff: int | None = None
    voice: str | None = None
    category: str
    severity: Literal["high", "medium", "low"] = "medium"
    description: str
    confidence: float | None = Field(default=None, ge=0.0, le=100.0)
    status: Literal["confirmed", "uncertain", "manual_review"] = "confirmed"
    validation_notes: list[str] = Field(default_factory=list)
    proposed_fix: OmrProposedFix | None = None


class OmrVerificationReport(BaseModel):
    omr_match_score: int = Field(ge=0, le=100)
    score_status: Literal["preliminary", "verified", "needs_review", "ai_unavailable", "ai_failed"]
    structural_score: float = Field(ge=0.0, le=100.0)
    rhythm_validity_score: float = Field(ge=0.0, le=100.0)
    structural_consistency_score: float = Field(ge=0.0, le=100.0)
    ai_verified: bool = False
    ai_confidence: float | None = Field(default=None, ge=0.0, le=100.0)
    source_available: bool = False
    source_message: str | None = None
    formula_note: str = SCORING_FORMULA_NOTE
    total_measures: int = 0
    valid_rhythm_measures: int = 0
    flagged_measures: list[int] = Field(default_factory=list)
    findings: list[OmrFinding] = Field(default_factory=list)
    visual_finding_count: int = 0
    structural_rhythm_finding_count: int = 0
    gemini_proposal_count: int = 0
    fallback_proposal_count: int = 0
    confirmed_patch_count: int = 0
    unresolved_measures: list[int] = Field(default_factory=list)
    content_hash: str = ""
    verified_at: str | None = None
    model_used: str | None = None
    ai_error: str | None = None
    applied_finding_ids: list[str] = Field(default_factory=list)
    can_revert: bool = False


def compute_musicxml_hash(musicxml: str) -> str:
    return hashlib.sha256((musicxml or "").encode("utf-8", errors="ignore")).hexdigest()[:24]


def _parse_int_text(el: ET.Element | None, default: int | None = None) -> int | None:
    if el is None or not el.text:
        return default
    try:
        return int(float(el.text.strip()))
    except (ValueError, TypeError):
        return default


def _parse_measure_number(raw: str | None, fallback_idx: int) -> int:
    if not raw:
        return fallback_idx + 1
    m = re.match(r"^(-?\d+)", raw.strip())
    if m:
        return int(m.group(1))
    return fallback_idx + 1


def _compute_measure_rhythm_details(
    measure_el: ET.Element,
    *,
    divisions: int,
    beats: int,
    beat_type: int,
) -> dict[str, Any]:
    """Analyze independent (staff, voice) timelines, tuplets, pitches, and durations in a measure."""
    expected_ticks = float(divisions) * float(beats) * (4.0 / float(max(1, beat_type)))
    tol = max(1.0, float(divisions) * 0.04)

    cursor_pos = 0.0
    last_nonchord_start: dict[tuple[str, str], float] = {}
    voice_spans: dict[tuple[str, str], float] = {}
    voice_tuplet_depth: dict[tuple[str, str], int] = {}

    note_elements = 0
    pitched_note_count = 0
    malformed_pitches: list[tuple[int, str, int | None]] = []
    missing_pitch_elements = 0
    missing_duration_indices: list[int] = []
    tuplet_errors: list[str] = []
    staves_with_pitched_notes: set[str] = set()

    for child in measure_el:
        tag = child.tag.split("}")[-1]
        if tag == "note":
            note_elements += 1
            staff_key = (child.findtext("staff") or "1").strip() or "1"
            voice_key = (child.findtext("voice") or "1").strip() or "1"
            vkey = (staff_key, voice_key)
            is_grace = child.find("grace") is not None
            is_chord = child.find("chord") is not None
            is_rest = child.find("rest") is not None

            pitch_el = child.find("pitch")
            if pitch_el is not None:
                pitched_note_count += 1
                staves_with_pitched_notes.add(staff_key)
                step_txt = (pitch_el.findtext("step") or "").strip().upper()
                oct_val = _parse_int_text(pitch_el.find("octave"))
                if step_txt not in VALID_STEPS or oct_val is None or oct_val < 0 or oct_val > 9:
                    malformed_pitches.append((note_elements, step_txt, oct_val))
            elif not is_rest and child.find("unpitched") is None:
                missing_pitch_elements += 1

            # Track <notations><tuplet type="start|stop"> nesting per (staff, voice)
            tuplet_markers = child.findall("./notations/tuplet")
            for tup_el in tuplet_markers:
                t_type = (tup_el.get("type") or "").strip().lower()
                if t_type == "start":
                    voice_tuplet_depth[vkey] = voice_tuplet_depth.get(vkey, 0) + 1
                elif t_type == "stop":
                    cur_depth = voice_tuplet_depth.get(vkey, 0)
                    if cur_depth <= 0:
                        tuplet_errors.append(
                            f"Staff {staff_key} voice {voice_key} has <tuplet type='stop'/> without matching start."
                        )
                    else:
                        voice_tuplet_depth[vkey] = cur_depth - 1

            if not is_grace:
                dur_val = _parse_int_text(child.find("duration"))
                if dur_val is None or dur_val <= 0:
                    missing_duration_indices.append(note_elements)
                else:
                    tm_el = child.find("time-modification")
                    if tm_el is not None:
                        actual_n = _parse_int_text(tm_el.find("actual-notes"))
                        normal_n = _parse_int_text(tm_el.find("normal-notes"))
                        if actual_n is None or normal_n is None or actual_n <= 0 or normal_n <= 0:
                            tuplet_errors.append(
                                f"Note #{note_elements} has invalid <time-modification> ratio."
                            )
                        else:
                            note_type = (child.findtext("type") or "").strip().lower()
                            base_q = _NOTE_TYPE_QUARTERS.get(note_type)
                            if base_q is not None:
                                dot_count = len(child.findall("dot"))
                                dot_mult = 1.0 + sum(0.5**d for d in range(1, min(dot_count, 3) + 1))
                                expected_tup_dur = (
                                    float(divisions) * base_q * dot_mult * (float(normal_n) / float(actual_n))
                                )
                                tup_tol = max(1.0, float(divisions) * 0.08)
                                if abs(float(dur_val) - expected_tup_dur) > tup_tol:
                                    tuplet_errors.append(
                                        f"Note #{note_elements} tuplet duration ({dur_val}) does not match "
                                        f"{actual_n}:{normal_n} {note_type} (~{expected_tup_dur:.2f} ticks)."
                                    )
                    elif any((t.get("type") or "").strip().lower() in ("start", "stop") for t in tuplet_markers):
                        tuplet_errors.append(
                            f"Note #{note_elements} has <tuplet> bracket without <time-modification> ratio."
                        )

                    if is_chord:
                        chord_start = last_nonchord_start.get(vkey, cursor_pos)
                        voice_spans[vkey] = max(voice_spans.get(vkey, 0.0), chord_start + float(dur_val))
                    else:
                        last_nonchord_start[vkey] = cursor_pos
                        cursor_pos += float(dur_val)
                        voice_spans[vkey] = max(voice_spans.get(vkey, 0.0), cursor_pos)
        elif tag == "backup":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            cursor_pos = max(0.0, cursor_pos - float(max(0, dur_val)))
        elif tag == "forward":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            cursor_pos += float(max(0, dur_val))
            f_voice_el = child.find("voice")
            if f_voice_el is not None and (f_voice_el.text or "").strip():
                f_staff = (child.findtext("staff") or "1").strip() or "1"
                f_voice = (f_voice_el.text or "").strip()
                f_vkey = (f_staff, f_voice)
                voice_spans[f_vkey] = max(voice_spans.get(f_vkey, 0.0), cursor_pos)

    for (s_k, v_k), open_cnt in voice_tuplet_depth.items():
        if open_cnt > 0:
            tuplet_errors.append(f"Staff {s_k} voice {v_k} has an unclosed <tuplet type='start'/>.")

    max_span = max(voice_spans.values(), default=0.0)
    return {
        "expected_ticks": expected_ticks,
        "tol": tol,
        "note_elements": note_elements,
        "pitched_note_count": pitched_note_count,
        "malformed_pitches": malformed_pitches,
        "missing_pitch_elements": missing_pitch_elements,
        "missing_duration_indices": missing_duration_indices,
        "tuplet_errors": tuplet_errors,
        "voice_spans": voice_spans,
        "max_span": max_span,
        "staves_with_pitched_notes": staves_with_pitched_notes,
    }


def evaluate_omr_structure(
    musicxml: str,
    *,
    source_available: bool = False,
    source_message: str | None = None,
    can_revert: bool = False,
    applied_finding_ids: list[str] | None = None,
) -> OmrVerificationReport:
    """Validate measure rhythms, pickup/final bars, tuplets, ties, clefs, keys, and part consistency."""
    content_hash = compute_musicxml_hash(musicxml)
    if not musicxml or not musicxml.strip():
        return OmrVerificationReport(
            omr_match_score=0,
            score_status="preliminary",
            structural_score=0.0,
            rhythm_validity_score=0.0,
            structural_consistency_score=0.0,
            ai_verified=False,
            ai_confidence=None,
            source_available=source_available,
            source_message=source_message,
            total_measures=0,
            valid_rhythm_measures=0,
            flagged_measures=[],
            findings=[
                OmrFinding(
                    id="struct-empty",
                    source="structural",
                    measure=1,
                    category="missing_notation",
                    severity="high",
                    description="Score contains no MusicXML content.",
                )
            ],
            content_hash=content_hash,
            can_revert=can_revert,
            applied_finding_ids=list(applied_finding_ids or []),
        )

    try:
        root = ET.fromstring(musicxml)
    except ET.ParseError as exc:
        return OmrVerificationReport(
            omr_match_score=0,
            score_status="preliminary",
            structural_score=0.0,
            rhythm_validity_score=0.0,
            structural_consistency_score=0.0,
            ai_verified=False,
            ai_confidence=None,
            source_available=source_available,
            source_message=source_message,
            total_measures=0,
            valid_rhythm_measures=0,
            flagged_measures=[1],
            findings=[
                OmrFinding(
                    id="struct-xml-error",
                    source="structural",
                    measure=1,
                    category="malformed_xml",
                    severity="high",
                    description=f"Malformed MusicXML structure: {exc}",
                )
            ],
            content_hash=content_hash,
            can_revert=can_revert,
            applied_finding_ids=list(applied_finding_ids or []),
        )

    part_list_ids = [
        sp.get("id")
        for sp in root.findall("./part-list/score-part")
        if sp.get("id")
    ]
    parts = root.findall("./part")
    findings: list[OmrFinding] = []
    consistency_penalties = 0.0

    if not parts:
        return OmrVerificationReport(
            omr_match_score=0,
            score_status="preliminary",
            structural_score=0.0,
            rhythm_validity_score=0.0,
            structural_consistency_score=0.0,
            ai_verified=False,
            ai_confidence=None,
            source_available=source_available,
            source_message=source_message,
            total_measures=0,
            valid_rhythm_measures=0,
            flagged_measures=[1],
            findings=[
                OmrFinding(
                    id="struct-no-parts",
                    source="structural",
                    measure=1,
                    category="missing_parts",
                    severity="high",
                    description="MusicXML does not define any <part> elements.",
                )
            ],
            content_hash=content_hash,
            can_revert=can_revert,
            applied_finding_ids=list(applied_finding_ids or []),
        )

    part_ids = [p.get("id") for p in parts]
    if part_list_ids and set(part_list_ids) != {pid for pid in part_ids if pid}:
        consistency_penalties += 8.0
        findings.append(
            OmrFinding(
                id="struct-part-list-mismatch",
                source="structural",
                measure=1,
                category="structural_mismatch",
                severity="medium",
                description="Score <part-list> identifiers do not match all <part> blocks.",
            )
        )

    part_measure_counts: list[int] = []
    total_measure_checks = 0
    valid_measure_checks = 0
    pitched_note_count = 0
    flagged_set: set[int] = set()

    for part_idx, part_el in enumerate(parts):
        part_id = part_el.get("id") or f"P{part_idx + 1}"
        measures = part_el.findall("./measure")
        part_measure_counts.append(len(measures))
        if not measures:
            consistency_penalties += 15.0
            findings.append(
                OmrFinding(
                    id=f"struct-empty-part-{part_id}",
                    source="structural",
                    part_id=part_id,
                    measure=1,
                    category="missing_measures",
                    severity="high",
                    description=f"Part {part_id} contains zero measures.",
                )
            )
            continue

        divisions = 1
        beats = 4
        beat_type = 4
        has_clef = False

        for m_idx, measure_el in enumerate(measures):
            m_num = _parse_measure_number(measure_el.get("number"), m_idx)
            is_implicit_pickup = (measure_el.get("implicit") or "").strip().lower() == "yes" or m_num == 0

            # Parse attributes (respecting legitimate mid-score key/time/clef changes)
            for attr_el in measure_el.findall("./attributes"):
                div_val = _parse_int_text(attr_el.find("divisions"))
                if div_val is not None:
                    if div_val <= 0:
                        consistency_penalties += 6.0
                        flagged_set.add(m_num)
                        findings.append(
                            OmrFinding(
                                id=f"struct-div-{part_id}-m{m_num}",
                                source="structural",
                                part_id=part_id,
                                measure=m_num,
                                category="invalid_attributes",
                                severity="high",
                                description=f"Measure {m_num} ({part_id}) defines non-positive divisions ({div_val}).",
                            )
                        )
                    else:
                        divisions = div_val

                key_el = attr_el.find("key")
                if key_el is not None:
                    fifths_val = _parse_int_text(key_el.find("fifths"))
                    if fifths_val is not None and (fifths_val < -7 or fifths_val > 7):
                        consistency_penalties += 4.0
                        flagged_set.add(m_num)
                        findings.append(
                            OmrFinding(
                                id=f"struct-key-{part_id}-m{m_num}",
                                source="structural",
                                part_id=part_id,
                                measure=m_num,
                                category="invalid_key_signature",
                                severity="medium",
                                description=f"Measure {m_num} ({part_id}) has out-of-range key fifths ({fifths_val}).",
                            )
                        )

                time_el = attr_el.find("time")
                if time_el is not None:
                    b_val = _parse_int_text(time_el.find("beats"))
                    bt_val = _parse_int_text(time_el.find("beat-type"))
                    if b_val is None or bt_val is None or b_val <= 0 or bt_val not in (1, 2, 4, 8, 16, 32):
                        consistency_penalties += 6.0
                        flagged_set.add(m_num)
                        findings.append(
                            OmrFinding(
                                id=f"struct-time-{part_id}-m{m_num}",
                                source="structural",
                                part_id=part_id,
                                measure=m_num,
                                category="invalid_time_signature",
                                severity="high",
                                description=f"Measure {m_num} ({part_id}) defines an invalid time signature.",
                            )
                        )
                    else:
                        beats = b_val
                        beat_type = bt_val

                for clef_el in attr_el.findall("clef"):
                    sign = (clef_el.findtext("sign") or "").strip()
                    if sign and sign in VALID_CLEFS:
                        has_clef = True
                    elif sign:
                        consistency_penalties += 4.0
                        flagged_set.add(m_num)
                        findings.append(
                            OmrFinding(
                                id=f"struct-clef-{part_id}-m{m_num}",
                                source="structural",
                                part_id=part_id,
                                measure=m_num,
                                category="invalid_clef",
                                severity="medium",
                                description=f"Measure {m_num} ({part_id}) uses unrecognized clef sign '{sign}'.",
                            )
                        )

            rhythm = _compute_measure_rhythm_details(
                measure_el,
                divisions=divisions,
                beats=beats,
                beat_type=beat_type,
            )
            expected_ticks = rhythm["expected_ticks"]
            tol = rhythm["tol"]
            max_span = rhythm["max_span"]
            note_elements = rhythm["note_elements"]
            pitched_note_count += rhythm["pitched_note_count"]
            consistency_penalties += 2.0 * float(rhythm["missing_pitch_elements"])

            for n_idx, step_txt, oct_val in rhythm["malformed_pitches"]:
                consistency_penalties += 3.0
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-pitch-{part_id}-m{m_num}-{n_idx}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="malformed_pitch",
                        severity="medium",
                        description=f"Measure {m_num} ({part_id}) has an invalid pitch ({step_txt}{oct_val}).",
                    )
                )

            for n_idx in rhythm["missing_duration_indices"]:
                consistency_penalties += 4.0
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-dur-{part_id}-m{m_num}-{n_idx}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="missing_duration",
                        severity="high",
                        description=f"Measure {m_num} ({part_id}) contains a note/rest missing a positive <duration>.",
                    )
                )

            for t_idx, t_err in enumerate(rhythm["tuplet_errors"], start=1):
                consistency_penalties += 3.0
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-tuplet-{part_id}-m{m_num}-{t_idx}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="tuplet",
                        severity="medium",
                        description=f"Measure {m_num} ({part_id}): {t_err}",
                    )
                )

            total_measure_checks += 1
            if note_elements == 0:
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-empty-m{m_num}-{part_id}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="empty_measure",
                        severity="medium",
                        description=f"Measure {m_num} ({part_id}) contains no notes or rests.",
                    )
                )
                continue

            is_first_pickup_allowed = m_idx == 0 and (is_implicit_pickup or (0 < max_span <= expected_ticks + tol))
            is_final_incomplete_allowed = (m_idx == len(measures) - 1) and (0 < max_span <= expected_ticks + tol)

            if max_span > expected_ticks + tol:
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-overflow-m{m_num}-{part_id}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="rhythm_overflow",
                        severity="high",
                        description=(
                            f"Measure {m_num} ({part_id}) exceeds {beats}/{beat_type} capacity "
                            f"({max_span / max(1, divisions):.2f} vs {beats * (4.0 / max(1, beat_type)):.2f} quarter beats)."
                        ),
                    )
                )
            elif max_span < expected_ticks - tol and not (is_first_pickup_allowed or is_final_incomplete_allowed):
                flagged_set.add(m_num)
                findings.append(
                    OmrFinding(
                        id=f"struct-underflow-m{m_num}-{part_id}",
                        source="structural",
                        part_id=part_id,
                        measure=m_num,
                        category="rhythm_underflow",
                        severity="medium",
                        description=(
                            f"Measure {m_num} ({part_id}) is incomplete for {beats}/{beat_type} "
                            f"({max_span / max(1, divisions):.2f} vs {beats * (4.0 / max(1, beat_type)):.2f} quarter beats)."
                        ),
                    )
                )
            elif not rhythm["tuplet_errors"]:
                valid_measure_checks += 1

        if not has_clef:
            consistency_penalties += 8.0
            findings.append(
                OmrFinding(
                    id=f"struct-missing-clef-{part_id}",
                    source="structural",
                    part_id=part_id,
                    measure=1,
                    category="missing_clef",
                    severity="medium",
                    description=f"Part {part_id} does not declare a clef.",
                )
            )

    if len(set(part_measure_counts)) > 1:
        consistency_penalties += 14.0
        findings.append(
            OmrFinding(
                id="struct-part-measure-count-mismatch",
                source="structural",
                measure=1,
                category="measure_count_mismatch",
                severity="high",
                description=f"Parts have inconsistent measure counts: {part_measure_counts}.",
            )
        )

    if pitched_note_count == 0:
        consistency_penalties += 35.0
        findings.append(
            OmrFinding(
                id="struct-no-pitched-notes",
                source="structural",
                measure=1,
                category="missing_pitches",
                severity="high",
                description="Extracted MusicXML contains zero pitched notes.",
            )
        )

    total_measures_display = max(part_measure_counts) if part_measure_counts else 0
    rhythm_validity_score = (
        round(100.0 * (float(valid_measure_checks) / float(total_measure_checks)), 1)
        if total_measure_checks > 0
        else 0.0
    )
    structural_consistency_score = round(max(0.0, min(100.0, 100.0 - consistency_penalties)), 1)
    structural_score = round(0.65 * rhythm_validity_score + 0.35 * structural_consistency_score, 1)

    # Safeguard: never report 100% OMR Match solely from structural MusicXML validity.
    preliminary_match = min(92, max(0, int(round(structural_score))))
    rhythm_findings = [
        f
        for f in findings
        if f.category in ("rhythm_overflow", "rhythm_underflow")
    ]
    unresolved_rhythm_measures = sorted({f.measure for f in rhythm_findings if f.measure > 0})

    return OmrVerificationReport(
        omr_match_score=preliminary_match,
        score_status="preliminary",
        structural_score=structural_score,
        rhythm_validity_score=rhythm_validity_score,
        structural_consistency_score=structural_consistency_score,
        ai_verified=False,
        ai_confidence=None,
        source_available=source_available,
        source_message=source_message,
        total_measures=total_measures_display,
        valid_rhythm_measures=sum(
            1
            for m_idx in range(total_measures_display)
            if _parse_measure_number(parts[0].findall("./measure")[m_idx].get("number"), m_idx) not in flagged_set
        )
        if parts and len(parts[0].findall("./measure")) == total_measures_display
        else min(total_measures_display, valid_measure_checks),
        flagged_measures=sorted(flagged_set),
        findings=findings,
        visual_finding_count=0,
        structural_rhythm_finding_count=len(rhythm_findings),
        gemini_proposal_count=0,
        fallback_proposal_count=0,
        confirmed_patch_count=0,
        unresolved_measures=unresolved_rhythm_measures,
        content_hash=content_hash,
        applied_finding_ids=list(applied_finding_ids or []),
        can_revert=can_revert,
    )


def _format_pitch_label(pitch_el: ET.Element) -> str:
    step = (pitch_el.findtext("step") or "?").strip()
    alter = _parse_int_text(pitch_el.find("alter"), 0) or 0
    octave = (pitch_el.findtext("octave") or "").strip()
    acc = "#" if alter == 1 else ("x" if alter == 2 else ("b" if alter == -1 else ("bb" if alter == -2 else "")))
    return f"{step}{acc}{octave}"


def _summarize_measure_notes(m_el: ET.Element) -> str:
    """Format a concise per-note token summary for a single <measure> element."""
    note_tokens: list[str] = []
    for n_counter, n_el in enumerate(m_el.findall("./note")):
        staff_txt = n_el.findtext("staff") or "1"
        voice_txt = n_el.findtext("voice") or "1"
        typ_txt = (n_el.findtext("type") or "?").strip()[:2]
        dot_txt = "." if n_el.find("dot") is not None else ""
        chord_txt = "+" if n_el.find("chord") is not None else ""
        ties = [t.get("type") for t in n_el.findall("tie") if t.get("type")]
        tie_txt = f"~{'/'.join(ties)}" if ties else ""
        tuplet_txt = "(tup)" if n_el.find("time-modification") is not None else ""
        fing = n_el.findtext("./notations/technical/fingering")
        fing_txt = f"[f{fing.strip()}]" if fing else ""
        if n_el.find("rest") is not None:
            note_tokens.append(f"#{n_counter}[s{staff_txt}v{voice_txt}]:R({typ_txt}{dot_txt})")
        else:
            p_node = n_el.find("pitch")
            lbl = _format_pitch_label(p_node) if p_node is not None else "?"
            note_tokens.append(
                f"#{n_counter}[s{staff_txt}v{voice_txt}]:{chord_txt}{lbl}({typ_txt}{dot_txt}{tuplet_txt}){tie_txt}{fing_txt}"
            )
    return " ".join(note_tokens) if note_tokens else "empty"


def _build_page_measure_summaries(musicxml: str, page_count: int) -> list[tuple[int, int, int, str]]:
    """Build concise per-page MusicXML measure summaries matched in page order."""
    try:
        root = ET.fromstring(musicxml)
    except ET.ParseError:
        return [(1, 1, 1, "Unparseable MusicXML")]

    parts = root.findall("./part")
    if not parts:
        return [(1, 1, 1, "No parts present")]

    first_measures = parts[0].findall("./measure")
    total_measures = len(first_measures)
    if total_measures == 0:
        return [(1, 1, 1, "No measures present")]

    # Detect explicit new-page markers if present on first part
    page_breaks: list[int] = [0]
    for idx, m_el in enumerate(first_measures):
        if idx == 0:
            continue
        pr = m_el.find("./print")
        if pr is not None and (pr.get("new-page") or "").lower() == "yes":
            page_breaks.append(idx)

    ranges: list[tuple[int, int]] = []
    safe_pages = max(1, page_count)
    if len(page_breaks) == safe_pages:
        for i, start_idx in enumerate(page_breaks):
            end_idx = page_breaks[i + 1] if i + 1 < len(page_breaks) else total_measures
            ranges.append((start_idx, end_idx))
    else:
        step = max(1, math.ceil(total_measures / safe_pages))
        for p_idx in range(safe_pages):
            s_idx = min(total_measures, p_idx * step)
            e_idx = total_measures if p_idx == safe_pages - 1 else min(total_measures, (p_idx + 1) * step)
            if s_idx < e_idx:
                ranges.append((s_idx, e_idx))

    summaries: list[tuple[int, int, int, str]] = []
    for p_num, (start_idx, end_idx) in enumerate(ranges, start=1):
        lines: list[str] = []
        first_m_num = _parse_measure_number(first_measures[start_idx].get("number"), start_idx)
        last_m_num = _parse_measure_number(first_measures[end_idx - 1].get("number"), end_idx - 1)
        for m_idx in range(start_idx, end_idx):
            part_chunks: list[str] = []
            m_label_num = _parse_measure_number(first_measures[m_idx].get("number"), m_idx)
            for p_el in parts:
                pid = p_el.get("id") or "P1"
                p_measures = p_el.findall("./measure")
                if m_idx >= len(p_measures):
                    continue
                part_chunks.append(f"{pid}:{_summarize_measure_notes(p_measures[m_idx])}")
            lines.append(f"m.{m_label_num}: " + " | ".join(part_chunks))
        summaries.append((p_num, first_m_num, last_m_num, "\n".join(lines)))

    return summaries


def _is_pdf_source(src_path: Path, mime_hint: str, raw: bytes | None = None) -> bool:
    if "pdf" in (mime_hint or "").lower() or src_path.suffix.lower() == ".pdf":
        return True
    if raw is not None:
        return raw.lstrip().startswith(b"%PDF-")
    return False


def _model_supports_direct_pdf(model_name: str) -> bool:
    low = (model_name or "").strip().lower()
    if not low.startswith("gemini-"):
        return False
    unsupported = ("embedding", "aqa", "imagen", "veo", "tts")
    return not any(tok in low for tok in unsupported)


def _sanitize_ai_error_text(text: str, api_key: str) -> str:
    cleaned = str(text or "").strip()
    if api_key:
        cleaned = cleaned.replace(api_key, "[REDACTED]")
    cleaned = re.sub(r"([?&](?:api_)?key=)[^&\s]+", r"\1[REDACTED]", cleaned, flags=re.IGNORECASE)
    return cleaned


def _strip_gemini_model_name(raw_model: str | None) -> str:
    """Trim whitespace/slashes and strip leading 'models/' prefix or ':generateContent' suffix."""
    cleaned = (raw_model or "").strip().strip("/")
    while cleaned.lower().startswith("models/"):
        cleaned = cleaned[len("models/") :].strip().strip("/")
    if cleaned.lower().endswith(":generatecontent"):
        cleaned = cleaned[: -len(":generatecontent")].strip().strip("/")
    return cleaned


def _normalize_gemini_model_name(raw_model: str | None) -> str:
    """Normalize a configured Gemini model identifier and supply the single default when empty."""
    return _strip_gemini_model_name(raw_model) or DEFAULT_GEMINI_VISION_MODEL


def build_gemini_url(model: str) -> str:
    """Build the normalized Gemini v1beta generateContent REST URL for ``model``."""
    clean_model = _normalize_gemini_model_name(model)
    return (
        "https://generativelanguage.googleapis.com/v1beta/"
        f"models/{clean_model}:generateContent"
    )


def _sanitized_url_path(url: str) -> str:
    """Return the URL path component without host or query parameters."""
    return urlsplit(str(url or "")).path or "<unknown-path>"


def _extract_google_error_message(resp: Any, api_key: str, max_len: int = 240) -> str:
    """Extract a redacted, truncated Google JSON error.message or fallback response snippet."""
    raw_msg = ""
    json_fn = getattr(resp, "json", None)
    if callable(json_fn):
        try:
            parsed = json_fn()
            if isinstance(parsed, dict):
                err = parsed.get("error")
                if isinstance(err, dict) and err.get("message"):
                    raw_msg = str(err.get("message"))
                elif parsed:
                    raw_msg = json.dumps(parsed, ensure_ascii=True)
        except Exception:
            raw_msg = ""
    if not raw_msg:
        raw_text = getattr(resp, "text", None)
        if isinstance(raw_text, str) and raw_text.strip():
            raw_msg = raw_text
    collapsed = re.sub(r"\s+", " ", raw_msg).strip()
    sanitized = _sanitize_ai_error_text(collapsed, api_key)
    if len(sanitized) > max_len:
        return sanitized[: max_len - 3].rstrip() + "..."
    return sanitized or "<empty response body>"


def _log_gemini_http_diagnostic(
    *,
    operation: str,
    model: str,
    status_code: int,
    url: str,
    resp: Any,
    api_key: str,
) -> str:
    """Log safe HTTP 400/404 diagnostics (no API keys, headers, image bytes, or payloads)."""
    msg = _extract_google_error_message(resp, api_key)
    logger.warning(
        "Gemini %s HTTP %d: model=%s path=%s message=%s",
        operation,
        status_code,
        model,
        _sanitized_url_path(url),
        msg,
    )
    return msg


@dataclass
class _PreparedVerificationPage:
    """Verification-only derivative page paired with its untouched high-resolution source."""

    page_num: int
    derivative_path: Path
    source_path: Path
    mime_type: str = VERIFICATION_IMAGE_MIME_TYPE
    was_downscaled: bool = False
    encoded_b64: str | None = None


def _normalize_image_file(
    src_path: Path,
    out_img: Path,
    *,
    max_side: int = MAX_VERIFICATION_IMAGE_SIDE,
    quality: int = VERIFICATION_IMAGE_JPEG_QUALITY,
) -> tuple[Path, bool]:
    """Create a verification-only JPEG derivative, preserving the original file unchanged."""
    was_downscaled = False
    with Image.open(src_path) as im:
        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        if has_alpha:
            rgba = im.convert("RGBA")
            bg = Image.new("RGB", rgba.size, (255, 255, 255))
            bg.paste(rgba, mask=rgba.split()[-1])
            rgba.close()
            rgb = bg
        else:
            rgb = im.convert("RGB")
        try:
            if max(rgb.size) > max_side:
                scale = max_side / float(max(rgb.size))
                resized = rgb.resize(
                    (max(1, int(round(rgb.width * scale))), max(1, int(round(rgb.height * scale)))),
                    Image.Resampling.LANCZOS,
                )
                rgb.close()
                rgb = resized
                was_downscaled = True
            rgb.save(
                out_img,
                format="JPEG",
                quality=quality,
                optimize=True,
                subsampling=0,
            )
        finally:
            rgb.close()
    return out_img, was_downscaled


def _prepare_source_page_images(
    source_files: list[tuple[Path, str]],
    work_dir: Path,
) -> list[_PreparedVerificationPage]:
    """Render PDFs / normalize source images into verification JPEG derivatives inside ``work_dir``."""
    from app.notation.omr import render_pdf_pages_to_images

    ordered_pages: list[_PreparedVerificationPage] = []
    derivative_cache: dict[tuple[Path, int, int], tuple[Path, bool]] = {}
    page_cursor = 1

    def _build_cached_derivative(src: Path, target: Path, max_side: int, quality: int) -> tuple[Path, bool]:
        cache_key = (src.resolve(), max_side, quality)
        if cache_key in derivative_cache:
            return derivative_cache[cache_key]
        out_path, downscaled = _normalize_image_file(src, target, max_side=max_side, quality=quality)
        derivative_cache[cache_key] = (out_path, downscaled)
        return out_path, downscaled

    for src_path, mime_hint in source_files:
        if not src_path.exists():
            continue
        raw = src_path.read_bytes()
        if _is_pdf_source(src_path, mime_hint, raw):
            pdf_dir = work_dir / f"pdf_pages_{page_cursor}"
            rendered = render_pdf_pages_to_images(src_path, pdf_dir, dpi=PDF_VERIFICATION_RENDER_DPI)
            for p_img in rendered:
                out_img = work_dir / f"page_{page_cursor:03d}.jpg"
                deriv, downscaled = _build_cached_derivative(
                    p_img, out_img, MAX_VERIFICATION_IMAGE_SIDE, VERIFICATION_IMAGE_JPEG_QUALITY
                )
                ordered_pages.append(
                    _PreparedVerificationPage(
                        page_num=page_cursor,
                        derivative_path=deriv,
                        source_path=p_img,
                        mime_type=VERIFICATION_IMAGE_MIME_TYPE,
                        was_downscaled=downscaled,
                    )
                )
                page_cursor += 1
        else:
            out_img = work_dir / f"page_{page_cursor:03d}.jpg"
            deriv, downscaled = _build_cached_derivative(
                src_path, out_img, MAX_VERIFICATION_IMAGE_SIDE, VERIFICATION_IMAGE_JPEG_QUALITY
            )
            ordered_pages.append(
                _PreparedVerificationPage(
                    page_num=page_cursor,
                    derivative_path=deriv,
                    source_path=src_path,
                    mime_type=VERIFICATION_IMAGE_MIME_TYPE,
                    was_downscaled=downscaled,
                )
            )
            page_cursor += 1
    return ordered_pages


def _extract_gemini_json_payload(response_data: dict[str, Any]) -> dict[str, Any]:
    candidates = response_data.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        raise ValueError("Gemini returned no candidates.")
    parts = ((candidates[0] or {}).get("content") or {}).get("parts")
    if not isinstance(parts, list) or not parts:
        raise ValueError("Gemini candidate contained no content parts.")
    text_chunks = [str(p.get("text")) for p in parts if isinstance(p, dict) and p.get("text")]
    raw_text = "\n".join(text_chunks).strip()
    if raw_text.startswith("```"):
        raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.IGNORECASE).strip()
    parsed = json.loads(raw_text)
    if not isinstance(parsed, dict):
        raise ValueError("Gemini JSON root must be an object.")
    return parsed


def _extract_measure_lyric_boundary_states(measure_el: ET.Element) -> tuple[dict[str, str], dict[str, str]]:
    """Return (first_syllabic_by_verse, last_syllabic_by_verse) for a measure."""
    first_state: dict[str, str] = {}
    last_state: dict[str, str] = {}
    for note_el in measure_el.findall("./note"):
        for lyr_el in note_el.findall("./lyric"):
            num = (lyr_el.get("number") or "1").strip() or "1"
            syll = (lyr_el.findtext("syllabic") or "single").strip().lower()
            if num not in first_state:
                first_state[num] = syll
            last_state[num] = syll
    return first_state, last_state


def _extract_measure_tie_boundary(measure_el: ET.Element) -> tuple[set[str], set[str]]:
    """Return (stopped_pitches_at_start, unclosed_start_pitches_at_end) for a measure."""
    open_ties: set[str] = set()
    dangling_stops: set[str] = set()
    for note_el in measure_el.findall("./note"):
        p_el = note_el.find("pitch")
        if p_el is None:
            continue
        p_lbl = _format_pitch_label(p_el)
        types = {(t.get("type") or "").strip().lower() for t in note_el.findall("tie")}
        if "stop" in types:
            if p_lbl in open_ties:
                open_ties.discard(p_lbl)
            else:
                dangling_stops.add(p_lbl)
        if "start" in types:
            open_ties.add(p_lbl)
    return dangling_stops, open_ties


def validate_measure_patch(
    original_musicxml: str,
    *,
    part_id: str | None,
    measure_number: int,
    proposed_measure_xml: str,
) -> tuple[bool, list[str], ET.Element | None]:
    """Validate a proposed <measure> XML patch independently against MusicXML rules and surrounding context."""
    reasons: list[str] = []
    raw_patch = (proposed_measure_xml or "").strip()
    if not raw_patch or len(raw_patch) > 65536:
        return False, ["Proposed measure XML is empty or exceeds maximum allowed size."], None

    try:
        patch_el = ET.fromstring(raw_patch)
    except ET.ParseError as exc:
        return False, [f"Proposed measure XML is malformed: {exc}"], None

    if patch_el.tag.split("}")[-1] != "measure":
        return False, [f"Proposed patch root element must be <measure>, got <{patch_el.tag}>."], None

    if _parse_measure_number(patch_el.get("number"), -1) != measure_number:
        reasons.append(
            f"Patched measure number '{patch_el.get('number')}' does not match target measure {measure_number}."
        )

    try:
        orig_root = ET.fromstring(original_musicxml)
    except ET.ParseError as exc:
        return False, [f"Original MusicXML cannot be parsed: {exc}"], None

    parts = orig_root.findall("./part")
    target_part = next((p for p in parts if part_id and p.get("id") == part_id), None)
    if target_part is None:
        target_part = parts[0] if (len(parts) == 1 or not part_id) else None
    if target_part is None:
        return False, [f"Target part '{part_id}' not found in original score."], None

    measures = target_part.findall("./measure")
    target_idx: int | None = None
    active_divisions = 1
    active_beats = 4
    active_beat_type = 4
    orig_declared_attrs = False
    orig_declared_clef = False

    for idx, m_el in enumerate(measures):
        m_divisions = active_divisions
        m_beats = active_beats
        m_beat_type = active_beat_type
        m_had_clef = False
        m_had_time = False
        for attr_el in m_el.findall("./attributes"):
            div_val = _parse_int_text(attr_el.find("divisions"))
            if div_val is not None and div_val > 0:
                m_divisions = div_val
            time_el = attr_el.find("time")
            if time_el is not None:
                b_val = _parse_int_text(time_el.find("beats"))
                bt_val = _parse_int_text(time_el.find("beat-type"))
                if b_val and bt_val and bt_val in (1, 2, 4, 8, 16, 32):
                    m_beats = b_val
                    m_beat_type = bt_val
                    m_had_time = True
            if attr_el.find("clef") is not None:
                m_had_clef = True

        if _parse_measure_number(m_el.get("number"), idx) == measure_number:
            target_idx = idx
            active_divisions = m_divisions
            active_beats = m_beats
            active_beat_type = m_beat_type
            orig_declared_attrs = m_el.find("./attributes") is not None and (idx == 0 or m_had_time)
            orig_declared_clef = m_had_clef
            break
        active_divisions = m_divisions
        active_beats = m_beats
        active_beat_type = m_beat_type

    if target_idx is None:
        return False, [f"Target measure {measure_number} not found in original score."], None

    orig_measure_el = measures[target_idx]
    prev_measure_el = measures[target_idx - 1] if target_idx > 0 else None
    next_measure_el = measures[target_idx + 1] if target_idx + 1 < len(measures) else None

    patch_divisions = active_divisions
    patch_beats = active_beats
    patch_beat_type = active_beat_type
    patch_has_clef = False
    patch_has_time = False
    patch_has_divisions = False

    for attr_el in patch_el.findall("./attributes"):
        div_node = attr_el.find("divisions")
        if div_node is not None:
            div_val = _parse_int_text(div_node)
            if div_val is None or div_val <= 0:
                reasons.append("Patched measure declares non-positive <divisions>.")
            else:
                patch_divisions = div_val
                patch_has_divisions = True
        time_el = attr_el.find("time")
        if time_el is not None:
            b_val = _parse_int_text(time_el.find("beats"))
            bt_val = _parse_int_text(time_el.find("beat-type"))
            if b_val is None or bt_val is None or b_val <= 0 or bt_val not in (1, 2, 4, 8, 16, 32):
                reasons.append("Patched measure declares an invalid <time> signature.")
            elif (b_val, bt_val) != (active_beats, active_beat_type):
                reasons.append(
                    f"Patched measure alters time signature ({b_val}/{bt_val} vs active {active_beats}/{active_beat_type})."
                )
            else:
                patch_beats = b_val
                patch_beat_type = bt_val
                patch_has_time = True
        for clef_el in attr_el.findall("clef"):
            sign = (clef_el.findtext("sign") or "").strip()
            if sign not in VALID_CLEFS:
                reasons.append(f"Patched measure uses invalid clef sign '{sign}'.")
            else:
                patch_has_clef = True

    if target_idx == 0 and orig_declared_attrs:
        if orig_measure_el.find("./attributes/divisions") is not None and not patch_has_divisions:
            reasons.append("Measure 1 patch must preserve <divisions>.")
        if orig_measure_el.find("./attributes/time") is not None and not patch_has_time:
            reasons.append("Measure 1 patch must preserve opening <time> signature.")
    if orig_declared_clef and not patch_has_clef:
        reasons.append(f"Patched measure {measure_number} dropped a required <clef> declaration.")

    orig_rhythm = _compute_measure_rhythm_details(
        orig_measure_el,
        divisions=active_divisions,
        beats=active_beats,
        beat_type=active_beat_type,
    )
    patch_rhythm = _compute_measure_rhythm_details(
        patch_el,
        divisions=patch_divisions,
        beats=patch_beats,
        beat_type=patch_beat_type,
    )

    if patch_rhythm["note_elements"] == 0:
        reasons.append("Patched measure contains no <note> or <rest> elements.")
    if orig_rhythm["pitched_note_count"] > 0 and patch_rhythm["pitched_note_count"] == 0:
        reasons.append("Patched measure removes all pitched notes from an active measure.")
    missing_staves = orig_rhythm["staves_with_pitched_notes"] - patch_rhythm["staves_with_pitched_notes"]
    if missing_staves:
        reasons.append(f"Patched measure drops pitched notes on staff {sorted(missing_staves)}.")
    if patch_rhythm["malformed_pitches"]:
        reasons.append("Patched measure contains malformed <pitch> elements.")
    if patch_rhythm["missing_duration_indices"]:
        reasons.append("Patched measure contains notes missing positive <duration>.")
    reasons.extend(patch_rhythm["tuplet_errors"])

    expected_ticks = patch_rhythm["expected_ticks"]
    tol = patch_rhythm["tol"]
    max_span = patch_rhythm["max_span"]
    orig_expected_ticks = orig_rhythm["expected_ticks"]
    orig_tol = orig_rhythm["tol"]
    is_implicit_pickup = (patch_el.get("implicit") or "").strip().lower() == "yes" or measure_number == 0
    is_pickup_allowed = target_idx == 0 and (is_implicit_pickup or (0 < max_span <= expected_ticks + tol))
    is_final_incomplete = (target_idx == len(measures) - 1) and (0 < max_span <= expected_ticks + tol)

    orig_pitched = orig_rhythm["pitched_note_count"]
    patch_pitched = patch_rhythm["pitched_note_count"]
    if orig_pitched >= 3 and patch_pitched < orig_pitched - max(1, orig_pitched // 3):
        reasons.append(
            f"Patched measure {measure_number} removes too many original pitched notes ({patch_pitched} vs {orig_pitched})."
        )

    for (s_k, v_k), v_span in patch_rhythm["voice_spans"].items():
        if v_span > expected_ticks + tol:
            reasons.append(
                f"Patched measure {measure_number} staff {s_k} voice {v_k} overflows {patch_beats}/{patch_beat_type} "
                f"({v_span / max(1, patch_divisions):.2f} vs {patch_beats * (4.0 / max(1, patch_beat_type)):.2f} quarter beats)."
            )

    if not (is_pickup_allowed or is_final_incomplete):
        for (s_k, v_k), orig_span in orig_rhythm["voice_spans"].items():
            if orig_span < orig_expected_ticks - orig_tol:
                continue
            if (s_k, v_k) not in patch_rhythm["voice_spans"]:
                reasons.append(
                    f"Patched measure {measure_number} drops active staff {s_k} voice {v_k}."
                )
            elif patch_rhythm["voice_spans"][(s_k, v_k)] < expected_ticks - tol:
                reasons.append(
                    f"Patched measure {measure_number} staff {s_k} voice {v_k} underflows {patch_beats}/{patch_beat_type}."
                )

    if max_span > expected_ticks + tol:
        reasons.append(
            f"Patched measure {measure_number} still overflows {patch_beats}/{patch_beat_type} "
            f"({max_span / max(1, patch_divisions):.2f} vs {patch_beats * (4.0 / max(1, patch_beat_type)):.2f} quarter beats)."
        )
    elif max_span < expected_ticks - tol and not (is_pickup_allowed or is_final_incomplete):
        reasons.append(
            f"Patched measure {measure_number} underflows {patch_beats}/{patch_beat_type} "
            f"({max_span / max(1, patch_divisions):.2f} vs {patch_beats * (4.0 / max(1, patch_beat_type)):.2f} quarter beats)."
        )

    # Validate <harmony> placement (valid roots, within bar capacity, no duplicate beat overlap per staff)
    # and <lyric> attachments & syllable ordering
    cursor_ticks = 0.0
    harmony_positions: set[tuple[str, int]] = set()
    prev_last_syll: dict[str, str] = (
        _extract_measure_lyric_boundary_states(prev_measure_el)[1]
        if prev_measure_el is not None
        else {}
    )
    next_first_syll: dict[str, str] = (
        _extract_measure_lyric_boundary_states(next_measure_el)[0]
        if next_measure_el is not None
        else {}
    )
    active_syll_state: dict[str, str] = dict(prev_last_syll)
    seen_verse_in_patch: set[str] = set()

    for child in patch_el:
        tag = child.tag.split("}")[-1]
        if tag == "harmony":
            r_step = (child.findtext("./root/root-step") or "").strip().upper()
            r_alter = _parse_int_text(child.find("./root/root-alter"), 0)
            kind_el = child.find("./kind")
            if r_step not in VALID_STEPS or r_alter is None or r_alter < -2 or r_alter > 2 or kind_el is None:
                reasons.append("Patched measure contains malformed <harmony> chord symbol.")
                continue
            h_staff = (child.findtext("staff") or "1").strip() or "1"
            h_offset = float(_parse_int_text(child.find("offset"), 0) or 0)
            h_tick = round(max(0.0, cursor_ticks + h_offset) * 100.0)
            if cursor_ticks + h_offset >= expected_ticks + tol or cursor_ticks + h_offset < -tol:
                reasons.append("Patched measure places a <harmony> chord outside measure boundaries.")
            if (h_staff, h_tick) in harmony_positions:
                reasons.append(
                    f"Patched measure {measure_number} has overlapping <harmony> chord symbols at the same rhythmic position."
                )
            harmony_positions.add((h_staff, h_tick))
        elif tag == "note":
            is_grace = child.find("grace") is not None
            is_chord = child.find("chord") is not None
            is_rest = child.find("rest") is not None
            for lyr_el in child.findall("./lyric"):
                if is_rest or is_chord:
                    reasons.append("Patched measure attaches a <lyric> syllable to a rest or chord tone.")
                l_text = (lyr_el.findtext("text") or "").strip()
                if not l_text:
                    reasons.append("Patched measure contains an empty <lyric><text> element.")
                syll = (lyr_el.findtext("syllabic") or "single").strip().lower()
                if syll not in _VALID_SYLLABIC:
                    reasons.append(f"Patched measure has invalid <syllabic> value '{syll}'.")
                else:
                    v_num = (lyr_el.get("number") or "1").strip() or "1"
                    prev_state = active_syll_state.get(v_num, "single")
                    in_word = prev_state in ("begin", "middle")
                    if in_word and syll not in ("middle", "end"):
                        reasons.append(
                            f"Lyric verse {v_num} expects 'middle' or 'end' syllable continuation, found '{syll}'."
                        )
                    elif not in_word and syll in ("middle", "end"):
                        reasons.append(
                            f"Lyric verse {v_num} found orphan '{syll}' syllable without preceding 'begin'."
                        )
                    active_syll_state[v_num] = syll
                    seen_verse_in_patch.add(v_num)
            if not is_grace and not is_chord:
                dur_val = _parse_int_text(child.find("duration"), 0) or 0
                cursor_ticks += float(max(0, dur_val))
        elif tag == "backup":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            cursor_ticks = max(0.0, cursor_ticks - float(max(0, dur_val)))
        elif tag == "forward":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            cursor_ticks += float(max(0, dur_val))

    for v_num, next_first in next_first_syll.items():
        if v_num not in seen_verse_in_patch:
            continue
        end_state = active_syll_state.get(v_num, "single")
        if next_first in ("middle", "end") and end_state not in ("begin", "middle"):
            reasons.append(
                f"Lyric verse {v_num} ends on '{end_state}' before measure {measure_number + 1} continuation '{next_first}'."
            )
        elif next_first in ("begin", "single") and end_state in ("begin", "middle"):
            reasons.append(
                f"Lyric verse {v_num} leaves unclosed '{end_state}' hyphenation before measure {measure_number + 1}."
            )

    # Check cross-barline incoming ties when preceding measure exists
    if prev_measure_el is not None:
        dangling_stops, _ = _extract_measure_tie_boundary(patch_el)
        _, prev_open_ties = _extract_measure_tie_boundary(prev_measure_el)
        bad_stops = dangling_stops - prev_open_ties
        if bad_stops:
            reasons.append(
                f"Patched measure has <tie type='stop'/> on {sorted(bad_stops)} without matching incoming tie."
            )

    # Check cross-barline outgoing ties when following measure exists
    if next_measure_el is not None:
        next_dangling_stops, _ = _extract_measure_tie_boundary(next_measure_el)
        _, orig_open_ties = _extract_measure_tie_boundary(orig_measure_el)
        _, patch_open_ties = _extract_measure_tie_boundary(patch_el)
        dropped_outgoing = (orig_open_ties & next_dangling_stops) - patch_open_ties
        if dropped_outgoing:
            reasons.append(
                f"Patched measure drops outgoing tie continuation on {sorted(dropped_outgoing)} expected by measure {measure_number + 1}."
            )

    if reasons:
        return False, list(dict.fromkeys(reasons)), None

    # Full-score splice check
    spliced_root = copy.deepcopy(orig_root)
    s_parts = spliced_root.findall("./part")
    s_part = next((p for p in s_parts if part_id and p.get("id") == part_id), s_parts[0])
    s_measures = s_part.findall("./measure")
    s_child_idx = list(s_part).index(s_measures[target_idx])
    new_measure_el = copy.deepcopy(patch_el)
    s_part[s_child_idx] = new_measure_el

    if patch_has_divisions and patch_divisions != active_divisions and target_idx + 1 < len(s_measures):
        following_m = s_measures[target_idx + 1]
        if following_m.find("./attributes/divisions") is None:
            f_attr = following_m.find("./attributes")
            if f_attr is None:
                f_attr = ET.Element("attributes")
                following_m.insert(0, f_attr)
            div_restore = ET.Element("divisions")
            div_restore.text = str(active_divisions)
            f_attr.insert(0, div_restore)

    spliced_xml = ET.tostring(spliced_root, encoding="unicode")
    spliced_report = evaluate_omr_structure(spliced_xml)
    target_part_id = s_part.get("id") or "P1"
    for f in spliced_report.findings:
        if (
            f.measure == measure_number
            and (f.part_id is None or f.part_id == target_part_id)
            and f.category in ("rhythm_overflow", "rhythm_underflow", "missing_duration", "tuplet", "invalid_attributes")
        ):
            reasons.append(f.description)

    if reasons:
        return False, list(dict.fromkeys(reasons)), None
    return True, [], patch_el


_STRUCTURAL_RHYTHM_CATEGORIES = frozenset({"rhythm_overflow", "rhythm_underflow"})


def _build_flagged_measure_context(
    musicxml: str,
    flagged_measures: list[int],
    page_m_start: int,
    page_m_end: int,
    *,
    structural_findings: list[OmrFinding] | None = None,
) -> str:
    """Extract raw MusicXML, rhythm diagnostics, and adjacent context for flagged measures in [page_m_start, page_m_end]."""
    in_range_set = {m for m in flagged_measures if page_m_start <= m <= page_m_end}
    rhythm_priority_set = {
        f.measure
        for f in (structural_findings or [])
        if f.category in _STRUCTURAL_RHYTHM_CATEGORIES and page_m_start <= f.measure <= page_m_end
    }
    ordered_targets = [
        *sorted(rhythm_priority_set),
        *sorted(in_range_set - rhythm_priority_set),
    ]
    if not ordered_targets:
        return ""
    try:
        root = ET.fromstring(musicxml)
    except ET.ParseError:
        return ""

    findings_by_key: dict[tuple[str | None, int], list[OmrFinding]] = {}
    for sf in structural_findings or []:
        findings_by_key.setdefault((sf.part_id, sf.measure), []).append(sf)

    candidate_blocks: dict[tuple[str, int], tuple[bool, str]] = {}
    for p_idx, part_el in enumerate(root.findall("./part"), start=1):
        pid = part_el.get("id") or f"P{p_idx}"
        divisions = 1
        beats = 4
        beat_type = 4
        measures = part_el.findall("./measure")
        for m_idx, m_el in enumerate(measures):
            for attr_el in m_el.findall("./attributes"):
                d_val = _parse_int_text(attr_el.find("divisions"))
                if d_val and d_val > 0:
                    divisions = d_val
                t_el = attr_el.find("time")
                if t_el is not None:
                    bv = _parse_int_text(t_el.find("beats"))
                    btv = _parse_int_text(t_el.find("beat-type"))
                    if bv and btv:
                        beats, beat_type = bv, btv
            m_num = _parse_measure_number(m_el.get("number"), m_idx)
            if m_num not in in_range_set:
                continue

            rhythm = _compute_measure_rhythm_details(
                m_el,
                divisions=divisions,
                beats=beats,
                beat_type=beat_type,
            )
            voices = sorted({(n.findtext("voice") or "1").strip() or "1" for n in m_el.findall("./note")})
            staves = sorted({_parse_int_text(n.find("staff"), 1) or 1 for n in m_el.findall("./note")})
            expected_q = rhythm["expected_ticks"] / float(max(1, divisions))
            actual_q = rhythm["max_span"] / float(max(1, divisions))
            voice_span_str = (
                ", ".join(
                    f"s{sk}:v{vk}={span / float(max(1, divisions)):.2f}q ({int(round(span))}t)"
                    for (sk, vk), span in sorted(rhythm["voice_spans"].items())
                )
                or "none"
            )
            is_pickup = (m_el.get("implicit") or "").strip().lower() == "yes" or m_num == 0 or (
                m_idx == 0 and 0 < rhythm["max_span"] <= rhythm["expected_ticks"] + rhythm["tol"]
                and rhythm["max_span"] < rhythm["expected_ticks"] - rhythm["tol"]
            )
            is_final = m_idx == len(measures) - 1

            matching_struct = [
                *findings_by_key.get((pid, m_num), []),
                *findings_by_key.get((None, m_num), []),
            ]
            struct_lines = [
                f"  Structural finding [{sf.category}]: {sf.description}"
                for sf in matching_struct
            ]

            adjacent_lines: list[str] = []
            if m_idx > 0:
                prev_el = measures[m_idx - 1]
                prev_num = _parse_measure_number(prev_el.get("number"), m_idx - 1)
                _, prev_open = _extract_measure_tie_boundary(prev_el)
                _, prev_syll = _extract_measure_lyric_boundary_states(prev_el)
                prev_summary = _summarize_measure_notes(prev_el)[:220]
                boundary_bits = ""
                if prev_open or prev_syll:
                    boundary_bits = f" | prev_ties={sorted(prev_open)} prev_syllabic={prev_syll}"
                adjacent_lines.append(f"  Adjacent m.{prev_num}: {prev_summary}{boundary_bits}")

            if m_idx + 1 < len(measures):
                next_el = measures[m_idx + 1]
                next_num = _parse_measure_number(next_el.get("number"), m_idx + 1)
                next_stops, _ = _extract_measure_tie_boundary(next_el)
                next_first_syll, _ = _extract_measure_lyric_boundary_states(next_el)
                next_summary = _summarize_measure_notes(next_el)[:220]
                next_bits = ""
                if next_stops or next_first_syll:
                    next_bits = f" | next_tie_stops={sorted(next_stops)} next_syllabic={next_first_syll}"
                adjacent_lines.append(f"  Adjacent m.{next_num}: {next_summary}{next_bits}")

            detail_block = "\n".join([*struct_lines, *adjacent_lines])
            detail_section = f"\n{detail_block}" if detail_block else ""
            m_xml = ET.tostring(m_el, encoding="unicode")
            block = (
                f"[Flagged Part {pid} Measure {m_num} | active time={beats}/{beat_type}, divisions={divisions}, "
                f"expected={expected_q:.2f} quarter beats ({int(round(rhythm['expected_ticks']))} ticks), "
                f"actual={actual_q:.2f} quarter beats ({int(round(rhythm['max_span']))} ticks), "
                f"voice_spans={{{voice_span_str}}}, pickup={'yes' if is_pickup else 'no'}, "
                f"final_measure={'yes' if is_final else 'no'}, voices={voices or ['1']}, "
                f"staves={staves or [1]}]{detail_section}\n"
                f"{m_xml}"
            )
            has_rhythm = m_num in rhythm_priority_set or any(
                sf.category in _STRUCTURAL_RHYTHM_CATEGORIES for sf in matching_struct
            )
            candidate_blocks[(pid, m_num)] = (has_rhythm, block)

    ordered_keys = sorted(
        candidate_blocks.keys(),
        key=lambda item: (0 if candidate_blocks[item][0] else 1, item[1], item[0]),
    )
    chunks: list[str] = []
    total_chars = 0
    for key in ordered_keys:
        block = candidate_blocks[key][1]
        if chunks and total_chars + len(block) > 24000:
            break
        chunks.append(block)
        total_chars += len(block)
    return "\n\n".join(chunks)


def _rescale_measure_divisions(measure_el: ET.Element, old_divisions: int, factor: int) -> None:
    """Multiply <divisions> and all tick counts inside a <measure> element by an integer factor."""
    if factor <= 1:
        return
    new_divisions = old_divisions * factor
    attr_el = measure_el.find("./attributes")
    if attr_el is None:
        attr_el = ET.Element("attributes")
        measure_el.insert(0, attr_el)
    div_el = attr_el.find("divisions")
    if div_el is None:
        div_el = ET.Element("divisions")
        attr_el.insert(0, div_el)
    div_el.text = str(new_divisions)

    for child in measure_el:
        tag = child.tag.split("}")[-1]
        if tag in ("note", "backup", "forward"):
            dur_el = child.find("duration")
            dur_val = _parse_int_text(dur_el)
            if dur_el is not None and dur_val is not None and dur_val > 0:
                dur_el.text = str(dur_val * factor)
        elif tag == "harmony":
            off_el = child.find("offset")
            off_val = _parse_int_text(off_el)
            if off_el is not None and off_val is not None:
                off_el.text = str(off_val * factor)


def _collect_voice_timelines(measure_el: ET.Element) -> dict[str, Any]:
    """Collect per-(staff, voice) rhythmic events, backup elements, and harmony ticks inside a measure."""
    cursor_pos = 0.0
    events_by_voice: dict[tuple[str, str], list[dict[str, Any]]] = {}
    last_event_by_voice: dict[tuple[str, str], dict[str, Any]] = {}
    backups: list[dict[str, Any]] = []
    harmony_ticks: list[tuple[str, float]] = []
    last_active_vkey: tuple[str, str] | None = None

    for child in list(measure_el):
        tag = child.tag.split("}")[-1]
        if tag == "note":
            staff_key = (child.findtext("staff") or "1").strip() or "1"
            voice_key = (child.findtext("voice") or "1").strip() or "1"
            vkey = (staff_key, voice_key)
            is_grace = child.find("grace") is not None
            is_chord = child.find("chord") is not None
            if is_grace:
                continue
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            if is_chord and vkey in last_event_by_voice:
                ev = last_event_by_voice[vkey]
                ev["notes"].append(child)
                ev["has_lyric"] = ev["has_lyric"] or (child.find("lyric") is not None)
                ev["has_notations"] = ev["has_notations"] or (child.find("notations") is not None)
                ev["has_tuplet_meta"] = ev["has_tuplet_meta"] or (
                    child.find("time-modification") is not None
                    or child.find("./notations/tuplet") is not None
                )
                last_active_vkey = vkey
                continue

            is_rest = child.find("rest") is not None
            beam_el = child.find("./beam[@number='1']") or child.find("./beam")
            beam1 = (beam_el.text or "").strip().lower() if beam_el is not None else ""
            ev = {
                "vkey": vkey,
                "primary": child,
                "notes": [child],
                "is_rest": is_rest,
                "duration": float(dur_val),
                "int_duration": int(dur_val),
                "start": cursor_pos,
                "end": cursor_pos + float(dur_val),
                "note_type": (child.findtext("type") or "").strip().lower(),
                "dot_count": len(child.findall("dot")),
                "has_lyric": child.find("lyric") is not None,
                "has_notations": child.find("notations") is not None,
                "has_tuplet_meta": (
                    child.find("time-modification") is not None
                    or child.find("./notations/tuplet") is not None
                ),
                "beam1": beam1,
            }
            cursor_pos += float(dur_val)
            events_by_voice.setdefault(vkey, []).append(ev)
            last_event_by_voice[vkey] = ev
            last_active_vkey = vkey
        elif tag == "backup":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            backups.append(
                {
                    "el": child,
                    "duration": float(max(0, dur_val)),
                    "preceding_vkey": last_active_vkey,
                    "cursor_before": cursor_pos,
                }
            )
            cursor_pos = max(0.0, cursor_pos - float(max(0, dur_val)))
        elif tag == "forward":
            dur_val = _parse_int_text(child.find("duration"), 0) or 0
            cursor_pos += float(max(0, dur_val))
        elif tag == "harmony":
            h_staff = (child.findtext("staff") or "1").strip() or "1"
            h_offset = float(_parse_int_text(child.find("offset"), 0) or 0)
            harmony_ticks.append((h_staff, max(0.0, cursor_pos + h_offset)))

    return {
        "events_by_voice": events_by_voice,
        "backups": backups,
        "harmony_ticks": harmony_ticks,
    }


def _adjust_post_voice_backup(
    backups: list[dict[str, Any]],
    vkey: tuple[str, str],
    old_voice_span: float,
    reduced_ticks: float,
    tol: float,
) -> None:
    """Keep subsequent simultaneous voices aligned when an overflowing voice shrinks."""
    for b_info in backups:
        if b_info["preceding_vkey"] != vkey:
            continue
        if abs(b_info["duration"] - old_voice_span) <= tol:
            new_backup = max(0, int(round(b_info["duration"] - reduced_ticks)))
            dur_el = b_info["el"].find("duration")
            if dur_el is not None:
                dur_el.text = str(new_backup)


def _try_remove_phantom_rest_in_voice(
    measure_el: ET.Element,
    *,
    vkey: tuple[str, str],
    voice_events: list[dict[str, Any]],
    backups: list[dict[str, Any]],
    harmony_ticks: list[tuple[str, float]],
    old_v_span: float,
    expected_ticks: float,
    tol: float,
) -> str | None:
    """Remove a provably invalid full-bar or trailing phantom rest without altering real notes or mid-bar rests."""
    excess = old_v_span - expected_ticks
    pitched_events = [ev for ev in voice_events if not ev["is_rest"]]
    if not pitched_events:
        return None

    # 1. Duplicate full-measure rest inside a voice that also contains complete pitched content
    for ev in voice_events:
        if not ev["is_rest"] or len(ev["notes"]) != 1:
            continue
        rest_el = ev["primary"].find("rest")
        is_whole_bar_rest = (
            (rest_el is not None and (rest_el.get("measure") or "").strip().lower() == "yes")
            or abs(ev["duration"] - expected_ticks) <= tol
        )
        if not is_whole_bar_rest:
            continue
        if abs((old_v_span - ev["duration"]) - expected_ticks) <= tol and not ev["has_lyric"] and not ev["has_notations"]:
            measure_el.remove(ev["primary"])
            _adjust_post_voice_backup(backups, vkey, old_v_span, ev["duration"], tol)
            return f"Removed invalid duplicate whole-bar rest in staff {vkey[0]} voice {vkey[1]}"

    # 2. Single trailing phantom rest at the very end of the voice (never remove mid-measure rests)
    last_ev = voice_events[-1]
    if (
        last_ev["is_rest"]
        and len(last_ev["notes"]) == 1
        and not last_ev["has_lyric"]
        and not last_ev["has_notations"]
        and abs(last_ev["duration"] - excess) <= tol
        and abs((old_v_span - last_ev["duration"]) - expected_ticks) <= tol
    ):
        has_harmony_at_tail = any(
            h_staff == vkey[0] and h_tick >= last_ev["start"] - tol
            for h_staff, h_tick in harmony_ticks
        )
        if not has_harmony_at_tail:
            measure_el.remove(last_ev["primary"])
            _adjust_post_voice_backup(backups, vkey, old_v_span, last_ev["duration"], tol)
            return f"Removed trailing phantom rest ({int(round(last_ev['duration']))} ticks) in staff {vkey[0]} voice {vkey[1]}"

    return None


def _insert_time_modification(note_el: ET.Element, *, actual_notes: int = 3, normal_notes: int = 2) -> None:
    """Attach <time-modification> cleanly to a <note> element without duplicate tags."""
    existing = note_el.find("time-modification")
    if existing is None:
        existing = ET.Element("time-modification")
        children = list(note_el)
        type_el = note_el.find("type")
        dur_el = note_el.find("duration")
        if type_el is not None:
            insert_idx = children.index(type_el) + 1
            while insert_idx < len(children) and children[insert_idx].tag.split("}")[-1] == "dot":
                insert_idx += 1
        elif dur_el is not None:
            insert_idx = children.index(dur_el) + 1
        else:
            insert_idx = len(children)
        note_el.insert(insert_idx, existing)
    else:
        for child in list(existing):
            existing.remove(child)

    act_el = ET.SubElement(existing, "actual-notes")
    act_el.text = str(actual_notes)
    norm_el = ET.SubElement(existing, "normal-notes")
    norm_el.text = str(normal_notes)


def _try_normalize_triplet_in_voice(
    measure_el: ET.Element,
    *,
    vkey: tuple[str, str],
    voice_events: list[dict[str, Any]],
    backups: list[dict[str, Any]],
    old_v_span: float,
    expected_ticks: float,
    divisions: int,
    tol: float,
) -> tuple[str | None, str | None, int]:
    """Detect and apply an unambiguous 3:2 triplet normalization in one overflowing voice.

    Returns (change_summary_or_none, decline_reason_or_none, scale_factor_used).
    """
    excess = old_v_span - expected_ticks
    grid_units = {"half": 1.0, "quarter": 1.0, "eighth": 0.5, "16th": 0.25}
    candidates: list[dict[str, Any]] = []

    for idx in range(len(voice_events) - 2):
        run = voice_events[idx : idx + 3]
        e0, e1, e2 = run
        if any(ev["has_tuplet_meta"] or ev["dot_count"] > 0 for ev in run):
            continue
        n_type = e0["note_type"]
        if n_type not in grid_units or e1["note_type"] != n_type or e2["note_type"] != n_type:
            continue
        d0 = e0["int_duration"]
        if d0 <= 0 or e1["int_duration"] != d0 or e2["int_duration"] != d0:
            continue
        expected_note_dur = float(divisions) * _NOTE_TYPE_QUARTERS[n_type]
        if abs(float(d0) - expected_note_dur) > tol:
            continue
        if sum(1 for ev in run if not ev["is_rest"]) < 2:
            continue
        if abs(e1["start"] - e0["end"]) > 0.5 or abs(e2["start"] - e1["end"]) > 0.5:
            continue
        if abs(float(d0) - excess) > tol or abs((old_v_span - float(d0)) - expected_ticks) > tol:
            continue
        grid_ticks = float(divisions) * grid_units[n_type]
        if grid_ticks > 0:
            nearest_grid = round(e0["start"] / grid_ticks) * grid_ticks
            if abs(e0["start"] - nearest_grid) > tol:
                continue

        beam_grouped = e0["beam1"] == "begin" and e1["beam1"] == "continue" and e2["beam1"] == "end"
        candidates.append(
            {
                "idx": idx,
                "run": run,
                "note_type": n_type,
                "orig_dur": d0,
                "beam_grouped": beam_grouped,
            }
        )

    if not candidates:
        return None, (
            f"Overflow in staff {vkey[0]} voice {vkey[1]} does not match an unambiguous 3:2 triplet or phantom rest pattern."
        ), 1

    chosen = candidates[0]
    if len(candidates) > 1:
        beamed = [c for c in candidates if c["beam_grouped"]]
        if len(beamed) == 1:
            chosen = beamed[0]
        else:
            return None, (
                f"Ambiguous rhythmic overflow in staff {vkey[0]} voice {vkey[1]}: "
                f"{len(candidates)} candidate triplet positions exist — manual review required."
            ), 1

    orig_dur = int(chosen["orig_dur"])
    scale_factor = 1 if (orig_dur % 3 == 0) else 3
    if scale_factor > 1:
        _rescale_measure_divisions(measure_el, divisions, scale_factor)
    scaled_dur = orig_dur * scale_factor
    triplet_dur = (2 * scaled_dur) // 3
    reduced_scaled = float(orig_dur * scale_factor)

    run = chosen["run"]
    for pos, ev in enumerate(run):
        for note_el in ev["notes"]:
            dur_el = note_el.find("duration")
            if dur_el is not None:
                dur_el.text = str(triplet_dur)
            _insert_time_modification(note_el, actual_notes=3, normal_notes=2)
        if pos in (0, 2):
            notations_el = ev["primary"].find("notations")
            if notations_el is None:
                notations_el = ET.SubElement(ev["primary"], "notations")
            tup_el = ET.SubElement(notations_el, "tuplet")
            tup_el.set("type", "start" if pos == 0 else "stop")

    _adjust_post_voice_backup(
        backups,
        vkey,
        old_v_span * float(scale_factor),
        reduced_scaled,
        tol * float(scale_factor),
    )
    summary = (
        f"Applied conservative 3:2 {chosen['note_type']}-note triplet scaling "
        f"in staff {vkey[0]} voice {vkey[1]}"
    )
    if scale_factor > 1:
        summary += f" (measure divisions {divisions}->{divisions * scale_factor})"
    return summary, None, scale_factor


def _auto_normalize_overflow_measure(
    original_musicxml: str,
    *,
    part_id: str | None,
    measure_number: int,
    structural_finding: OmrFinding | None = None,
) -> tuple[OmrFinding | None, str | None]:
    """Conservative deterministic fallback for flagged rhythmic measures when Gemini omits a patch.

    Only introduces 3:2 tuplets when evidence is unambiguous or removes provable phantom/duplicate rests.
    Never invents missing notes (underflow) or trims legitimate note/rest content to force a fit.
    """
    try:
        root = ET.fromstring(original_musicxml)
    except ET.ParseError as exc:
        return None, f"Score XML could not be parsed for deterministic repair: {exc}"

    parts = root.findall("./part")
    target_part = next((p for p in parts if part_id and p.get("id") == part_id), None)
    if target_part is None:
        target_part = parts[0] if (len(parts) == 1 or not part_id) else None
    if target_part is None:
        return None, f"Target part '{part_id}' was not found for deterministic repair."

    resolved_part_id = target_part.get("id") or part_id or "P1"
    measures = target_part.findall("./measure")
    divisions = 1
    beats = 4
    beat_type = 4
    orig_measure_el: ET.Element | None = None
    target_idx: int | None = None

    for idx, m_el in enumerate(measures):
        for attr_el in m_el.findall("./attributes"):
            div_val = _parse_int_text(attr_el.find("divisions"))
            if div_val and div_val > 0:
                divisions = div_val
            time_el = attr_el.find("time")
            if time_el is not None:
                bv = _parse_int_text(time_el.find("beats"))
                btv = _parse_int_text(time_el.find("beat-type"))
                if bv and btv and btv in (1, 2, 4, 8, 16, 32):
                    beats, beat_type = bv, btv
        if _parse_measure_number(m_el.get("number"), idx) == measure_number:
            orig_measure_el = m_el
            target_idx = idx
            break

    if orig_measure_el is None or target_idx is None:
        return None, f"Measure {measure_number} was not found for deterministic repair."

    rhythm = _compute_measure_rhythm_details(
        orig_measure_el,
        divisions=divisions,
        beats=beats,
        beat_type=beat_type,
    )
    if rhythm["malformed_pitches"] or rhythm["missing_duration_indices"]:
        return None, f"Measure {measure_number} has malformed pitches or missing durations — manual review required."
    if rhythm["tuplet_errors"]:
        return None, f"Measure {measure_number} has invalid tuplet metadata ({rhythm['tuplet_errors'][0]}) — manual review required."

    expected_ticks = rhythm["expected_ticks"]
    tol = rhythm["tol"]
    overflow_voices = [
        vkey
        for vkey, span in sorted(rhythm["voice_spans"].items())
        if span > expected_ticks + tol
    ]
    if not overflow_voices:
        if rhythm["max_span"] < expected_ticks - tol:
            return None, (
                f"Measure {measure_number} underflows {beats}/{beat_type} capacity; "
                "deterministic fallback will not invent missing notes or rests — manual review required."
            )
        return None, f"Measure {measure_number} does not exhibit a repairable rhythmic overflow — manual review required."

    patched_el = copy.deepcopy(orig_measure_el)
    active_div = divisions
    active_expected = expected_ticks
    active_tol = tol
    applied_summaries: list[str] = []

    for vkey in overflow_voices:
        timelines = _collect_voice_timelines(patched_el)
        voice_events = timelines["events_by_voice"].get(vkey, [])
        if not voice_events:
            continue
        old_v_span = max(ev["end"] for ev in voice_events)
        if old_v_span <= active_expected + active_tol:
            continue

        rest_summary = _try_remove_phantom_rest_in_voice(
            patched_el,
            vkey=vkey,
            voice_events=voice_events,
            backups=timelines["backups"],
            harmony_ticks=timelines["harmony_ticks"],
            old_v_span=old_v_span,
            expected_ticks=active_expected,
            tol=active_tol,
        )
        if rest_summary:
            applied_summaries.append(rest_summary)
            continue

        tup_summary, decline_reason, scale_factor = _try_normalize_triplet_in_voice(
            patched_el,
            vkey=vkey,
            voice_events=voice_events,
            backups=timelines["backups"],
            old_v_span=old_v_span,
            expected_ticks=active_expected,
            divisions=active_div,
            tol=active_tol,
        )
        if tup_summary:
            applied_summaries.append(tup_summary)
            if scale_factor > 1:
                active_div *= scale_factor
                active_expected *= float(scale_factor)
                active_tol = max(1.0, float(active_div) * 0.04)
            continue
        return None, decline_reason or (
            f"Measure {measure_number} overflow is ambiguous — manual review required."
        )

    if not applied_summaries:
        return None, f"Measure {measure_number} overflow could not be normalized deterministically — manual review required."

    patched_xml = ET.tostring(patched_el, encoding="unicode")
    ok, reasons, _ = validate_measure_patch(
        original_musicxml,
        part_id=resolved_part_id,
        measure_number=measure_number,
        proposed_measure_xml=patched_xml,
    )
    if not ok:
        return None, (
            f"Conservative fallback repair for measure {measure_number} failed validation: "
            f"{'; '.join(reasons)}"
        )

    change_summary = "; ".join(applied_summaries)[:300]
    category = structural_finding.category if structural_finding else "rhythm_overflow"
    finding = OmrFinding(
        id=f"fallback-m{measure_number}-{resolved_part_id}",
        source="deterministic_fallback",
        measure=measure_number,
        part_id=resolved_part_id,
        category=category,
        severity="high",
        description=f"Conservative deterministic rhythm repair for measure {measure_number} ({resolved_part_id}): {change_summary}.",
        confidence=None,
        status="confirmed",
        validation_notes=[
            "Generated by conservative deterministic fallback after AI Vision omitted a measure patch; independently validated."
        ],
        proposed_fix=OmrProposedFix(
            action="replace_measure",
            origin="deterministic_fallback",
            part_id=resolved_part_id,
            measure=measure_number,
            measure_xml=patched_xml,
            change_summary=change_summary,
            validated=True,
        ),
    )
    return finding, None


def _is_pair_covered(
    part_id: str | None,
    measure: int,
    covered_pairs: set[tuple[str | None, int]],
) -> bool:
    return (
        (part_id, measure) in covered_pairs
        or (None, measure) in covered_pairs
        or (part_id is None and any(m == measure for _, m in covered_pairs))
    )


def _summarize_report_counts(
    findings: list[OmrFinding],
    applied_finding_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Compute separated counts for visual findings, structural rhythm findings, proposals, and unresolved bars."""
    applied_set = set(applied_finding_ids or [])
    active = [f for f in findings if f.id not in applied_set]

    visual_finding_count = sum(1 for f in active if f.source == "ai_vision")
    structural_rhythm_findings = [
        f
        for f in active
        if f.source == "structural" and f.category in _STRUCTURAL_RHYTHM_CATEGORIES
    ]
    confirmed_fixes = [
        f
        for f in active
        if f.status == "confirmed" and f.proposed_fix is not None and f.proposed_fix.validated
    ]
    gemini_proposal_count = sum(
        1
        for f in confirmed_fixes
        if f.source == "ai_vision" and f.proposed_fix is not None and f.proposed_fix.origin != "deterministic_fallback"
    )
    fallback_proposal_count = sum(
        1
        for f in confirmed_fixes
        if f.source == "deterministic_fallback"
        or (f.proposed_fix is not None and f.proposed_fix.origin == "deterministic_fallback")
    )
    covered_pairs = {
        (f.part_id, f.measure)
        for f in confirmed_fixes
        if f.proposed_fix is not None and f.proposed_fix.action == "replace_measure"
    }

    unresolved_set: set[int] = set()
    for f in active:
        if f.measure <= 0:
            continue
        if f.status in ("manual_review", "uncertain") or (
            f.proposed_fix is not None and f.proposed_fix.validated is False
        ):
            if not _is_pair_covered(f.part_id, f.measure, covered_pairs):
                unresolved_set.add(f.measure)
    for sf in structural_rhythm_findings:
        if sf.measure > 0 and not _is_pair_covered(sf.part_id, sf.measure, covered_pairs):
            unresolved_set.add(sf.measure)

    return {
        "visual_finding_count": visual_finding_count,
        "structural_rhythm_finding_count": len(structural_rhythm_findings),
        "gemini_proposal_count": gemini_proposal_count,
        "fallback_proposal_count": fallback_proposal_count,
        "confirmed_patch_count": len(confirmed_fixes),
        "unresolved_measures": sorted(unresolved_set),
    }


def _reconcile_structural_rhythm_repairs(
    original_musicxml: str | None,
    structural_findings: list[OmrFinding],
    ai_findings: list[OmrFinding],
) -> tuple[list[OmrFinding], list[OmrFinding]]:
    """Reconcile mandatory deterministic rhythm findings with Gemini patches and conservative fallback."""
    confirmed_measure_pairs = {
        (f.proposed_fix.part_id or f.part_id, f.measure)
        for f in ai_findings
        if f.status == "confirmed"
        and f.proposed_fix is not None
        and f.proposed_fix.validated
        and f.proposed_fix.action == "replace_measure"
    }
    uncertain_ai_by_pair: dict[tuple[str | None, int], OmrFinding] = {
        (f.part_id, f.measure): f
        for f in ai_findings
        if f.status in ("uncertain", "manual_review")
    }

    updated_structural: list[OmrFinding] = []
    fallback_findings: list[OmrFinding] = []
    seen_fallback_keys: set[tuple[str | None, int]] = set()

    for sf in structural_findings:
        if sf.category not in _STRUCTURAL_RHYTHM_CATEGORIES:
            updated_structural.append(sf)
            continue

        if _is_pair_covered(sf.part_id, sf.measure, confirmed_measure_pairs):
            updated_structural.append(sf)
            continue

        uncertain_ai = (
            uncertain_ai_by_pair.get((sf.part_id, sf.measure))
            or uncertain_ai_by_pair.get((None, sf.measure))
        )
        if uncertain_ai is not None and uncertain_ai.status == "uncertain":
            updated_structural.append(
                sf.model_copy(
                    update={
                        "status": "manual_review",
                        "validation_notes": list(
                            dict.fromkeys(
                                [
                                    *sf.validation_notes,
                                    "AI Vision marked this flagged measure visually uncertain; manual review required.",
                                ]
                            )
                        ),
                    }
                )
            )
            continue

        fb_finding: OmrFinding | None = None
        decline_reason: str | None = None
        if original_musicxml and (sf.part_id, sf.measure) not in seen_fallback_keys:
            fb_finding, decline_reason = _auto_normalize_overflow_measure(
                original_musicxml,
                part_id=sf.part_id,
                measure_number=sf.measure,
                structural_finding=sf,
            )

        if fb_finding is not None:
            seen_fallback_keys.add((sf.part_id, sf.measure))
            fallback_findings.append(fb_finding)
            updated_structural.append(sf)
        else:
            reason_msg = (
                decline_reason
                or "Neither AI Vision nor conservative deterministic fallback produced a validated measure repair."
            )
            updated_structural.append(
                sf.model_copy(
                    update={
                        "status": "manual_review",
                        "validation_notes": list(
                            dict.fromkeys(
                                [
                                    *sf.validation_notes,
                                    "Gemini Vision omitted a validated patch; conservative fallback did not alter this measure.",
                                    reason_msg,
                                ]
                            )
                        ),
                    }
                )
            )

    return updated_structural, fallback_findings


def recalculate_omr_report_after_fixes(
    *,
    previous_report: OmrVerificationReport,
    updated_musicxml: str,
    applied_ids: list[str],
    source_available: bool,
    source_message: str | None,
    can_revert: bool,
) -> OmrVerificationReport:
    """Re-run structural validation and recalculate OMR Match after applying validated fixes."""
    new_structural = evaluate_omr_structure(
        updated_musicxml,
        source_available=source_available,
        source_message=source_message,
        can_revert=can_revert,
        applied_finding_ids=applied_ids,
    )
    if not previous_report.ai_verified or previous_report.ai_confidence is None:
        return new_structural

    applied_set = set(applied_ids)
    prev_struct_by_key = {
        (f.part_id, f.measure, f.category): f
        for f in previous_report.findings
        if f.source == "structural"
    }
    remaining_struct_keys = {
        (f.part_id, f.measure)
        for f in new_structural.findings
        if f.category in _STRUCTURAL_RHYTHM_CATEGORIES
    }
    reconciled_struct: list[OmrFinding] = []
    for sf in new_structural.findings:
        prev_sf = prev_struct_by_key.get((sf.part_id, sf.measure, sf.category))
        if prev_sf is not None and prev_sf.status == "manual_review":
            reconciled_struct.append(
                sf.model_copy(
                    update={
                        "status": "manual_review",
                        "validation_notes": list(prev_sf.validation_notes),
                    }
                )
            )
        else:
            reconciled_struct.append(sf)

    remaining_proposals = [
        f
        for f in previous_report.findings
        if f.id not in applied_set
        and (
            f.source == "ai_vision"
            or (
                f.source == "deterministic_fallback"
                and (
                    (f.part_id, f.measure) in remaining_struct_keys
                    or any(m == f.measure for _, m in remaining_struct_keys)
                )
            )
        )
    ]

    ai_conf = float(previous_report.ai_confidence)
    combined_raw = 0.40 * new_structural.structural_score + 0.60 * ai_conf
    high_count = sum(
        1
        for f in (*reconciled_struct, *remaining_proposals)
        if f.severity == "high"
    )
    med_count = sum(
        1
        for f in (*reconciled_struct, *remaining_proposals)
        if f.severity == "medium"
    )
    discrepancy_penalty = min(22.0, high_count * 4.0 + med_count * 1.5)
    final_match = max(0, min(100, int(round(combined_raw - discrepancy_penalty))))

    all_findings = [*reconciled_struct, *remaining_proposals]
    counts = _summarize_report_counts(all_findings, applied_ids)
    has_rhythm_issues = counts["structural_rhythm_finding_count"] > 0
    if has_rhythm_issues:
        final_match = min(92, final_match)

    all_flagged = sorted({*new_structural.flagged_measures, *(f.measure for f in remaining_proposals if f.measure > 0)})

    return OmrVerificationReport(
        omr_match_score=final_match,
        score_status="needs_review" if has_rhythm_issues else "verified",
        structural_score=new_structural.structural_score,
        rhythm_validity_score=new_structural.rhythm_validity_score,
        structural_consistency_score=new_structural.structural_consistency_score,
        ai_verified=True,
        ai_confidence=ai_conf,
        source_available=source_available,
        source_message=source_message,
        total_measures=new_structural.total_measures,
        valid_rhythm_measures=new_structural.valid_rhythm_measures,
        flagged_measures=all_flagged,
        findings=all_findings,
        visual_finding_count=counts["visual_finding_count"],
        structural_rhythm_finding_count=counts["structural_rhythm_finding_count"],
        gemini_proposal_count=counts["gemini_proposal_count"],
        fallback_proposal_count=counts["fallback_proposal_count"],
        confirmed_patch_count=counts["confirmed_patch_count"],
        unresolved_measures=counts["unresolved_measures"],
        content_hash=new_structural.content_hash,
        verified_at=previous_report.verified_at,
        model_used=previous_report.model_used,
        ai_error=None,
        applied_finding_ids=list(applied_ids),
        can_revert=can_revert,
    )


def _parse_gemini_findings(
    raw_findings: Any,
    *,
    default_page: int,
    default_measure: int,
    default_conf: float,
    valid_pages: set[int] | None = None,
    original_musicxml: str | None = None,
) -> list[OmrFinding]:
    if not isinstance(raw_findings, list):
        return []
    parsed_findings: list[OmrFinding] = []
    for item in raw_findings[:80]:
        if not isinstance(item, dict):
            continue
        raw_fix = item.get("proposed_fix")
        validated_fix: OmrProposedFix | None = None
        if isinstance(raw_fix, dict):
            try:
                validated_fix = OmrProposedFix.model_validate(raw_fix)
            except ValidationError:
                validated_fix = None
        try:
            page_num = default_page
            raw_page = item.get("page")
            if isinstance(raw_page, int) and (valid_pages is None or raw_page in valid_pages):
                page_num = raw_page
            f_conf = item.get("confidence")
            eff_conf = (
                max(0.0, min(100.0, float(f_conf)))
                if isinstance(f_conf, (int, float))
                else default_conf
            )
            is_uncertain = bool(item.get("uncertain")) or eff_conf < 70.0
            finding_status: Literal["confirmed", "uncertain", "manual_review"] = (
                "uncertain" if is_uncertain else "confirmed"
            )
            validation_notes: list[str] = []

            if is_uncertain and validated_fix is not None:
                validated_fix = None
                validation_notes.append(
                    "Visual interpretation is uncertain; auto-apply disabled for manual review."
                )

            if validated_fix is not None and validated_fix.action == "replace_measure":
                if not validated_fix.measure_xml:
                    finding_status = "manual_review"
                    validation_notes.append("Measure repair proposal did not include <measure> XML.")
                    validated_fix = None
                elif original_musicxml:
                    ok, reasons, _ = validate_measure_patch(
                        original_musicxml,
                        part_id=validated_fix.part_id or item.get("part_id"),
                        measure_number=validated_fix.measure,
                        proposed_measure_xml=validated_fix.measure_xml,
                    )
                    if not ok:
                        finding_status = "manual_review"
                        validation_notes.extend(reasons)
                        validated_fix = None
                    else:
                        validated_fix = validated_fix.model_copy(update={"validated": True})

            finding = OmrFinding(
                id=f"ai-p{page_num}-{uuid.uuid4().hex[:8]}",
                source="ai_vision",
                page=page_num,
                measure=max(0, int(item.get("measure", default_measure))),
                part_id=str(item["part_id"]) if item.get("part_id") is not None else None,
                staff=int(item["staff"]) if item.get("staff") is not None else None,
                voice=str(item["voice"]) if item.get("voice") is not None else None,
                category=str(item.get("category") or "other")[:40],
                severity=(
                    str(item.get("severity"))
                    if item.get("severity") in ("high", "medium", "low")
                    else "medium"
                ),
                description=str(item.get("description") or "").strip()[:400],
                confidence=eff_conf,
                status=finding_status,
                validation_notes=validation_notes,
                proposed_fix=validated_fix,
            )
            if finding.description:
                parsed_findings.append(finding)
        except Exception:
            continue
    return parsed_findings


def _format_mandatory_rhythm_instructions(
    mandatory_rhythm_measures: list[int] | None,
    flagged_context: str,
) -> str:
    """Build explicit measure-repair and mandatory structural-rhythm instructions for Gemini."""
    if not flagged_context and not mandatory_rhythm_measures:
        return ""

    mandatory_line = ""
    if mandatory_rhythm_measures:
        m_list = ", ".join(str(m) for m in sorted(set(mandatory_rhythm_measures)))
        mandatory_line = (
            f"\nMANDATORY STRUCTURAL RHYTHM REPAIR CANDIDATES (measures: {m_list}):\n"
            'Every measure listed above has a confirmed deterministic [rhythm_overflow] or [rhythm_underflow] error. '
            'You MUST include an individual entry in "findings" for EACH of those measures — do NOT omit any of them and '
            'do NOT return "findings": [] even if the page image looks visually clean.\n'
            'For each mandatory measure, either return a valid "replace_measure" patch repairing the rhythm error, '
            'or explicitly set "uncertain": true, "proposed_fix": null with a concise reason why it cannot be safely determined.\n'
        )

    return (
        "\nFlagged Measures Requiring Rhythm / Tuplet / Harmony / Lyric Repair (active context below):\n"
        f"{flagged_context}\n"
        f"{mandatory_line}"
        "REPAIR REQUIREMENTS FOR EVERY FLAGGED MEASURE:\n"
        "- Inspect notes, rests, durations, and independent <voice> assignments (<backup>/<forward>).\n"
        "- Inspect tuplets including <time-modification> (<actual-notes>/<normal-notes>) and <notations><tuplet type='start|stop'/>.\n"
        "- Inspect ties (<tie>/<tied>), beams, dotted note values, pickups, simultaneous voices, overlapping rhythmic events, "
        "<harmony> chord symbols, <lyric> syllable alignment (single|begin|middle|end), adjacent measures, and the original sheet image.\n"
        "- Derive expected measure duration STRICTLY from the active <time> signature, <divisions>, pickup status, and measure structure; "
        "NEVER assume 4/4 or 4 quarter beats.\n"
        '- Return action="replace_measure" with complete valid <measure number="...">...</measure> MusicXML preserving original musical content '
        'wherever possible. If unclear or ambiguous, set "uncertain": true and "proposed_fix": null.\n'
    )


def _build_page_verification_prompt(
    *,
    page_num: int,
    total_pages: int,
    m_start: int,
    m_end: int,
    measure_summary: str,
    flagged_context: str = "",
    mandatory_rhythm_measures: list[int] | None = None,
) -> str:
    flagged_section = _format_mandatory_rhythm_instructions(mandatory_rhythm_measures, flagged_context)
    return (
        "You are an Optical Music Recognition (OMR) proofreader verifying extracted MusicXML "
        f"against original sheet music page {page_num} of {total_pages} "
        f"(extracted measures {m_start}-{m_end}).\n"
        "Inspect visible discrepancies between the sheet image and extracted MusicXML summary "
        "(missed/wrong accidentals, wrong pitches, missed ties/slurs, tuplets, rhythm durations, "
        "chords, fingerings 1-5, lyrics, pedal markings) AND generate complete <measure> repair patches for "
        "every mandatory flagged structural rhythm measure listed below.\n"
        "CRITICAL RULES:\n"
        "1. Do NOT invent notes or markings when the image is unclear or ambiguous.\n"
        "2. Return strict JSON: "
        '{"page_confidence": <0-100 number>, "findings": [{'
        '"measure": <int>, "part_id": <str|null>, "staff": <int|null>, "voice": <str|null>, '
        '"category": "accidental|pitch|duration|rhythm_overflow|rhythm_underflow|tie_slur|tuplet|chord|lyric|fingering|pedal|rest|other", '
        '"severity": "high|medium|low", "uncertain": <bool>, "description": <concise str>, '
        '"confidence": <0-100 number>, '
        '"proposed_fix": <null or {"action":"set_accidental|set_pitch|add_tie|add_fingering|add_pedal|replace_measure",'
        '"part_id":<str|null>,"measure":<int>,"staff":<int|null>,"voice":<str|null>,'
        '"note_index":<0-based #idx from summary>,"step":"C"|"D"|...,"alter":<-2..2>,'
        '"octave":<0..9>,"fingering":"1".."5","pedal_type":"start"|"stop",'
        '"change_summary":<concise repair summary|null>,"measure_xml":"<measure ...>...</measure>"|null}>}]}.\n'
        f"Extracted MusicXML summary for Page {page_num}:\n{measure_summary}"
        f"{flagged_section}"
    )


class _GeminiDiscoveryError(ValueError):
    """Raised when Gemini ListModels discovery fails or returns invalid data."""


@dataclass
class _GeminiSessionState:
    """Tracks active model and non-recursive ListModels discovery state for a run."""

    active_model: str
    discovery_attempted: bool = False
    discovered_models: list[str] = field(default_factory=list)
    exhausted_models: set[str] = field(default_factory=set)
    models_without_thinking: set[str] = field(default_factory=set)


@dataclass
class _GeminiRetryPolicy:
    """Configurable, test-injectable retry, jitter, thinking-config, and fallback policy."""

    thinking_level: str = DEFAULT_GEMINI_THINKING_LEVEL
    thinking_budget: int = DEFAULT_GEMINI_25_THINKING_BUDGET
    max_retries: int = 2
    backoff_seconds: tuple[float, ...] = DEFAULT_GEMINI_RETRY_BACKOFF_SECONDS
    max_wait_seconds: float = 15.0
    jitter_max_seconds: float = 0.5
    max_fallback_models: int = MAX_FALLBACK_CANDIDATE_MODELS
    sleep_fn: Callable[[float], None] = time.sleep
    jitter_fn: Callable[[float, float], float] = random.uniform


@dataclass
class _GeminiAttemptResult:
    """Structured outcome of executing one model across its bounded retry budget."""

    ok: bool
    model: str
    category: Literal["success", "transient", "not_found", "bad_request", "permanent"]
    status_code: int | None
    attempts: int
    url: str
    message: str
    payload: dict[str, Any] | None = None
    resp: Any = None
    is_timeout: bool = False


def _parse_gemini_version(model_name: str) -> tuple[int, ...]:
    """Extract numeric Gemini version tuple (e.g. 'gemini-3.8-flash' -> (3, 8))."""
    match = re.search(r"gemini-(\d+(?:\.\d+)*)", (model_name or "").lower())
    if not match:
        return ()
    return tuple(int(part) for part in match.group(1).split("."))


def _is_gemini_3_or_newer(model_name: str) -> bool:
    """Return True for Gemini 3.x+ models requiring thinkingConfig instead of legacy controls."""
    ver = _parse_gemini_version(model_name)
    return bool(ver and ver[0] >= 3)


def _is_gemini_25_thinking_model(model_name: str) -> bool:
    """Return True for compatible gemini-2.5-* models supporting thinkingBudget."""
    ver = _parse_gemini_version(model_name)
    if len(ver) < 2 or ver[:2] != (2, 5):
        return False
    low = (model_name or "").lower()
    non_thinking_tokens = ("tts", "image", "live", "embedding", "aqa", "imagen", "veo")
    return not any(tok in low for tok in non_thinking_tokens)


def normalize_gemini_thinking_level(level: str | None) -> str:
    """Normalize Gemini 3 thinkingLevel to LOW, MEDIUM, or HIGH (rejecting MINIMAL)."""
    cleaned = str(level or "").strip().upper()
    if cleaned in SUPPORTED_GEMINI_3_THINKING_LEVELS:
        return cleaned
    return DEFAULT_GEMINI_THINKING_LEVEL


def build_gemini_generation_config(
    model: str,
    *,
    thinking_level: str | None = None,
    thinking_budget: int | None = None,
    include_thinking: bool = True,
) -> dict[str, Any]:
    """Build generationConfig tailored to Gemini 3.x+, compatible Gemini 2.5-*, and older models."""
    clean_model = _normalize_gemini_model_name(model)
    if _is_gemini_3_or_newer(clean_model):
        cfg: dict[str, Any] = {"responseMimeType": "application/json"}
        if include_thinking:
            cfg["thinkingConfig"] = {
                "thinkingLevel": normalize_gemini_thinking_level(thinking_level),
            }
        return cfg

    if _is_gemini_25_thinking_model(clean_model):
        cfg = {
            "temperature": 0.1,
            "responseMimeType": "application/json",
        }
        if include_thinking:
            budget = int(thinking_budget if thinking_budget is not None else DEFAULT_GEMINI_25_THINKING_BUDGET)
            cfg["thinkingConfig"] = {"thinkingBudget": max(0, budget)}
        return cfg

    return {
        "temperature": 0.1,
        "responseMimeType": "application/json",
    }


def _build_gemini_request_body(
    *,
    model: str,
    contents: list[dict[str, Any]],
    thinking_level: str | None,
    thinking_budget: int | None = None,
    include_thinking: bool = True,
) -> dict[str, Any]:
    """Assemble request payload preserving original contents while adapting generationConfig."""
    return {
        "contents": contents,
        "generationConfig": build_gemini_generation_config(
            model,
            thinking_level=thinking_level,
            thinking_budget=thinking_budget,
            include_thinking=include_thinking,
        ),
    }


def _is_thinking_config_rejected_error(message: str) -> bool:
    """Detect HTTP 400 error messages explicitly rejecting thinkingConfig/Budget/Level fields."""
    low = (message or "").lower()
    return any(
        tok in low
        for tok in (
            "thinkingconfig",
            "thinking_config",
            "thinkingbudget",
            "thinking_budget",
            "thinkinglevel",
            "thinking_level",
            "thinking is not supported",
            "thinking mode is not supported",
        )
    )


def _parse_retry_after_seconds(resp: Any) -> float | None:
    """Parse HTTP Retry-After header (numeric seconds or HTTP-date) into non-negative seconds."""
    headers = getattr(resp, "headers", None)
    if not headers:
        return None
    raw_val: Any = None
    if hasattr(headers, "get"):
        raw_val = headers.get("Retry-After")
        if raw_val is None:
            raw_val = headers.get("retry-after")
    if raw_val is None and isinstance(headers, dict):
        for k, v in headers.items():
            if str(k).lower() == "retry-after":
                raw_val = v
                break
    if raw_val is None:
        return None
    txt = str(raw_val).strip()
    if not txt:
        return None
    try:
        secs = float(txt)
        if math.isfinite(secs):
            return max(0.0, secs)
    except ValueError:
        pass
    try:
        dt = parsedate_to_datetime(txt)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        delta = (dt - datetime.now(UTC)).total_seconds()
        return max(0.0, delta)
    except Exception:
        return None


def _compute_retry_wait_seconds(retry_index: int, resp: Any, policy: _GeminiRetryPolicy) -> float:
    """Compute bounded wait seconds honoring Retry-After when valid, else exponential backoff + jitter."""
    max_wait = max(0.0, float(policy.max_wait_seconds))
    retry_after = _parse_retry_after_seconds(resp)
    if retry_after is not None:
        return min(max_wait, max(0.0, retry_after))

    if 0 <= retry_index < len(policy.backoff_seconds):
        base = float(policy.backoff_seconds[retry_index])
    else:
        base = 1.5 * (2.33 ** max(0, retry_index))
    raw_jitter = max(0.0, float(policy.jitter_fn(0.0, max(0.0, float(policy.jitter_max_seconds)))))
    return min(max_wait, max(0.0, base + raw_jitter))


def _is_project_wide_quota_error(resp: Any, message: str) -> bool:
    """Detect project-wide/general 429 rate-limit errors so we avoid aggressively cycling models."""
    low = (message or "").lower()
    if any(tok in low for tok in ("per-model", "per model", "model-specific", "this model is overloaded")):
        return False
    json_fn = getattr(resp, "json", None)
    if callable(json_fn):
        try:
            parsed = json_fn()
            if isinstance(parsed, dict):
                err = parsed.get("error")
                if isinstance(err, dict):
                    status_val = str(err.get("status") or "").strip().upper()
                    if status_val == "RESOURCE_EXHAUSTED":
                        return True
        except Exception:
            pass
    # By default, treat HTTP 429 as account/project rate-limit or quota exhaustion unless marked per-model.
    return True


def _is_image_capable_metadata(entry: dict[str, Any]) -> bool:
    """Reject models whose metadata explicitly declares input modalities without image support."""
    for key in ("supportedInputModalities", "inputModalities"):
        raw_mods = entry.get(key)
        if isinstance(raw_mods, list) and raw_mods:
            normalized_mods = {str(m).strip().upper() for m in raw_mods if m}
            return "IMAGE" in normalized_mods or "MODALITY_IMAGE" in normalized_mods
    return True


def _select_discovered_gemini_models(
    raw_models: list[Any],
    *,
    excluded_models: set[str],
    require_direct_pdf: bool = False,
) -> list[str]:
    """Filter and rank ListModels entries: primary Flash -> compatible Flash -> compatible Pro."""
    eligible: list[str] = []
    seen: set[str] = set()
    unsupported_tokens = ("embedding", "aqa", "imagen", "veo", "tts")

    for entry in raw_models:
        if not isinstance(entry, dict):
            continue
        clean_name = _strip_gemini_model_name(str(entry.get("name") or ""))
        if not clean_name or clean_name in seen or clean_name in excluded_models:
            continue
        low = clean_name.lower()
        if not low.startswith("gemini-"):
            continue
        if any(tok in low for tok in unsupported_tokens):
            continue
        methods = entry.get("supportedGenerationMethods")
        if not isinstance(methods, list) or "generateContent" not in methods:
            continue
        if not _is_image_capable_metadata(entry):
            continue
        if require_direct_pdf and not _model_supports_direct_pdf(clean_name):
            continue
        seen.add(clean_name)
        eligible.append(clean_name)

    def _sort_key(name: str) -> tuple[Any, ...]:
        low = name.lower()
        # Priority: 0 = gemini-3.8-flash, 1 = compatible Flash, 2 = compatible Pro, 3 = other Gemini
        if low == DEFAULT_GEMINI_VISION_MODEL:
            tier = 0
        elif "flash" in low:
            tier = 1
        elif "pro" in low:
            tier = 2
        else:
            tier = 3

        version = _parse_gemini_version(low)
        desc_version = tuple(-v for v in (version + (0, 0, 0))[:4])
        stability_penalty = (
            1 if "lite" in low else 0,
            1 if any(tag in low for tag in ("preview", "exp", "experimental")) else 0,
        )
        preferred_tiebreak = (
            GEMINI_VISION_PREFERRED_MODELS.index(name)
            if name in GEMINI_VISION_PREFERRED_MODELS
            else len(GEMINI_VISION_PREFERRED_MODELS)
        )
        return (tier, desc_version, stability_penalty, preferred_tiebreak, name)

    eligible.sort(key=_sort_key)
    return eligible


def _discover_gemini_models(
    client: Any,
    *,
    api_key: str,
    excluded_models: set[str],
    require_direct_pdf: bool = False,
) -> list[str]:
    """Call Google ListModels endpoint and return prioritized generateContent Gemini candidates."""
    get_fn = getattr(client, "get", None)
    if not callable(get_fn):
        raise _GeminiDiscoveryError("HTTP client does not support GET for ListModels discovery.")

    clean_key = (api_key or "").strip()
    collected: list[Any] = []
    seen_tokens: set[str] = set()
    page_token: str | None = None

    for _ in range(MAX_LIST_MODELS_PAGES):
        url = (
            f"{GEMINI_LIST_MODELS_URL}?{urlencode({'pageToken': page_token})}"
            if page_token
            else GEMINI_LIST_MODELS_URL
        )
        try:
            resp = get_fn(url, headers={"x-goog-api-key": clean_key})
        except (httpx.TimeoutException, httpx.HTTPError) as exc:
            raise _GeminiDiscoveryError(
                f"ListModels request failed: {_sanitize_ai_error_text(str(exc), clean_key)}"
            ) from exc

        if resp.status_code in (400, 404):
            msg = _log_gemini_http_diagnostic(
                operation="ListModels",
                model="<list>",
                status_code=resp.status_code,
                url=url,
                resp=resp,
                api_key=clean_key,
            )
            raise _GeminiDiscoveryError(f"ListModels returned HTTP {resp.status_code}: {msg}")
        if resp.status_code >= 400:
            msg = _extract_google_error_message(resp, clean_key)
            raise _GeminiDiscoveryError(f"ListModels returned HTTP {resp.status_code}: {msg}")

        try:
            payload = resp.json()
        except Exception as exc:
            raise _GeminiDiscoveryError("ListModels returned malformed JSON.") from exc

        if not isinstance(payload, dict):
            raise _GeminiDiscoveryError("ListModels returned invalid response structure.")
        models_page = payload.get("models")
        if not isinstance(models_page, list):
            raise _GeminiDiscoveryError("ListModels response did not include a valid 'models' list.")

        collected.extend(models_page)
        raw_next = payload.get("nextPageToken")
        next_token = str(raw_next).strip() if raw_next else ""
        if not next_token or next_token in seen_tokens:
            break
        seen_tokens.add(next_token)
        page_token = next_token

    return _select_discovered_gemini_models(
        collected,
        excluded_models=excluded_models,
        require_direct_pdf=require_direct_pdf,
    )


def _execute_model_with_retries(
    client: Any,
    *,
    model: str,
    contents: list[dict[str, Any]],
    headers: dict[str, str],
    api_key: str,
    policy: _GeminiRetryPolicy,
    session_state: _GeminiSessionState,
) -> _GeminiAttemptResult:
    """Execute generateContent on one model with bounded retries for timeouts and transient HTTP codes."""
    clean_model = _normalize_gemini_model_name(model)
    max_attempts = 1 + max(0, int(policy.max_retries))
    url = build_gemini_url(clean_model)
    include_thinking = clean_model not in session_state.models_without_thinking
    retried_without_thinking = False

    last_status: int | None = 500
    last_msg = "<empty response body>"
    last_resp: Any = None
    last_was_timeout = False
    attempts_used = 0

    for attempt_idx in range(max_attempts):
        attempts_used = attempt_idx + 1
        body = _build_gemini_request_body(
            model=clean_model,
            contents=contents,
            thinking_level=policy.thinking_level,
            thinking_budget=policy.thinking_budget,
            include_thinking=include_thinking,
        )
        try:
            resp = client.post(url, headers=headers, json=body)
        except httpx.TimeoutException as exc:
            last_was_timeout = True
            last_status = None
            last_resp = None
            sanitized_exc = _sanitize_ai_error_text(str(exc) or exc.__class__.__name__, api_key)
            last_msg = f"{exc.__class__.__name__}: {sanitized_exc}"
            logger.warning(
                "Gemini generateContent timeout (%s): model=%s attempt=%d/%d path=%s message=%s",
                exc.__class__.__name__,
                clean_model,
                attempts_used,
                max_attempts,
                _sanitized_url_path(url),
                sanitized_exc,
            )
            if attempts_used < max_attempts:
                wait_sec = _compute_retry_wait_seconds(attempt_idx, None, policy)
                if wait_sec > 0:
                    policy.sleep_fn(wait_sec)
                continue
            return _GeminiAttemptResult(
                ok=False,
                model=clean_model,
                category="transient",
                status_code=None,
                attempts=attempts_used,
                url=url,
                message=last_msg,
                resp=None,
                is_timeout=True,
            )

        last_was_timeout = False
        last_resp = resp
        last_status = int(getattr(resp, "status_code", 500))

        if 200 <= last_status < 300:
            parsed = _extract_gemini_json_payload(resp.json())
            return _GeminiAttemptResult(
                ok=True,
                model=clean_model,
                category="success",
                status_code=last_status,
                attempts=attempts_used,
                url=url,
                message="",
                payload=parsed,
                resp=resp,
            )

        if last_status == 404:
            msg = _log_gemini_http_diagnostic(
                operation="generateContent",
                model=clean_model,
                status_code=404,
                url=url,
                resp=resp,
                api_key=api_key,
            )
            return _GeminiAttemptResult(
                ok=False,
                model=clean_model,
                category="not_found",
                status_code=404,
                attempts=attempts_used,
                url=url,
                message=msg,
                resp=resp,
            )

        if last_status == 400:
            msg = _log_gemini_http_diagnostic(
                operation="generateContent",
                model=clean_model,
                status_code=400,
                url=url,
                resp=resp,
                api_key=api_key,
            )
            if (
                include_thinking
                and "thinkingConfig" in body.get("generationConfig", {})
                and _is_thinking_config_rejected_error(msg)
                and not retried_without_thinking
            ):
                logger.warning(
                    "Gemini model '%s' rejected thinkingConfig (HTTP 400); retrying once without thinkingConfig.",
                    clean_model,
                )
                session_state.models_without_thinking.add(clean_model)
                include_thinking = False
                retried_without_thinking = True
                retry_resp = client.post(
                    url,
                    headers=headers,
                    json=_build_gemini_request_body(
                        model=clean_model,
                        contents=contents,
                        thinking_level=policy.thinking_level,
                        thinking_budget=policy.thinking_budget,
                        include_thinking=False,
                    ),
                )
                retry_status = int(getattr(retry_resp, "status_code", 400))
                attempts_used += 1
                if 200 <= retry_status < 300:
                    parsed = _extract_gemini_json_payload(retry_resp.json())
                    return _GeminiAttemptResult(
                        ok=True,
                        model=clean_model,
                        category="success",
                        status_code=retry_status,
                        attempts=attempts_used,
                        url=url,
                        message="",
                        payload=parsed,
                        resp=retry_resp,
                    )
                if retry_status == 400:
                    msg = _log_gemini_http_diagnostic(
                        operation="generateContent",
                        model=clean_model,
                        status_code=400,
                        url=url,
                        resp=retry_resp,
                        api_key=api_key,
                    )
                else:
                    msg = _extract_google_error_message(retry_resp, api_key)
                return _GeminiAttemptResult(
                    ok=False,
                    model=clean_model,
                    category="bad_request" if retry_status == 400 else "permanent",
                    status_code=retry_status,
                    attempts=attempts_used,
                    url=url,
                    message=msg,
                    resp=retry_resp,
                )
            return _GeminiAttemptResult(
                ok=False,
                model=clean_model,
                category="bad_request",
                status_code=400,
                attempts=attempts_used,
                url=url,
                message=msg,
                resp=resp,
            )

        last_msg = _extract_google_error_message(resp, api_key)
        if last_status in TRANSIENT_GEMINI_STATUS_CODES:
            logger.warning(
                "Gemini generateContent transient HTTP %d: model=%s attempt=%d/%d path=%s message=%s",
                last_status,
                clean_model,
                attempts_used,
                max_attempts,
                _sanitized_url_path(url),
                last_msg,
            )
            if attempts_used < max_attempts:
                wait_sec = _compute_retry_wait_seconds(attempt_idx, resp, policy)
                if wait_sec > 0:
                    policy.sleep_fn(wait_sec)
                continue
            return _GeminiAttemptResult(
                ok=False,
                model=clean_model,
                category="transient",
                status_code=last_status,
                attempts=attempts_used,
                url=url,
                message=last_msg,
                resp=resp,
            )

        logger.warning(
            "Gemini generateContent permanent HTTP %d: model=%s attempt=%d path=%s message=%s",
            last_status,
            clean_model,
            attempts_used,
            _sanitized_url_path(url),
            last_msg,
        )
        return _GeminiAttemptResult(
            ok=False,
            model=clean_model,
            category="permanent",
            status_code=last_status,
            attempts=attempts_used,
            url=url,
            message=last_msg,
            resp=resp,
        )

    return _GeminiAttemptResult(
        ok=False,
        model=clean_model,
        category="transient",
        status_code=last_status,
        attempts=attempts_used or max_attempts,
        url=url,
        message=last_msg,
        resp=last_resp,
        is_timeout=last_was_timeout,
    )


def _format_attempt_failure_summary(res: _GeminiAttemptResult) -> str:
    """Format concise per-attempt failure clause for primary/fallback error messages."""
    if res.is_timeout or res.status_code is None:
        return f"timed out after {res.attempts} attempt(s)"
    return f"returned HTTP {res.status_code} after {res.attempts} attempt(s)"


def _post_gemini_multimodal(
    client: Any,
    *,
    session_state: _GeminiSessionState,
    api_key: str,
    prompt_text: str,
    mime_type: str,
    payload_bytes: bytes,
    encoded_payload: str | None = None,
    retry_policy: _GeminiRetryPolicy | None = None,
) -> tuple[dict[str, Any], str]:
    """Post Vision request with Gemini thinking config, timeout/transient retries, and ListModels fallback."""
    policy = retry_policy or _GeminiRetryPolicy()
    clean_api_key = (api_key or "").strip()
    primary_model = _normalize_gemini_model_name(session_state.active_model)
    encoded = encoded_payload if encoded_payload is not None else base64.b64encode(payload_bytes).decode("ascii")
    contents: list[dict[str, Any]] = [
        {
            "role": "user",
            "parts": [
                {"text": prompt_text},
                {"inlineData": {"mimeType": mime_type, "data": encoded}},
            ],
        }
    ]
    headers = {"x-goog-api-key": clean_api_key, "Content-Type": "application/json"}

    primary_res = _execute_model_with_retries(
        client,
        model=primary_model,
        contents=contents,
        headers=headers,
        api_key=clean_api_key,
        policy=policy,
        session_state=session_state,
    )
    if primary_res.ok and primary_res.payload is not None:
        return primary_res.payload, primary_model

    primary_path = _sanitized_url_path(primary_res.url)
    primary_summary = _format_attempt_failure_summary(primary_res)

    # Permanent client/auth/invalid-request errors must NOT trigger fallback or discovery
    if primary_res.category == "bad_request":
        raise ValueError(
            f"Vision request was rejected for Gemini model '{primary_model}' "
            f"(HTTP 400 after {primary_res.attempts} attempt(s), path={primary_path}, "
            f"fallback=not attempted): {primary_res.message}"
        )
    if primary_res.category == "permanent":
        raise ValueError(
            f"Gemini API HTTP {primary_res.status_code} for {primary_model} after {primary_res.attempts} attempt(s) "
            f"(path={primary_path}, fallback=not attempted): {primary_res.message}"
        )
    if (
        primary_res.category == "transient"
        and primary_res.status_code == 429
        and _is_project_wide_quota_error(primary_res.resp, primary_res.message)
    ):
        raise ValueError(
            f"Gemini rate limit exceeded (429): {primary_model} returned HTTP 429 after "
            f"{primary_res.attempts} attempt(s) (path={primary_path}, fallback=not attempted): "
            f"{primary_res.message}"
        )

    session_state.exhausted_models.add(primary_model)
    tried_models: set[str] = set(session_state.exhausted_models) | {primary_model}

    # Resolve fallback candidates via ListModels (at most once per verification run)
    if not session_state.discovery_attempted:
        session_state.discovery_attempted = True
        try:
            session_state.discovered_models = _discover_gemini_models(
                client,
                api_key=clean_api_key,
                excluded_models=tried_models,
                require_direct_pdf=(mime_type == "application/pdf"),
            )
        except _GeminiDiscoveryError as exc:
            raise ValueError(
                f"Gemini Vision unavailable: {primary_model} {primary_summary} "
                f"(path={primary_path}, detail={primary_res.message}); "
                f"model discovery request failed: {exc}"
            ) from exc

    candidates = [m for m in session_state.discovered_models if m not in tried_models]
    if not candidates:
        raise ValueError(
            f"Gemini Vision unavailable: {primary_model} {primary_summary} "
            f"(path={primary_path}, detail={primary_res.message}); "
            "no compatible generateContent Gemini model was returned by ListModels."
        )

    fallback_failures: list[str] = []
    last_rejected: tuple[str, str] | None = None
    max_fallbacks = max(1, int(policy.max_fallback_models))

    for candidate in candidates[:max_fallbacks]:
        if candidate in tried_models:
            continue
        tried_models.add(candidate)

        cand_res = _execute_model_with_retries(
            client,
            model=candidate,
            contents=contents,
            headers=headers,
            api_key=clean_api_key,
            policy=policy,
            session_state=session_state,
        )
        if cand_res.ok and cand_res.payload is not None:
            session_state.active_model = candidate
            return cand_res.payload, candidate

        session_state.exhausted_models.add(candidate)
        if cand_res.category == "permanent":
            raise ValueError(
                f"Gemini API HTTP {cand_res.status_code} for fallback {candidate} "
                f"(path={_sanitized_url_path(cand_res.url)}): {cand_res.message}"
            )
        if cand_res.category == "bad_request":
            last_rejected = (candidate, cand_res.message)
            low_msg = cand_res.message.lower()
            modality_rejected = any(
                tok in low_msg for tok in ("image", "modality", "mime", "vision", "not support", "unsupported")
            )
            fallback_failures.append(f"{candidate} (HTTP 400)")
            if modality_rejected:
                continue
            raise ValueError(
                f"Vision request was rejected by discovered Gemini model '{candidate}' "
                f"(HTTP 400, path={_sanitized_url_path(cand_res.url)}): {cand_res.message}"
            )

        if cand_res.is_timeout or cand_res.status_code is None:
            fallback_failures.append(f"{candidate} (timeout x{cand_res.attempts})")
        else:
            fallback_failures.append(f"{candidate} (HTTP {cand_res.status_code} x{cand_res.attempts})")
        if (
            cand_res.category == "transient"
            and cand_res.status_code == 429
            and _is_project_wide_quota_error(cand_res.resp, cand_res.message)
        ):
            break

    if last_rejected is not None and len(fallback_failures) == 1:
        raise ValueError(
            f"Vision request was rejected by discovered Gemini model '{last_rejected[0]}' "
            f"(HTTP 400): {last_rejected[1]}"
        )

    raise ValueError(
        f"Gemini Vision unavailable: {primary_model} {primary_summary} "
        f"(path={primary_path}, detail={primary_res.message}); "
        f"compatible fallback models also unavailable ({', '.join(fallback_failures)})."
    )


def _should_retry_with_high_res(
    page_conf: float,
    findings: list[OmrFinding],
    page: _PreparedVerificationPage,
) -> bool:
    """Retry at higher resolution once when a downscaled JPEG yields low/blur-uncertain confidence."""
    if not page.was_downscaled or not page.source_path.exists():
        return False
    if page_conf < HIGH_RES_CONFIDENCE_THRESHOLD:
        return True
    clarity_tokens = ("blur", "blurry", "unclear", "illegible", "unreadable", "resolution", "smudg", "too small", "hard to read")
    for f in findings:
        if f.status == "uncertain" and any(tok in f.description.lower() for tok in clarity_tokens):
            return True
    return False


def _verify_single_image_page(
    client: Any,
    *,
    page: _PreparedVerificationPage,
    total_pages: int,
    m_start: int,
    m_end: int,
    measure_summary: str,
    flagged_context: str = "",
    mandatory_rhythm_measures: list[int] | None = None,
    original_musicxml: str | None = None,
    session_state: _GeminiSessionState,
    api_key: str,
    retry_policy: _GeminiRetryPolicy | None = None,
    page_confidences: list[float],
    ai_findings: list[OmrFinding],
    page_errors: list[str],
) -> str | None:
    prompt_text = _build_page_verification_prompt(
        page_num=page.page_num,
        total_pages=total_pages,
        m_start=m_start,
        m_end=m_end,
        measure_summary=measure_summary,
        flagged_context=flagged_context,
        mandatory_rhythm_measures=mandatory_rhythm_measures,
    )
    if page.encoded_b64 is None:
        raw_bytes = page.derivative_path.read_bytes()
        page.encoded_b64 = base64.b64encode(raw_bytes).decode("ascii")
    else:
        raw_bytes = b""

    try:
        parsed, resolved_model = _post_gemini_multimodal(
            client,
            session_state=session_state,
            api_key=api_key,
            prompt_text=prompt_text,
            mime_type=page.mime_type,
            payload_bytes=raw_bytes,
            encoded_payload=page.encoded_b64,
            retry_policy=retry_policy,
        )
        session_state.active_model = resolved_model
        raw_conf = parsed.get("page_confidence")
        if not isinstance(raw_conf, (int, float)) or not math.isfinite(float(raw_conf)):
            page_errors.append(f"Page {page.page_num}: missing numeric page_confidence.")
            return resolved_model
        page_conf = max(0.0, min(100.0, float(raw_conf)))
        parsed_findings = _parse_gemini_findings(
            parsed.get("findings"),
            default_page=page.page_num,
            default_measure=m_start,
            default_conf=page_conf,
            original_musicxml=original_musicxml,
        )

        if _should_retry_with_high_res(page_conf, parsed_findings, page):
            hires_path = page.derivative_path.with_name(f"page_{page.page_num:03d}_hires.jpg")
            try:
                _normalize_image_file(
                    page.source_path,
                    hires_path,
                    max_side=HIGH_RES_VERIFICATION_IMAGE_SIDE,
                    quality=HIGH_RES_VERIFICATION_JPEG_QUALITY,
                )
                hires_bytes = hires_path.read_bytes()
                hi_parsed, hi_model = _post_gemini_multimodal(
                    client,
                    session_state=session_state,
                    api_key=api_key,
                    prompt_text=prompt_text,
                    mime_type=VERIFICATION_IMAGE_MIME_TYPE,
                    payload_bytes=hires_bytes,
                    retry_policy=retry_policy,
                )
                hi_raw_conf = hi_parsed.get("page_confidence")
                if isinstance(hi_raw_conf, (int, float)) and math.isfinite(float(hi_raw_conf)):
                    hi_conf = max(0.0, min(100.0, float(hi_raw_conf)))
                    hi_findings = _parse_gemini_findings(
                        hi_parsed.get("findings"),
                        default_page=page.page_num,
                        default_measure=m_start,
                        default_conf=hi_conf,
                        original_musicxml=original_musicxml,
                    )
                    init_uncertain = sum(1 for f in parsed_findings if f.status == "uncertain")
                    hi_uncertain = sum(1 for f in hi_findings if f.status == "uncertain")
                    if hi_conf >= page_conf or hi_uncertain < init_uncertain:
                        page_conf = hi_conf
                        parsed_findings = hi_findings
                        resolved_model = hi_model
                        session_state.active_model = hi_model
            except (httpx.TimeoutException, httpx.HTTPError, ValueError, json.JSONDecodeError, OSError) as hi_exc:
                logger.warning(
                    "High-resolution verification fallback failed for page %d; keeping standard derivative result: %s",
                    page.page_num,
                    _sanitize_ai_error_text(str(hi_exc), api_key),
                )

        page_confidences.append(page_conf)
        ai_findings.extend(parsed_findings)
        return resolved_model
    except (httpx.TimeoutException, httpx.HTTPError, ValueError, json.JSONDecodeError) as exc:
        page_errors.append(f"Page {page.page_num}: {_sanitize_ai_error_text(str(exc), api_key)}")
        return None


def _verify_via_direct_pdf_fallback(
    *,
    source_files: list[tuple[Path, str]],
    musicxml: str,
    structural_report: OmrVerificationReport,
    session_state: _GeminiSessionState,
    api_key: str,
    http_timeout: httpx.Timeout | float,
    retry_policy: _GeminiRetryPolicy | None = None,
    client_cls: Any,
    can_revert: bool,
    applied_finding_ids: list[str] | None,
) -> OmrVerificationReport:
    """Fallback when PyMuPDF is missing: send validated PDF bytes with application/pdf to Gemini."""
    from app.notation.omr import OMRError, validate_pdf_bytes

    primary_model = session_state.active_model

    def _fail(msg: str) -> OmrVerificationReport:
        return structural_report.model_copy(
            update={
                "score_status": "ai_failed",
                "ai_verified": False,
                "ai_confidence": None,
                "model_used": session_state.active_model,
                "ai_error": _sanitize_ai_error_text(msg, api_key),
            }
        )

    if not _model_supports_direct_pdf(primary_model):
        return _fail(
            "PyMuPDF (pymupdf) is required for PDF page rendering, and the configured "
            f"model '{primary_model}' does not support direct PDF verification fallback."
        )

    prepared_items: list[tuple[str, Path, int, int, bytes]] = []
    total_pages = 0
    for src_path, mime_hint in source_files:
        if not src_path.exists():
            continue
        raw = src_path.read_bytes()
        if _is_pdf_source(src_path, mime_hint, raw):
            try:
                pdf_pages = validate_pdf_bytes(raw)
            except OMRError as exc:
                return _fail(f"Failed preparing sheet music PDF for AI verification: {exc}")
            if len(raw) > MAX_DIRECT_PDF_BYTES:
                return _fail(
                    "PyMuPDF (pymupdf) is required for large PDF scores exceeding direct-PDF upload size."
                )
            if pdf_pages > MAX_DIRECT_PDF_PAGES:
                return _fail(
                    f"PDF has {pdf_pages} pages, exceeding the direct-PDF fallback limit; install PyMuPDF (pymupdf)."
                )
            page_start = total_pages + 1
            total_pages += pdf_pages
            prepared_items.append(("pdf", src_path, page_start, total_pages, raw))
        else:
            page_start = total_pages + 1
            total_pages += 1
            prepared_items.append(("image", src_path, page_start, total_pages, raw))

    if not prepared_items or total_pages <= 0:
        return structural_report.model_copy(
            update={
                "source_available": False,
                "score_status": "ai_failed",
                "ai_verified": False,
                "ai_confidence": None,
                "model_used": session_state.active_model,
                "ai_error": "No readable sheet music pages could be extracted from the source file.",
            }
        )

    summaries = _build_page_measure_summaries(musicxml, total_pages)
    summary_by_page = {p_num: (m_start, m_end, txt) for p_num, m_start, m_end, txt in summaries}

    ai_findings: list[OmrFinding] = []
    page_confidences: list[float] = []
    page_errors: list[str] = []

    with tempfile.TemporaryDirectory(prefix="scriba_omr_pdf_") as tmpdir:
        tmp_path = Path(tmpdir)
        try:
            with client_cls(timeout=http_timeout) as client:
                for kind, src_path, p_start, p_end, raw_bytes in prepared_items:
                    if kind == "image":
                        out_img = tmp_path / f"page_{p_start:03d}.jpg"
                        deriv_path, was_downscaled = _normalize_image_file(
                            src_path,
                            out_img,
                            max_side=MAX_VERIFICATION_IMAGE_SIDE,
                            quality=VERIFICATION_IMAGE_JPEG_QUALITY,
                        )
                        page_obj = _PreparedVerificationPage(
                            page_num=p_start,
                            derivative_path=deriv_path,
                            source_path=src_path,
                            mime_type=VERIFICATION_IMAGE_MIME_TYPE,
                            was_downscaled=was_downscaled,
                        )
                        m_start, m_end, measure_summary = summary_by_page.get(
                            p_start, summaries[-1][1:] if summaries else (1, 1, "")
                        )
                        mandatory_rhythm_page = sorted(
                            {
                                f.measure
                                for f in structural_report.findings
                                if f.category in _STRUCTURAL_RHYTHM_CATEGORIES
                                and m_start <= f.measure <= m_end
                            }
                        )
                        flagged_ctx = _build_flagged_measure_context(
                            musicxml,
                            structural_report.flagged_measures,
                            m_start,
                            m_end,
                            structural_findings=structural_report.findings,
                        )
                        _verify_single_image_page(
                            client,
                            page=page_obj,
                            total_pages=total_pages,
                            m_start=m_start,
                            m_end=m_end,
                            measure_summary=measure_summary,
                            flagged_context=flagged_ctx,
                            mandatory_rhythm_measures=mandatory_rhythm_page,
                            original_musicxml=musicxml,
                            session_state=session_state,
                            api_key=api_key,
                            retry_policy=retry_policy,
                            page_confidences=page_confidences,
                            ai_findings=ai_findings,
                            page_errors=page_errors,
                        )
                        continue

                    # Direct multi-page PDF chunk
                    expected_pages = list(range(p_start, p_end + 1))
                    expected_set = set(expected_pages)
                    first_m = summary_by_page.get(p_start, (1, 1, ""))[0]
                    last_m = summary_by_page.get(p_end, (1, 1, ""))[1]
                    page_blocks = []
                    for p_num in expected_pages:
                        ms, me, txt = summary_by_page.get(
                            p_num, summaries[-1][1:] if summaries else (1, 1, "")
                        )
                        page_blocks.append(
                            f"--- Page {p_num} of {total_pages} (measures {ms}-{me}) ---\n{txt}"
                        )
                    mandatory_rhythm_pdf = sorted(
                        {
                            f.measure
                            for f in structural_report.findings
                            if f.category in _STRUCTURAL_RHYTHM_CATEGORIES
                            and first_m <= f.measure <= last_m
                        }
                    )
                    flagged_pdf_ctx = _build_flagged_measure_context(
                        musicxml,
                        structural_report.flagged_measures,
                        first_m,
                        last_m,
                        structural_findings=structural_report.findings,
                    )
                    flagged_pdf_section = _format_mandatory_rhythm_instructions(
                        mandatory_rhythm_pdf,
                        flagged_pdf_ctx,
                    )

                    prompt_text = (
                        "You are an Optical Music Recognition (OMR) proofreader verifying extracted MusicXML "
                        f"against ALL {len(expected_pages)} pages of the attached PDF score "
                        f"(pages {p_start}-{p_end} of {total_pages}, extracted measures {first_m}-{last_m}).\n"
                        "You MUST inspect EVERY page in order from page "
                        f"{p_start} through {p_end} — do not stop after page 1.\n"
                        "Inspect visible discrepancies between the PDF pages and extracted MusicXML summary "
                        "(missed/wrong accidentals, wrong pitches, missed ties/slurs, tuplets, rhythm durations, "
                        "chords, fingerings 1-5, lyrics, pedal markings) AND generate complete <measure> repair patches "
                        "for every mandatory flagged structural rhythm measure listed below.\n"
                        "CRITICAL RULES:\n"
                        "1. Do NOT invent notes or markings when a page is unclear or ambiguous.\n"
                        "2. Return strict JSON confirming every verified page number and per-page confidence: "
                        '{"pages_verified": [<int>, ...], '
                        '"page_confidences": [{"page": <int>, "confidence": <0-100 number>}], '
                        '"findings": [{"page": <int>, "measure": <int>, "part_id": <str|null>, '
                        '"staff": <int|null>, "voice": <str|null>, '
                        '"category": "accidental|pitch|duration|rhythm_overflow|rhythm_underflow|tie_slur|tuplet|chord|lyric|fingering|pedal|rest|other", '
                        '"severity": "high|medium|low", "uncertain": <bool>, "description": <concise str>, '
                        '"confidence": <0-100 number>, '
                        '"proposed_fix": <null or {"action":"set_accidental|set_pitch|add_tie|add_fingering|add_pedal|replace_measure",'
                        '"part_id":<str|null>,"measure":<int>,"staff":<int|null>,"voice":<str|null>,'
                        '"note_index":<0-based #idx from summary>,"step":"C"|"D"|...,"alter":<-2..2>,'
                        '"octave":<0..9>,"fingering":"1".."5","pedal_type":"start"|"stop",'
                        '"change_summary":<concise repair summary|null>,"measure_xml":"<measure ...>...</measure>"|null}>}]}.\n'
                        "Extracted MusicXML summaries by page:\n" + "\n\n".join(page_blocks)
                        + flagged_pdf_section
                    )
                    try:
                        parsed, used_m = _post_gemini_multimodal(
                            client,
                            session_state=session_state,
                            api_key=api_key,
                            prompt_text=prompt_text,
                            mime_type="application/pdf",
                            payload_bytes=raw_bytes,
                            retry_policy=retry_policy,
                        )
                        session_state.active_model = used_m
                        conf_by_page: dict[int, float] = {}
                        raw_pc_list = parsed.get("page_confidences")
                        if isinstance(raw_pc_list, list):
                            for entry in raw_pc_list:
                                if not isinstance(entry, dict):
                                    continue
                                ep = entry.get("page")
                                ec = entry.get("confidence")
                                if (
                                    isinstance(ep, int)
                                    and ep in expected_set
                                    and isinstance(ec, (int, float))
                                    and math.isfinite(float(ec))
                                ):
                                    conf_by_page[ep] = max(0.0, min(100.0, float(ec)))

                        reported_pages: set[int] = set(conf_by_page.keys())
                        raw_verified = parsed.get("pages_verified")
                        if isinstance(raw_verified, list):
                            for pv in raw_verified:
                                if isinstance(pv, int) and pv in expected_set:
                                    reported_pages.add(pv)

                        if len(expected_set) > 1 and not expected_set.issubset(reported_pages):
                            missing_pages = sorted(expected_set - reported_pages)
                            page_errors.append(
                                f"Direct-PDF fallback did not confirm verification of all {len(expected_set)} pages (missing pages: {missing_pages})."
                            )
                            continue

                        fallback_conf = parsed.get("page_confidence")
                        if len(conf_by_page) < len(expected_set):
                            if (
                                isinstance(fallback_conf, (int, float))
                                and math.isfinite(float(fallback_conf))
                                and (len(expected_set) == 1 or expected_set.issubset(reported_pages))
                            ):
                                clamped = max(0.0, min(100.0, float(fallback_conf)))
                                for ep in expected_pages:
                                    conf_by_page.setdefault(ep, clamped)
                            else:
                                page_errors.append(
                                    f"Direct-PDF fallback returned incomplete per-page confidences ({len(conf_by_page)} of {len(expected_set)} pages)."
                                )
                                continue

                        for ep in expected_pages:
                            page_confidences.append(conf_by_page[ep])
                        avg_chunk_conf = sum(conf_by_page[ep] for ep in expected_pages) / float(len(expected_pages))
                        ai_findings.extend(
                            _parse_gemini_findings(
                                parsed.get("findings"),
                                default_page=p_start,
                                default_measure=first_m,
                                default_conf=avg_chunk_conf,
                                valid_pages=expected_set,
                                original_musicxml=musicxml,
                            )
                        )
                    except (httpx.TimeoutException, httpx.HTTPError, ValueError, json.JSONDecodeError) as exc:
                        page_errors.append(
                            f"PDF pages {p_start}-{p_end}: {_sanitize_ai_error_text(str(exc), api_key)}"
                        )
        except Exception as exc:
            return _fail(f"Gemini Vision direct-PDF request failed: {exc}")

    if page_errors or len(page_confidences) < total_pages:
        return _fail("; ".join(page_errors) if page_errors else "AI Vision verification did not complete all pages.")

    return _finalize_verified_report(
        structural_report=structural_report,
        page_confidences=page_confidences,
        ai_findings=ai_findings,
        model_name=session_state.active_model,
        applied_finding_ids=applied_finding_ids,
        can_revert=can_revert,
        original_musicxml=musicxml,
    )


def _finalize_verified_report(
    *,
    structural_report: OmrVerificationReport,
    page_confidences: list[float],
    ai_findings: list[OmrFinding],
    model_name: str,
    applied_finding_ids: list[str] | None,
    can_revert: bool,
    original_musicxml: str | None = None,
) -> OmrVerificationReport:
    reconciled_structural, fallback_findings = _reconcile_structural_rhythm_repairs(
        original_musicxml,
        list(structural_report.findings),
        ai_findings,
    )

    ai_conf = round(sum(page_confidences) / float(len(page_confidences)), 1)
    combined_raw = 0.40 * structural_report.structural_score + 0.60 * ai_conf
    all_findings = [*reconciled_structural, *ai_findings, *fallback_findings]
    counts = _summarize_report_counts(all_findings, applied_finding_ids)

    high_count = sum(
        1
        for f in (*reconciled_structural, *ai_findings)
        if f.severity == "high"
    )
    med_count = sum(
        1
        for f in (*reconciled_structural, *ai_findings)
        if f.severity == "medium"
    )
    discrepancy_penalty = min(22.0, high_count * 4.0 + med_count * 1.5)
    final_match = max(0, min(100, int(round(combined_raw - discrepancy_penalty))))
    has_rhythm_issues = counts["structural_rhythm_finding_count"] > 0
    if has_rhythm_issues:
        final_match = min(92, final_match)

    all_flagged = sorted(
        {
            *structural_report.flagged_measures,
            *(f.measure for f in ai_findings if f.measure > 0),
            *(f.measure for f in fallback_findings if f.measure > 0),
        }
    )

    return OmrVerificationReport(
        omr_match_score=final_match,
        score_status="needs_review" if has_rhythm_issues else "verified",
        structural_score=structural_report.structural_score,
        rhythm_validity_score=structural_report.rhythm_validity_score,
        structural_consistency_score=structural_report.structural_consistency_score,
        ai_verified=True,
        ai_confidence=ai_conf,
        source_available=True,
        source_message=None,
        total_measures=structural_report.total_measures,
        valid_rhythm_measures=structural_report.valid_rhythm_measures,
        flagged_measures=all_flagged,
        findings=all_findings,
        visual_finding_count=counts["visual_finding_count"],
        structural_rhythm_finding_count=counts["structural_rhythm_finding_count"],
        gemini_proposal_count=counts["gemini_proposal_count"],
        fallback_proposal_count=counts["fallback_proposal_count"],
        confirmed_patch_count=counts["confirmed_patch_count"],
        unresolved_measures=counts["unresolved_measures"],
        content_hash=structural_report.content_hash,
        verified_at=datetime.now(UTC).isoformat(),
        model_used=model_name,
        ai_error=None,
        applied_finding_ids=list(applied_finding_ids or []),
        can_revert=can_revert,
    )


def verify_omr_with_gemini_vision(
    musicxml: str,
    *,
    source_files: list[tuple[Path, str]],
    settings: Settings | None = None,
    can_revert: bool = False,
    applied_finding_ids: list[str] | None = None,
    http_client_factory: Any = None,
    sleep_fn: Callable[[float], None] | None = None,
    jitter_fn: Callable[[float, float], float] | None = None,
) -> OmrVerificationReport:
    """Run structural validation + Gemini Vision OMR verification over ordered source sheet pages."""
    from app.notation.omr import OMRError

    cfg = settings or get_settings()
    has_existing_sources = bool(source_files and any(p.exists() for p, _ in source_files))
    structural_report = evaluate_omr_structure(
        musicxml,
        source_available=has_existing_sources,
        source_message=None if has_existing_sources else "Original sheet music source files are unavailable for AI visual verification.",
        can_revert=can_revert,
        applied_finding_ids=applied_finding_ids,
    )

    if not has_existing_sources:
        return structural_report.model_copy(
            update={
                "ai_error": "Original PDF/image source files could not be found in storage. Re-upload the original score to run AI Vision verification.",
            }
        )

    api_key = (cfg.GEMINI_API_KEY or "").strip()
    if not api_key:
        return structural_report.model_copy(
            update={
                "score_status": "ai_unavailable",
                "ai_verified": False,
                "ai_confidence": None,
                "ai_error": "Gemini Vision verification is not configured on this server (GEMINI_API_KEY missing).",
            }
        )

    session_state = _GeminiSessionState(active_model=_normalize_gemini_model_name(cfg.GEMINI_VISION_MODEL))
    retry_policy = _GeminiRetryPolicy(
        thinking_level=normalize_gemini_thinking_level(cfg.GEMINI_THINKING_LEVEL),
        thinking_budget=int(cfg.GEMINI_25_THINKING_BUDGET),
        max_retries=max(0, int(cfg.GEMINI_MAX_RETRIES)),
        max_wait_seconds=max(0.0, float(cfg.GEMINI_RETRY_MAX_WAIT_SECONDS)),
        jitter_max_seconds=max(0.0, float(cfg.GEMINI_RETRY_JITTER_MAX_SECONDS)),
        sleep_fn=sleep_fn or time.sleep,
        jitter_fn=jitter_fn or random.uniform,
    )
    http_timeout = build_gemini_http_timeout(cfg)
    client_cls = http_client_factory or httpx.Client

    ai_findings: list[OmrFinding] = []
    page_confidences: list[float] = []
    page_errors: list[str] = []

    with tempfile.TemporaryDirectory(prefix="scriba_omr_vis_") as tmpdir:
        tmp_path = Path(tmpdir)
        try:
            page_images = _prepare_source_page_images(source_files, tmp_path)
        except OMRError as exc:
            if exc.code == "OMR_DEPENDENCY_MISSING":
                return _verify_via_direct_pdf_fallback(
                    source_files=source_files,
                    musicxml=musicxml,
                    structural_report=structural_report,
                    session_state=session_state,
                    api_key=api_key,
                    http_timeout=http_timeout,
                    retry_policy=retry_policy,
                    client_cls=client_cls,
                    can_revert=can_revert,
                    applied_finding_ids=applied_finding_ids,
                )
            return structural_report.model_copy(
                update={
                    "score_status": "ai_failed",
                    "ai_verified": False,
                    "ai_confidence": None,
                    "model_used": session_state.active_model,
                    "ai_error": _sanitize_ai_error_text(
                        f"Failed preparing sheet music page images for AI verification: {exc}",
                        api_key,
                    ),
                }
            )
        except Exception as exc:
            return structural_report.model_copy(
                update={
                    "score_status": "ai_failed",
                    "ai_verified": False,
                    "ai_confidence": None,
                    "model_used": session_state.active_model,
                    "ai_error": _sanitize_ai_error_text(
                        f"Failed preparing sheet music page images for AI verification: {exc}",
                        api_key,
                    ),
                }
            )

        if not page_images:
            return structural_report.model_copy(
                update={
                    "source_available": False,
                    "score_status": "ai_failed",
                    "ai_verified": False,
                    "ai_confidence": None,
                    "model_used": session_state.active_model,
                    "ai_error": "No readable sheet music pages could be extracted from the source file.",
                }
            )

        summaries = _build_page_measure_summaries(musicxml, len(page_images))
        summary_by_page = {p_num: (m_start, m_end, txt) for p_num, m_start, m_end, txt in summaries}

        try:
            with client_cls(timeout=http_timeout) as client:
                for page_obj in page_images:
                    m_start, m_end, measure_summary = summary_by_page.get(
                        page_obj.page_num, summaries[-1][1:] if summaries else (1, 1, "")
                    )
                    mandatory_rhythm_page = sorted(
                        {
                            f.measure
                            for f in structural_report.findings
                            if f.category in _STRUCTURAL_RHYTHM_CATEGORIES
                            and m_start <= f.measure <= m_end
                        }
                    )
                    flagged_ctx = _build_flagged_measure_context(
                        musicxml,
                        structural_report.flagged_measures,
                        m_start,
                        m_end,
                        structural_findings=structural_report.findings,
                    )
                    _verify_single_image_page(
                        client,
                        page=page_obj,
                        total_pages=len(page_images),
                        m_start=m_start,
                        m_end=m_end,
                        measure_summary=measure_summary,
                        flagged_context=flagged_ctx,
                        mandatory_rhythm_measures=mandatory_rhythm_page,
                        original_musicxml=musicxml,
                        session_state=session_state,
                        api_key=api_key,
                        retry_policy=retry_policy,
                        page_confidences=page_confidences,
                        ai_findings=ai_findings,
                        page_errors=page_errors,
                    )
        except Exception as exc:
            return structural_report.model_copy(
                update={
                    "score_status": "ai_failed",
                    "ai_verified": False,
                    "ai_confidence": None,
                    "model_used": session_state.active_model,
                    "ai_error": _sanitize_ai_error_text(
                        f"Gemini Vision request failed: {exc}",
                        api_key,
                    ),
                }
            )

    if page_errors or len(page_confidences) < len(page_images):
        return structural_report.model_copy(
            update={
                "score_status": "ai_failed",
                "ai_verified": False,
                "ai_confidence": None,
                "model_used": session_state.active_model,
                "ai_error": "; ".join(page_errors) if page_errors else "AI Vision verification did not complete all pages.",
            }
        )

    return _finalize_verified_report(
        structural_report=structural_report,
        page_confidences=page_confidences,
        ai_findings=ai_findings,
        model_name=session_state.active_model,
        applied_finding_ids=applied_finding_ids,
        can_revert=can_revert,
        original_musicxml=musicxml,
    )


def apply_omr_proposed_fixes(
    musicxml: str,
    fixes: list[tuple[str, OmrProposedFix]],
) -> tuple[str, list[str], list[str]]:
    """Safely apply validated OMR corrections onto MusicXML without corrupting score structure."""
    if not fixes:
        return musicxml, [], []

    try:
        root = ET.fromstring(musicxml)
    except ET.ParseError:
        return musicxml, [], [fid for fid, _ in fixes]

    parts = root.findall("./part")
    if not parts:
        return musicxml, [], [fid for fid, _ in fixes]

    applied_ids: list[str] = []
    skipped_ids: list[str] = []

    for finding_id, fix in fixes:
        part_el = next((p for p in parts if fix.part_id and p.get("id") == fix.part_id), None)
        if part_el is None:
            part_el = parts[0] if len(parts) == 1 or not fix.part_id else None
        if part_el is None:
            skipped_ids.append(finding_id)
            continue

        part_measures = part_el.findall("./measure")
        target_measure: ET.Element | None = None
        target_m_idx: int | None = None
        active_divisions = 1
        for idx, m_el in enumerate(part_measures):
            m_div = _parse_int_text(m_el.find("./attributes/divisions"))
            if m_div and m_div > 0:
                active_divisions = m_div
            if _parse_measure_number(m_el.get("number"), idx) == fix.measure:
                target_measure = m_el
                target_m_idx = idx
                break
        if target_measure is None or target_m_idx is None:
            skipped_ids.append(finding_id)
            continue

        if fix.action == "replace_measure":
            if not fix.measure_xml or not fix.validated:
                skipped_ids.append(finding_id)
                continue
            current_xml = ET.tostring(root, encoding="unicode")
            ok, _reasons, validated_patch_el = validate_measure_patch(
                current_xml,
                part_id=fix.part_id or part_el.get("id"),
                measure_number=fix.measure,
                proposed_measure_xml=fix.measure_xml,
            )
            if not ok or validated_patch_el is None:
                skipped_ids.append(finding_id)
                continue
            child_idx = list(part_el).index(target_measure)
            replacement_el = copy.deepcopy(validated_patch_el)
            part_el[child_idx] = replacement_el
            new_div = _parse_int_text(replacement_el.find("./attributes/divisions"))
            if (
                new_div
                and new_div > 0
                and new_div != active_divisions
                and target_m_idx + 1 < len(part_measures)
            ):
                following_m = part_measures[target_m_idx + 1]
                if following_m.find("./attributes/divisions") is None:
                    f_attr = following_m.find("./attributes")
                    if f_attr is None:
                        f_attr = ET.Element("attributes")
                        following_m.insert(0, f_attr)
                    div_restore = ET.Element("divisions")
                    div_restore.text = str(active_divisions)
                    f_attr.insert(0, div_restore)
            applied_ids.append(finding_id)
            continue

        all_notes = target_measure.findall("./note")
        scoped_notes = [
            n_el
            for n_el in all_notes
            if (fix.staff is None or _parse_int_text(n_el.find("staff"), 1) == fix.staff)
            and (fix.voice is None or (n_el.findtext("voice") or "1").strip() == str(fix.voice).strip())
        ]
        if fix.note_index is None:
            skipped_ids.append(finding_id)
            continue

        target_note: ET.Element | None = None
        if 0 <= fix.note_index < len(all_notes) and fix.staff is None and fix.voice is None:
            target_note = all_notes[fix.note_index]
        elif 0 <= fix.note_index < len(scoped_notes):
            target_note = scoped_notes[fix.note_index]
        elif 0 <= fix.note_index < len(all_notes):
            # Also match absolute #idx from prompt summary when both staff/voice filters aren't exact
            cand = all_notes[fix.note_index]
            if (fix.staff is None or _parse_int_text(cand.find("staff"), 1) == fix.staff) and (
                fix.voice is None or (cand.findtext("voice") or "1").strip() == str(fix.voice).strip()
            ):
                target_note = cand

        if target_note is None:
            skipped_ids.append(finding_id)
            continue

        did_apply = False
        if fix.action == "set_accidental" and fix.alter is not None:
            pitch_el = target_note.find("pitch")
            if pitch_el is not None:
                alter_val = int(fix.alter)
                alter_el = pitch_el.find("alter")
                if alter_el is None:
                    alter_el = ET.SubElement(pitch_el, "alter")
                alter_el.text = str(alter_val)
                acc_el = target_note.find("accidental")
                if acc_el is None:
                    acc_el = ET.SubElement(target_note, "accidental")
                acc_el.text = ALTER_TO_ACCIDENTAL.get(alter_val, "natural")
                did_apply = True
        elif fix.action == "set_pitch" and fix.step and fix.step.upper() in VALID_STEPS and fix.octave is not None:
            if target_note.find("rest") is None:
                pitch_el = target_note.find("pitch")
                if pitch_el is None:
                    pitch_el = ET.SubElement(target_note, "pitch")
                step_el = pitch_el.find("step") or ET.SubElement(pitch_el, "step")
                step_el.text = fix.step.upper()
                oct_el = pitch_el.find("octave") or ET.SubElement(pitch_el, "octave")
                oct_el.text = str(int(fix.octave))
                if fix.alter is not None:
                    alter_el = pitch_el.find("alter") or ET.SubElement(pitch_el, "alter")
                    alter_el.text = str(int(fix.alter))
                    acc_el = target_note.find("accidental") or ET.SubElement(target_note, "accidental")
                    acc_el.text = ALTER_TO_ACCIDENTAL.get(int(fix.alter), "natural")
                did_apply = True
        elif fix.action == "add_tie":
            if target_note.find("pitch") is not None:
                has_start = any(t.get("type") == "start" for t in target_note.findall("tie"))
                if not has_start:
                    tie_el = ET.SubElement(target_note, "tie")
                    tie_el.set("type", "start")
                notations = target_note.find("notations") or ET.SubElement(target_note, "notations")
                if not any(t.get("type") == "start" for t in notations.findall("tied")):
                    tied_el = ET.SubElement(notations, "tied")
                    tied_el.set("type", "start")
                did_apply = True
        elif fix.action == "add_fingering" and fix.fingering and fix.fingering.strip() in {"1", "2", "3", "4", "5"}:
            if target_note.find("pitch") is not None:
                notations = target_note.find("notations") or ET.SubElement(target_note, "notations")
                tech = notations.find("technical") or ET.SubElement(notations, "technical")
                fing = tech.find("fingering") or ET.SubElement(tech, "fingering")
                fing.text = fix.fingering.strip()
                did_apply = True
        elif fix.action == "add_pedal" and fix.pedal_type in ("start", "stop"):
            children = list(target_measure)
            note_pos = children.index(target_note)
            dir_el = ET.Element("direction")
            dir_el.set("placement", "below")
            dt_el = ET.SubElement(dir_el, "direction-type")
            ped_el = ET.SubElement(dt_el, "pedal")
            ped_el.set("type", fix.pedal_type)
            if fix.staff is not None:
                st_el = ET.SubElement(dir_el, "staff")
                st_el.text = str(fix.staff)
            target_measure.insert(note_pos, dir_el)
            did_apply = True

        if did_apply:
            applied_ids.append(finding_id)
        else:
            skipped_ids.append(finding_id)

    if not applied_ids:
        return musicxml, [], skipped_ids

    out_xml = ET.tostring(root, encoding="unicode")
    # Re-validate patched XML before returning
    post_report = evaluate_omr_structure(out_xml)
    if post_report.total_measures == 0 and evaluate_omr_structure(musicxml).total_measures > 0:
        return musicxml, [], [fid for fid, _ in fixes]

    return out_xml, applied_ids, skipped_ids
