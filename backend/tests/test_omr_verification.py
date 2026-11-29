"""Tests for OMR structural scoring, Gemini Vision verification, safe MusicXML patching, and recovery."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image

from app.core.config import Settings
from app.models import MediaAsset, Project, ProjectScore, TranscriptionJob, User
from app.notation.omr_verification import (
    OmrProposedFix,
    apply_omr_proposed_fixes,
    evaluate_omr_structure,
    verify_omr_with_gemini_vision,
)


def _sample_musicxml(measures_xml: str) -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    {measures_xml}
  </part>
</score-partwise>"""


def test_structural_validation_handles_pickups_tuplets_ties_dots_and_midscore_changes():
    xml = _sample_musicxml(
        """
    <measure number="0" implicit="yes">
      <attributes>
        <divisions>12</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>12</duration><type>quarter</type><tie type="start"/></note>
    </measure>
    <measure number="1">
      <!-- dotted quarter (18) + eighth (6) + triplet eighths (4+4+4=12) + quarter (12) = 48 divisions = 4/4 -->
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>18</duration><type>quarter</type><dot/><tie type="stop"/></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>6</duration><type>eighth</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>12</duration><type>quarter</type></note>
    </measure>
    <measure number="2">
      <!-- Legitimate mid-score key & clef change + incomplete final bar (3 beats instead of 4) -->
      <attributes>
        <key><fifths>2</fifths></key>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>36</duration><type>half</type><dot/></note>
    </measure>
    """
    )

    report = evaluate_omr_structure(xml, source_available=False)
    assert report.rhythm_validity_score == 100.0
    assert report.structural_consistency_score == 100.0
    assert report.flagged_measures == []
    # Safeguard: never claims 100% OMR match from structural checks alone
    assert report.score_status == "preliminary"
    assert report.ai_verified is False
    assert report.ai_confidence is None
    assert report.omr_match_score == 92


def test_structural_validation_flags_rhythm_overflow_and_underflow():
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <!-- Overflow: 5 beats = 20 divisions in 4/4 -->
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>20</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <!-- Mid-score underflow: 2 beats = 8 divisions in 4/4 -->
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>8</duration><type>half</type></note>
    </measure>
    <measure number="3">
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    report = evaluate_omr_structure(xml)
    assert 1 in report.flagged_measures
    assert 2 in report.flagged_measures
    assert 3 not in report.flagged_measures
    categories = {f.category for f in report.findings}
    assert "rhythm_overflow" in categories
    assert "rhythm_underflow" in categories
    assert report.rhythm_validity_score < 50.0


def test_gemini_vision_unavailable_and_failed_responses_never_fabricate_confidence(tmp_path: Path):
    img_path = tmp_path / "page1.png"
    Image.new("RGB", (400, 600), color="white").save(img_path, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes>
        <divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    no_key_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img_path, "image/png")],
        settings=Settings(GEMINI_API_KEY=""),
    )
    assert no_key_report.score_status == "ai_unavailable"
    assert no_key_report.ai_verified is False
    assert no_key_report.ai_confidence is None

    class _RateLimitResponse:
        status_code = 429

        def json(self):
            return {}

    class _RateLimitClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            return _RateLimitResponse()

    rate_limited_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img_path, "image/png")],
        settings=Settings(GEMINI_API_KEY="fake-server-key"),
        http_client_factory=_RateLimitClient,
        sleep_fn=lambda _: None,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert rate_limited_report.score_status == "ai_failed"
    assert rate_limited_report.ai_verified is False
    assert rate_limited_report.ai_confidence is None
    assert "429" in (rate_limited_report.ai_error or "")


def test_gemini_vision_processes_multipage_pdf_and_validates_findings(tmp_path: Path):
    import pymupdf

    pdf_path = tmp_path / "multipage.pdf"
    doc = pymupdf.open()
    doc.new_page(width=400, height=550)
    doc.new_page(width=400, height=550)
    doc.save(pdf_path)
    doc.close()

    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes>
        <divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <print new-page="yes"/>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    seen_prompts: list[str] = []

    class _OkResponse:
        status_code = 200

        def __init__(self, page_num: int):
            self.page_num = page_num

        def json(self):
            payload = {
                "page_confidence": 96 if self.page_num == 1 else 94,
                "findings": (
                    [
                        {
                            "measure": 1,
                            "part_id": "P1",
                            "category": "accidental",
                            "severity": "medium",
                            "description": "Measure 1 F4 should be F#4.",
                            "confidence": 95,
                            "proposed_fix": {
                                "action": "set_accidental",
                                "part_id": "P1",
                                "measure": 1,
                                "note_index": 0,
                                "alter": 1,
                            },
                        }
                    ]
                    if self.page_num == 1
                    else []
                ),
            }
            return {"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]}

    class _MockGeminiClient:
        def __init__(self, **_kwargs):
            self.calls = 0

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url, headers=None, json=None):
            assert headers and headers.get("x-goog-api-key") == "test-key"
            assert "generativelanguage.googleapis.com" in url
            prompt_text = json["contents"][0]["parts"][0]["text"]
            seen_prompts.append(prompt_text)
            self.calls += 1
            return _OkResponse(self.calls)

    report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="test-key", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_MockGeminiClient,
    )

    assert len(seen_prompts) == 2
    assert "page 1 of 2" in seen_prompts[0]
    assert "page 2 of 2" in seen_prompts[1]
    assert report.ai_verified is True
    assert report.score_status == "verified"
    assert report.ai_confidence == 95.0
    assert report.flagged_measures == [1]
    assert len(report.findings) == 1
    assert report.findings[0].proposed_fix is not None
    assert report.omr_match_score >= 90


def test_apply_fixes_revert_and_ownership_endpoints(client, db_session, tmp_path: Path):
    from app.core.security import create_access_token, hash_password
    from app.storage.service import storage_service

    owner = User(
        id="omr-owner-1",
        email="omr-owner@example.com",
        password_hash=hash_password("secret123"),
        display_name="Owner",
    )
    other = User(
        id="omr-other-2",
        email="omr-other@example.com",
        password_hash=hash_password("secret123"),
        display_name="Other",
    )
    db_session.add_all([owner, other])
    db_session.flush()

    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes>
        <divisions>4</divisions><key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>8</duration><type>half</type></note>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration><type>half</type></note>
    </measure>
    """
    )

    # Pure unit test of safe patcher + invalid fix rejection
    patched, applied, skipped = apply_omr_proposed_fixes(
        xml,
        [
            (
                "fix-good",
                OmrProposedFix(action="set_accidental", part_id="P1", measure=1, note_index=0, alter=1),
            ),
            (
                "fix-bad-idx",
                OmrProposedFix(action="set_accidental", part_id="P1", measure=1, note_index=99, alter=1),
            ),
        ],
    )
    assert applied == ["fix-good"]
    assert skipped == ["fix-bad-idx"]
    patched_root = ET.fromstring(patched)
    assert patched_root.findtext(".//part/measure/note[1]/pitch/alter") == "1"

    # Full API lifecycle with stored XML & verification report
    project = Project(
        id="proj-omr-verify",
        user_id=owner.id,
        title="OMR Fix Test",
        instrument="piano",
        transcription_mode="satb_pdf",
        status="ready",
    )
    db_session.add(project)
    db_session.flush()

    xml_key = storage_service.build_key(owner.id, project.id, "musicxml", "score.musicxml")
    storage_service.save_bytes(xml_key, xml.encode("utf-8"), content_type="application/vnd.recordare.musicxml+xml")
    midi_key = storage_service.build_key(owner.id, project.id, "midi", "score.mid")
    storage_service.save_bytes(midi_key, b"MThd\x00\x00\x00\x06\x00\x01\x00\x01\x01\xe0", content_type="audio/midi")

    report = evaluate_omr_structure(xml, source_available=False).model_dump()
    report["findings"].append(
        {
            "id": "ai-fix-1",
            "source": "ai_vision",
            "page": 1,
            "measure": 1,
            "part_id": "P1",
            "category": "accidental",
            "severity": "medium",
            "description": "Add sharp to F4",
            "confidence": 94.0,
            "proposed_fix": {
                "action": "set_accidental",
                "part_id": "P1",
                "measure": 1,
                "note_index": 0,
                "alter": 1,
            },
        }
    )

    score_row = ProjectScore(
        project_id=project.id,
        version=1,
        score_json={
            "title": "OMR Fix Test",
            "tempo_bpm": 120.0,
            "tempo_estimated": False,
            "time_signature": "4/4",
            "time_signature_estimated": False,
            "key_signature": "C major",
            "key_signature_estimated": False,
            "duration_seconds": 2.0,
            "tracks": [{"index": 0, "name": "Piano", "instrument": "piano", "clef": "treble", "program": 0, "muted": False}],
            "notes": [
                {"id": "n1", "pitch_midi": 65, "onset_sec": 0.0, "offset_sec": 1.0, "velocity": 84, "track_index": 0},
                {"id": "n2", "pitch_midi": 67, "onset_sec": 1.0, "offset_sec": 2.0, "velocity": 84, "track_index": 0},
            ],
            "chords": [],
            "analysis": {"mode": "satb_pdf", "is_active": True, "omr_verification": report},
        },
        musicxml_path=xml_key,
        midi_path=midi_key,
    )
    db_session.add(score_row)
    db_session.add(
        MediaAsset(
            project_id=project.id,
            user_id=owner.id,
            asset_type="original",
            storage_path="",
            original_filename="missing.pdf",
            mime_type="application/pdf",
            size_bytes=1234,
        )
    )
    db_session.add(
        TranscriptionJob(
            project_id=project.id,
            user_id=owner.id,
            status="completed",
            progress=100,
            current_stage="Completed",
            engine="omr",
            settings_json={"mode": "satb_pdf"},
        )
    )
    db_session.commit()

    owner_headers = {"Authorization": f"Bearer {create_access_token(owner.id)}"}
    other_headers = {"Authorization": f"Bearer {create_access_token(other.id)}"}

    # Unauthorized user blocked
    forbid_resp = client.get(f"/api/v1/projects/{project.id}/score/omr-verification", headers=other_headers)
    assert forbid_resp.status_code in (403, 404)

    # Owner gets structural report noting missing source file
    get_resp = client.get(f"/api/v1/projects/{project.id}/score/omr-verification", headers=owner_headers)
    assert get_resp.status_code == 200
    assert get_resp.json()["source_available"] is False

    # Applying selected fix updates MusicXML, ScoreData pitches (65 -> 66 F#4), version, and enables revert
    apply_resp = client.post(
        f"/api/v1/projects/{project.id}/score/omr-apply-fixes",
        json={"finding_ids": ["ai-fix-1"]},
        headers=owner_headers,
    )
    assert apply_resp.status_code == 200, apply_resp.text
    apply_data = apply_resp.json()
    assert apply_data["applied_ids"] == ["ai-fix-1"]
    assert apply_data["score"]["version"] == 2
    assert apply_data["score"]["score_json"]["notes"][0]["pitch_midi"] == 66
    assert "<alter>1</alter>" in apply_data["score"]["musicxml"]

    # Reverting restores F4 (MIDI 65) and original MusicXML cleanly
    revert_resp = client.post(
        f"/api/v1/projects/{project.id}/score/omr-revert",
        headers=owner_headers,
    )
    assert revert_resp.status_code == 200, revert_resp.text
    revert_data = revert_resp.json()
    assert revert_data["version"] == 3
    assert revert_data["score_json"]["notes"][0]["pitch_midi"] == 65


def _make_multipage_test_pdf(pdf_path: Path, page_sizes: list[tuple[int, int]]) -> Path:
    import fitz

    doc = fitz.open()
    try:
        for idx, (w, h) in enumerate(page_sizes, start=1):
            page = doc.new_page(width=w, height=h)
            page.insert_text((40, 60), f"Score Page {idx}", fontsize=20)
        doc.save(str(pdf_path))
    finally:
        doc.close()
    return pdf_path


def test_render_pdf_pages_to_images_multipage_order_and_error_cases(tmp_path: Path):
    import pytest

    from app.notation.omr import OMRError, render_pdf_pages_to_images

    # 1. Valid 3-page PDF renders every page in exact order at verification DPI
    pdf_path = _make_multipage_test_pdf(
        tmp_path / "three_pages.pdf",
        [(300, 400), (400, 500), (350, 450)],
    )
    out_dir = tmp_path / "rendered"
    rendered = render_pdf_pages_to_images(pdf_path, out_dir, dpi=200)
    assert [p.name for p in rendered] == ["page_001.png", "page_002.png", "page_003.png"]
    widths: list[int] = []
    for img_file in rendered:
        with Image.open(img_file) as im:
            widths.append(im.width)
    # 300pt vs 400pt vs 350pt at 200 DPI verifies page order and sufficient resolution
    assert widths[0] < widths[2] < widths[1]
    assert widths[0] >= 800

    # 2. Invalid, empty, and corrupted PDFs raise explicit OMRError codes
    empty_pdf = tmp_path / "empty.pdf"
    empty_pdf.write_bytes(b"")
    with pytest.raises(OMRError) as exc_empty:
        render_pdf_pages_to_images(empty_pdf, tmp_path / "out_empty")
    assert exc_empty.value.code == "EMPTY_PDF"

    not_pdf = tmp_path / "not_a_pdf.pdf"
    not_pdf.write_bytes(b"PNG_NOT_A_PDF_DOCUMENT_AT_ALL_000000")
    with pytest.raises(OMRError) as exc_inv:
        render_pdf_pages_to_images(not_pdf, tmp_path / "out_inv")
    assert exc_inv.value.code == "INVALID_PDF"

    corrupt_pdf = tmp_path / "corrupt.pdf"
    corrupt_pdf.write_bytes(b"%PDF-1.7\n1 0 obj\n<< /Broken /InvalidStream /Root 99 0 R >>\nendobj\n")
    with pytest.raises(OMRError) as exc_corr:
        render_pdf_pages_to_images(corrupt_pdf, tmp_path / "out_corr")
    assert exc_corr.value.code == "CORRUPTED_PDF"

    # Encrypted PDF handling
    import fitz

    enc_pdf = tmp_path / "encrypted.pdf"
    doc = fitz.open()
    try:
        doc.new_page(width=300, height=400)
        doc.save(
            str(enc_pdf),
            encryption=fitz.PDF_ENCRYPT_AES_128,
            owner_pw="owner-secret",
            user_pw="user-secret",
        )
    finally:
        doc.close()

    with pytest.raises(OMRError) as exc_enc:
        render_pdf_pages_to_images(enc_pdf, tmp_path / "out_enc")
    assert exc_enc.value.code == "ENCRYPTED_PDF"


def test_gemini_vision_rejects_partial_page_failure_and_redacts_timeout_errors(tmp_path: Path):
    import httpx

    pdf_path = _make_multipage_test_pdf(
        tmp_path / "partial_fail.pdf",
        [(400, 550), (400, 550), (400, 550)],
    )
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2"><print new-page="yes"/><note><pitch><step>D</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note></measure>
    <measure number="3"><print new-page="yes"/><note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note></measure>
    """
    )

    class _PartialFailClient:
        def __init__(self, **_kwargs):
            self.calls = 0

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            self.calls += 1

            class _Resp:
                def __init__(self, code: int):
                    self.status_code = code

                def json(self):
                    return {"candidates": [{"content": {"parts": [{"text": json.dumps({"page_confidence": 95, "findings": []})}]}}]}

            return _Resp(403 if self.calls == 2 else 200)

    partial_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="test-key-secret-value"),
        http_client_factory=_PartialFailClient,
    )
    assert partial_report.score_status == "ai_failed"
    assert partial_report.ai_verified is False
    assert partial_report.ai_confidence is None
    assert "Page 2" in (partial_report.ai_error or "")

    class _TimeoutClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            raise httpx.ReadTimeout("timed out calling key=test-key-secret-value")

    timeout_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="test-key-secret-value"),
        http_client_factory=_TimeoutClient,
        sleep_fn=lambda _: None,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert timeout_report.score_status == "ai_failed"
    assert timeout_report.ai_verified is False
    assert timeout_report.ai_confidence is None
    assert "test-key-secret-value" not in (timeout_report.ai_error or "")


def test_missing_pymupdf_uses_validated_direct_pdf_fallback_and_enforces_completeness(tmp_path: Path, monkeypatch):
    from app.notation import omr as omr_module

    pdf_path = _make_multipage_test_pdf(tmp_path / "fallback.pdf", [(400, 550), (400, 550)])
    corrupt_pdf = tmp_path / "corrupt_no_fitz.pdf"
    corrupt_pdf.write_bytes(b"%PDF-1.7\nbroken")

    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <print new-page="yes"/>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    def _raise_missing_fitz():
        raise omr_module.OMRError("OMR_DEPENDENCY_MISSING", "PyMuPDF (pymupdf) is required for PDF page rendering.")

    monkeypatch.setattr(omr_module, "_import_fitz", _raise_missing_fitz)

    seen_calls: list[dict] = []

    class _DirectPdfOkClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, _url, headers=None, json=None):
            seen_calls.append(json)

            class _Resp:
                status_code = 200

                def json(self):
                    import json as pyjson

                    payload = {
                        "pages_verified": [1, 2],
                        "page_confidences": [
                            {"page": 1, "confidence": 92},
                            {"page": 2, "confidence": 90},
                        ],
                        "findings": [
                            {
                                "page": 2,
                                "measure": 2,
                                "part_id": "P1",
                                "category": "pitch",
                                "severity": "medium",
                                "description": "Measure 2 on page 2 should be G#4.",
                                "confidence": 91,
                            }
                        ],
                    }
                    return {"candidates": [{"content": {"parts": [{"text": pyjson.dumps(payload)}]}}]}

            return _Resp()

    ok_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="fallback-key", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_DirectPdfOkClient,
    )
    assert len(seen_calls) == 1
    inline = seen_calls[0]["contents"][0]["parts"][1]["inlineData"]
    assert inline["mimeType"] == "application/pdf"
    assert "Page 1 of 2" in seen_calls[0]["contents"][0]["parts"][0]["text"]
    assert "Page 2 of 2" in seen_calls[0]["contents"][0]["parts"][0]["text"]
    assert ok_report.score_status == "verified"
    assert ok_report.ai_verified is True
    assert ok_report.ai_confidence == 91.0
    assert ok_report.findings[0].page == 2

    # Incomplete multi-page response (missing page 2 confirmation) must NOT claim success
    class _PartialDirectPdfClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            class _Resp:
                status_code = 200

                def json(self):
                    import json as pyjson

                    payload = {
                        "pages_verified": [1],
                        "page_confidences": [{"page": 1, "confidence": 96}],
                        "findings": [],
                    }
                    return {"candidates": [{"content": {"parts": [{"text": pyjson.dumps(payload)}]}}]}

            return _Resp()

    incomplete_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="fallback-key", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_PartialDirectPdfClient,
    )
    assert incomplete_report.score_status == "ai_failed"
    assert incomplete_report.ai_verified is False
    assert incomplete_report.ai_confidence is None
    assert "missing pages" in (incomplete_report.ai_error or "")

    # Corrupted PDF fails cleanly without calling Gemini
    gemini_called = False

    class _NeverCalledClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **_kwargs):
            nonlocal gemini_called
            gemini_called = True
            raise AssertionError("Gemini should not be called")

    corrupt_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(corrupt_pdf, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="fallback-key", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_NeverCalledClient,
    )
    assert corrupt_report.score_status == "ai_failed"
    assert corrupt_report.ai_verified is False
    assert gemini_called is False

    # Unsupported model without PyMuPDF fails cleanly without calling Gemini
    unsupported_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="fallback-key", GEMINI_VISION_MODEL="text-embedding-004"),
        http_client_factory=_NeverCalledClient,
    )
    assert unsupported_report.score_status == "ai_failed"
    assert unsupported_report.ai_verified is False
    assert gemini_called is False

    # Oversized PDF (> MAX_DIRECT_PDF_BYTES) fails cleanly without calling Gemini
    from app.notation import omr_verification as ov_mod

    monkeypatch.setattr(ov_mod, "MAX_DIRECT_PDF_BYTES", 64)
    oversized_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(pdf_path, "application/pdf")],
        settings=Settings(GEMINI_API_KEY="fallback-key", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_NeverCalledClient,
    )
    assert oversized_report.score_status == "ai_failed"
    assert oversized_report.ai_verified is False
    assert gemini_called is False


def test_image_based_verification_still_works_and_api_persists_pdf_confidence(client, db_session, tmp_path: Path, monkeypatch):
    from unittest.mock import patch

    import httpx

    from app.core.security import create_access_token, hash_password
    from app.storage.service import storage_service

    # 1. Existing multi-image verification regression check
    img1 = tmp_path / "sheet_p1.png"
    img2 = tmp_path / "sheet_p2.png"
    Image.new("RGB", (500, 700), color="white").save(img1, format="PNG")
    Image.new("RGB", (500, 700), color="white").save(img2, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2"><print new-page="yes"/><note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note></measure>
    """
    )

    class _ImgGeminiClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, *_args, **kwargs):
            parts = kwargs["json"]["contents"][0]["parts"]
            assert parts[1]["inlineData"]["mimeType"] == "image/jpeg"

            class _Resp:
                status_code = 200

                def json(self):
                    return {"candidates": [{"content": {"parts": [{"text": json.dumps({"page_confidence": 94, "findings": []})}]}}]}

            return _Resp()

    img_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img1, "image/png"), (img2, "image/png")],
        settings=Settings(GEMINI_API_KEY="img-key"),
        http_client_factory=_ImgGeminiClient,
    )
    assert img_report.ai_verified is True
    assert img_report.ai_confidence == 94.0

    # 2. Full API endpoint persistence check with multi-page PDF uploaded in storage
    owner = User(
        id="omr-pdf-owner",
        email="omr-pdf-owner@example.com",
        password_hash=hash_password("secret123"),
        display_name="PDF Owner",
    )
    db_session.add(owner)
    db_session.flush()

    project = Project(
        id="proj-omr-pdf-verify",
        user_id=owner.id,
        title="Go Tell It On The Mountain",
        instrument="piano",
        transcription_mode="satb_pdf",
        status="ready",
    )
    db_session.add(project)
    db_session.flush()

    pdf_file = _make_multipage_test_pdf(tmp_path / "go_tell_it.pdf", [(450, 620), (450, 620)])
    pdf_key = storage_service.build_key(owner.id, project.id, "originals", "go_tell_it_on_the_mountain.pdf")
    storage_service.save_bytes(pdf_key, pdf_file.read_bytes(), content_type="application/pdf")

    xml_key = storage_service.build_key(owner.id, project.id, "musicxml", "score.musicxml")
    storage_service.save_bytes(xml_key, xml.encode("utf-8"), content_type="application/vnd.recordare.musicxml+xml")

    asset = MediaAsset(
        project_id=project.id,
        user_id=owner.id,
        asset_type="original",
        storage_path=pdf_key,
        original_filename="go_tell_it_on_the_mountain.pdf",
        mime_type="application/pdf",
        size_bytes=pdf_file.stat().st_size,
    )
    db_session.add(asset)
    db_session.flush()

    db_session.add(
        TranscriptionJob(
            project_id=project.id,
            user_id=owner.id,
            source_asset_id=asset.id,
            status="completed",
            progress=100,
            current_stage="Completed",
            engine="omr",
            settings_json={"mode": "satb_pdf", "source_asset_ids": [asset.id]},
        )
    )
    db_session.add(
        ProjectScore(
            project_id=project.id,
            version=1,
            score_json={
                "title": "Go Tell It On The Mountain",
                "tempo_bpm": 120.0,
                "tempo_estimated": False,
                "time_signature": "4/4",
                "time_signature_estimated": False,
                "key_signature": "C major",
                "key_signature_estimated": False,
                "duration_seconds": 4.0,
                "tracks": [{"index": 0, "name": "Piano", "instrument": "piano", "clef": "treble", "program": 0, "muted": False}],
                "notes": [
                    {"id": "n1", "pitch_midi": 60, "onset_sec": 0.0, "offset_sec": 2.0, "velocity": 80, "track_index": 0},
                    {"id": "n2", "pitch_midi": 64, "onset_sec": 2.0, "offset_sec": 4.0, "velocity": 80, "track_index": 0},
                ],
                "chords": [],
                "analysis": {"mode": "satb_pdf", "is_active": True},
            },
            musicxml_path=xml_key,
            midi_path=None,
        )
    )
    db_session.commit()

    monkeypatch.setenv("GEMINI_API_KEY", "test-api-verify-key")
    from app.core.config import get_settings

    get_settings.cache_clear()
    try:
        headers = {"Authorization": f"Bearer {create_access_token(owner.id)}"}
        with patch.object(httpx, "Client", _ImgGeminiClient):
            res = client.post(
                f"/api/v1/projects/{project.id}/score/omr-verify",
                json={"force": True},
                headers=headers,
            )
        assert res.status_code == 200, res.text
        v_data = res.json()["verification"]
        assert v_data["ai_verified"] is True
        assert v_data["ai_confidence"] == 94.0
        assert v_data["score_status"] == "verified"

        # Verify persistence across subsequent GET /omr-verification
        get_res = client.get(f"/api/v1/projects/{project.id}/score/omr-verification", headers=headers)
        assert get_res.status_code == 200
        assert get_res.json()["verification"]["ai_verified"] is True
        assert get_res.json()["verification"]["ai_confidence"] == 94.0
    finally:
        get_settings.cache_clear()


def test_requirements_and_dockerfile_include_pymupdf():
    backend_dir = Path(__file__).resolve().parents[1]
    reqs = (backend_dir / "requirements.txt").read_text(encoding="utf-8")
    lines = [line.strip() for line in reqs.splitlines() if line.strip() and not line.strip().startswith("#")]
    assert any(line.startswith("pymupdf>=") for line in lines)
    assert not any(line == "fitz" or line.startswith(("fitz==", "fitz>=", "fitz<=")) for line in lines)

    dockerfile = (backend_dir / "Dockerfile").read_text(encoding="utf-8")
    assert "requirements.txt" in dockerfile


def test_gemini_url_builder_api_key_stripping_and_selection_order():
    from app.core.config import DEFAULT_GEMINI_VISION_MODEL
    from app.notation.omr_verification import _select_discovered_gemini_models, build_gemini_url

    assert DEFAULT_GEMINI_VISION_MODEL == "gemini-3.8-flash"
    assert Settings(GEMINI_API_KEY="k").GEMINI_VISION_MODEL == "gemini-3.8-flash"
    assert (
        Settings(GEMINI_API_KEY="k", GEMINI_VISION_MODEL="gemini-2.5-flash").GEMINI_VISION_MODEL
        == "gemini-2.5-flash"
    )

    expected = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent"
    assert build_gemini_url("gemini-3.8-flash") == expected
    assert build_gemini_url("  gemini-3.8-flash \n ") == expected
    assert build_gemini_url("models/gemini-3.8-flash") == expected
    assert build_gemini_url("/models/models/gemini-3.8-flash/") == expected
    assert build_gemini_url("models/gemini-3.8-flash:generateContent") == expected
    assert "/models/models/" not in build_gemini_url("models/gemini-3.8-flash")
    assert build_gemini_url("gemini-3.8-flash:generateContent").count(":generateContent") == 1

    # Priority: gemini-3.8-flash -> compatible Flash models (newest first) -> compatible Pro models (newest first)
    ranked = _select_discovered_gemini_models(
        [
            {"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]},
            {"name": "models/gemini-legacy-text", "supportedGenerationMethods": ["generateText"]},
            {"name": "gemini-2.0-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-3.0-pro", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},  # duplicate
            {"name": "models/gemini-3.8-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-audio-only", "supportedGenerationMethods": ["generateContent"], "inputModalities": ["AUDIO"]},
        ],
        excluded_models={"gemini-old-excluded"},
    )
    assert ranked == [
        "gemini-3.8-flash",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "gemini-3.0-pro",
        "gemini-2.5-pro",
    ]

    # When primary gemini-3.8-flash is excluded, compatible Flash precedes Pro
    fallback_ranked = _select_discovered_gemini_models(
        [
            {"name": "models/gemini-3.8-pro", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-3.8-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-flash-lite", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-3.0-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
        ],
        excluded_models={"gemini-3.8-flash"},
    )
    assert fallback_ranked == [
        "gemini-3.0-flash",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3.8-pro",
    ]


def test_gemini_dynamic_list_models_discovery_recovery_and_diagnostics(tmp_path: Path, caplog):
    import base64
    import logging

    import httpx

    img1 = tmp_path / "p1.png"
    img2 = tmp_path / "p2.png"
    Image.new("RGB", (300, 400), color="white").save(img1, format="PNG")
    Image.new("RGB", (300, 400), color="white").save(img2, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2"><print new-page="yes"/><note><pitch><step>D</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note></measure>
    """
    )

    secret_key = "SUPER-SECRET-KEY-999"
    padded_key = f"  {secret_key}\n "
    p1_b64 = base64.b64encode(img1.read_bytes()).decode("ascii")

    class _MockResp:
        def __init__(self, status_code: int, *, payload: dict | None = None, text: str = ""):
            self.status_code = status_code
            self._payload = payload
            self.text = text

        def json(self):
            if isinstance(self._payload, Exception):
                raise self._payload
            return self._payload if self._payload is not None else {}

    # 1. Primary 404 triggers paginated ListModels GET -> recovers with gemini-2.5-flash, latches for page 2, preserves payload
    post_calls: list[tuple[str, dict, dict]] = []
    get_calls: list[tuple[str, dict]] = []

    class _DiscoveryRecoveryClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, url: str, headers=None):
            get_calls.append((url, dict(headers or {})))
            if "pageToken=page2" in url:
                return _MockResp(
                    200,
                    payload={
                        "models": [
                            {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                            {"name": "gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                        ]
                    },
                )
            return _MockResp(
                200,
                payload={
                    "models": [
                        {"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]},
                        {"name": "gemini-2.0-flash", "supportedGenerationMethods": ["generateContent"]},
                    ],
                    "nextPageToken": "page2",
                },
            )

        def post(self, url: str, headers=None, json=None):
            post_calls.append((url, dict(headers or {}), dict(json or {})))
            if url.endswith("/models/gemini-old-custom:generateContent"):
                return _MockResp(
                    404,
                    payload={
                        "error": {
                            "code": 404,
                            "status": "NOT_FOUND",
                            "message": f"models/gemini-old-custom is not found for API version v1beta; key={secret_key} " + ("z" * 350),
                        }
                    },
                )
            assert url == "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
            return _MockResp(
                200,
                payload={
                    "candidates": [
                        {"content": {"parts": [{"text": '{"page_confidence": 93, "findings": []}'}]}}
                    ]
                },
            )

    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="app.notation.omr_verification"):
        report = verify_omr_with_gemini_vision(
            xml,
            source_files=[(img1, "image/png"), (img2, "image/png")],
            settings=Settings(GEMINI_API_KEY=padded_key, GEMINI_VISION_MODEL="  models/gemini-old-custom  "),
            http_client_factory=_DiscoveryRecoveryClient,
        )

    assert report.ai_verified is True
    assert report.model_used == "gemini-2.5-flash"
    assert len(get_calls) == 2
    assert get_calls[0][0] == "https://generativelanguage.googleapis.com/v1beta/models"
    assert get_calls[0][1]["x-goog-api-key"] == secret_key
    assert [u for u, _, _ in post_calls] == [
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-old-custom:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    ]
    # Stripped API key sent & exact original image, prompt, and generationConfig preserved on retry
    assert all(h["x-goog-api-key"] == secret_key for _, h, _ in post_calls)
    primary_body = post_calls[0][2]
    retry_body = post_calls[1][2]
    assert retry_body["contents"][0]["parts"][0]["text"] == primary_body["contents"][0]["parts"][0]["text"]
    assert retry_body["contents"][0]["parts"][1]["inlineData"] == primary_body["contents"][0]["parts"][1]["inlineData"]
    assert retry_body["generationConfig"] == {
        "temperature": 0.1,
        "responseMimeType": "application/json",
        "thinkingConfig": {"thinkingBudget": 1024},
    }

    warn_logs = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "generateContent" in warn_logs
    assert "gemini-old-custom" in warn_logs
    assert "404" in warn_logs
    assert "/v1beta/models/gemini-old-custom:generateContent" in warn_logs
    assert "..." in warn_logs
    assert secret_key not in warn_logs
    assert p1_b64 not in warn_logs

    # 2. Discovered model returning 404 MUST NOT trigger recursive ListModels discovery
    guard_gets: list[str] = []
    guard_posts: list[str] = []

    class _RecursiveGuardClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, url: str, headers=None):
            guard_gets.append(url)
            return _MockResp(
                200,
                payload={
                    "models": [
                        {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                    ]
                },
            )

        def post(self, url: str, headers=None, json=None):
            guard_posts.append(url)
            return _MockResp(404, payload={"error": {"message": "Not found"}})

    guard_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img1, "image/png")],
        settings=Settings(GEMINI_API_KEY=secret_key, GEMINI_VISION_MODEL="gemini-bad-primary"),
        http_client_factory=_RecursiveGuardClient,
    )
    assert guard_report.score_status == "ai_failed"
    assert len(guard_gets) == 1
    assert len(guard_posts) == 2
    assert "unavailable" in (guard_report.ai_error or "").lower()
    assert "gemini-2.5-flash" in (guard_report.ai_error or "")

    # 3. Empty/no compatible models returns clear error
    class _EmptyDiscoveryClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, *_args, **_kwargs):
            return _MockResp(200, payload={"models": [{"name": "models/embedding-001", "supportedGenerationMethods": ["embedContent"]}]})

        def post(self, *_args, **_kwargs):
            return _MockResp(404, payload={"error": {"message": "Not found"}})

    no_compat_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img1, "image/png")],
        settings=Settings(GEMINI_API_KEY=secret_key, GEMINI_VISION_MODEL="gemini-missing"),
        http_client_factory=_EmptyDiscoveryClient,
    )
    assert no_compat_report.score_status == "ai_failed"
    assert "no compatible generateContent" in (no_compat_report.ai_error or "")

    # 4. ListModels discovery failure preserves primary 404 error without infinite retry
    class _BrokenDiscoveryClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, *_args, **_kwargs):
            return _MockResp(200, payload=ValueError("bad json"))

        def post(self, *_args, **_kwargs):
            return _MockResp(404, payload={"error": {"message": "Primary model missing"}})

    disc_fail_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img1, "image/png")],
        settings=Settings(GEMINI_API_KEY=secret_key, GEMINI_VISION_MODEL="gemini-missing"),
        http_client_factory=_BrokenDiscoveryClient,
    )
    assert disc_fail_report.score_status == "ai_failed"
    assert "Primary model missing" in (disc_fail_report.ai_error or "")
    assert "model discovery request failed" in (disc_fail_report.ai_error or "")

    # 5. Discovered model rejecting Vision request (HTTP 400) reports clear rejection error
    class _RejectedDiscoveredClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, *_args, **_kwargs):
            return _MockResp(200, payload={"models": [{"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]}]})

        def post(self, url: str, **_kwargs):
            if "gemini-missing" in url:
                return _MockResp(404, payload={"error": {"message": "Not found"}})
            return _MockResp(400, payload={"error": {"message": "Image input modality is not enabled for this model."}})

    rej_report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img1, "image/png")],
        settings=Settings(GEMINI_API_KEY=secret_key, GEMINI_VISION_MODEL="gemini-missing"),
        http_client_factory=_RejectedDiscoveredClient,
    )
    assert rej_report.score_status == "ai_failed"
    assert "rejected by discovered Gemini model 'gemini-2.5-flash'" in (rej_report.ai_error or "")

    # 6. Non-404 errors (401, 403, 429, 400, timeout) NEVER trigger ListModels discovery
    def _make_no_discovery_client(spec: int | str, get_tracker: list[str], post_tracker: list[str]):
        class _NoDiscoveryClient:
            def __init__(self, **_kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def get(self, url: str, **_kwargs):
                get_tracker.append(url)
                return _MockResp(200, payload={"models": []})

            def post(self, url: str, **_kwargs):
                post_tracker.append(url)
                if spec == "timeout":
                    raise httpx.ReadTimeout("timed out")
                return _MockResp(
                    int(spec),
                    payload={"error": {"message": f"Google error {spec} with key={secret_key}"}},
                )

        return _NoDiscoveryClient

    for err_spec in (401, 403, 429, 400):
        gets: list[str] = []
        posts: list[str] = []
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.notation.omr_verification"):
            err_report = verify_omr_with_gemini_vision(
                xml,
                source_files=[(img1, "image/png")],
                settings=Settings(GEMINI_API_KEY=secret_key, GEMINI_VISION_MODEL="gemini-2.5-flash"),
                http_client_factory=_make_no_discovery_client(err_spec, gets, posts),
                sleep_fn=lambda _: None,
                jitter_fn=lambda _a, _b: 0.0,
            )

        assert err_report.score_status == "ai_failed"
        assert gets == []
        # Permanent/client errors do 1 attempt; 429 respects bounded retries without ListModels cycling
        assert len(posts) == (3 if err_spec == 429 else 1)
        if err_spec == 400:
            err_logs = "\n".join(rec.getMessage() for rec in caplog.records)
            assert "generateContent" in err_logs
            assert "400" in err_logs
            assert "/v1beta/models/gemini-2.5-flash:generateContent" in err_logs
            assert "Google error 400" in err_logs
            assert secret_key not in err_logs


def test_gemini_3_generation_config_compatibility(tmp_path: Path):
    from app.notation.omr_verification import (
        build_gemini_generation_config,
        normalize_gemini_thinking_level,
    )

    # 1. Supported thinkingLevel values + rejection of MINIMAL & invalid settings
    assert normalize_gemini_thinking_level(None) == "LOW"
    assert normalize_gemini_thinking_level("low") == "LOW"
    assert normalize_gemini_thinking_level("medium") == "MEDIUM"
    assert normalize_gemini_thinking_level("HIGH") == "HIGH"
    assert normalize_gemini_thinking_level("MINIMAL") == "LOW"
    assert normalize_gemini_thinking_level("unsupported") == "LOW"

    cfg_3 = build_gemini_generation_config("gemini-3.8-flash", thinking_level="MINIMAL")
    assert cfg_3 == {
        "responseMimeType": "application/json",
        "thinkingConfig": {"thinkingLevel": "LOW"},
    }
    for forbidden in ("temperature", "topP", "topK", "candidateCount", "frequencyPenalty", "presencePenalty", "thinkingBudget"):
        assert forbidden not in cfg_3

    cfg_3_med = build_gemini_generation_config("gemini-3.8-flash", thinking_level="MEDIUM")
    assert cfg_3_med["thinkingConfig"]["thinkingLevel"] == "MEDIUM"

    # 2. Live request with default Gemini 3.8 Flash sends thinkingConfig & preserves original image/prompt
    img = tmp_path / "page1.png"
    Image.new("RGB", (200, 300), color="white").save(img, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    captured_bodies: list[dict] = []
    captured_urls: list[str] = []

    class _Gemini3Client:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url: str, headers=None, json=None):
            captured_urls.append(url)
            captured_bodies.append(dict(json or {}))

            class _R:
                status_code = 200

                def json(self):
                    return {"candidates": [{"content": {"parts": [{"text": '{"page_confidence": 96, "findings": []}'}]}}]}

            return _R()

    report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="k-38", GEMINI_THINKING_LEVEL="HIGH"),
        http_client_factory=_Gemini3Client,
    )
    assert report.ai_verified is True
    assert report.model_used == "gemini-3.8-flash"
    assert captured_urls == ["https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent"]
    sent_gen_cfg = captured_bodies[0]["generationConfig"]
    assert sent_gen_cfg == {"responseMimeType": "application/json", "thinkingConfig": {"thinkingLevel": "HIGH"}}
    assert captured_bodies[0]["contents"][0]["parts"][1]["inlineData"]["mimeType"] == "image/jpeg"


def test_gemini_transient_retries_backoff_retry_after_and_cross_model_fallback(tmp_path: Path):
    img = tmp_path / "p1.png"
    Image.new("RGB", (250, 350), color="white").save(img, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    class _Resp:
        def __init__(self, status_code: int, *, payload: dict | None = None, headers: dict | None = None):
            self.status_code = status_code
            self._payload = payload or {}
            self.headers = headers or {}
            self.text = json.dumps(self._payload)

        def json(self):
            return self._payload

    # 1. 503 x2 -> 200 on attempt 3 succeeds on primary gemini-3.8-flash with ~1.5s & ~3.5s backoff
    waits: list[float] = []
    urls_1: list[str] = []

    class _RecoverOnRetryClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url: str, **_kwargs):
            urls_1.append(url)
            if len(urls_1) <= 2:
                return _Resp(503, payload={"error": {"message": "Model overloaded"}})
            return _Resp(200, payload={"candidates": [{"content": {"parts": [{"text": '{"page_confidence": 95, "findings": []}'}]}}]})

    rep1 = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-retry"),
        http_client_factory=_RecoverOnRetryClient,
        sleep_fn=waits.append,
        jitter_fn=lambda _a, _b: 0.25,
    )
    assert rep1.ai_verified is True
    assert rep1.model_used == "gemini-3.8-flash"
    assert len(urls_1) == 3
    assert waits == [1.75, 3.75]

    # 2. Primary gemini-3.8-flash exhausts 3 attempts on 503 -> ListModels -> modality 400 on first candidate -> succeeds on Flash fallback
    waits_2: list[float] = []
    posts_2: list[tuple[str, dict]] = []
    gets_2: list[str] = []

    class _FallbackAfter503Client:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, url: str, **_kwargs):
            gets_2.append(url)
            return _Resp(
                200,
                payload={
                    "models": [
                        {"name": "models/gemini-3.8-flash", "supportedGenerationMethods": ["generateContent"]},  # already exhausted
                        {"name": "models/gemini-3.0-flash", "supportedGenerationMethods": ["generateContent"]},
                        {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                        {"name": "models/gemini-2.5-pro", "supportedGenerationMethods": ["generateContent"]},
                    ]
                },
            )

        def post(self, url: str, headers=None, json=None):
            posts_2.append((url, dict(json or {})))
            if "/models/gemini-3.8-flash:generateContent" in url:
                return _Resp(503, payload={"error": {"message": "gemini-3.8-flash overloaded"}})
            if "/models/gemini-3.0-flash:generateContent" in url:
                return _Resp(400, payload={"error": {"message": "Image input modality is not enabled for gemini-3.0-flash"}})
            assert "/models/gemini-2.5-flash:generateContent" in url
            return _Resp(200, payload={"candidates": [{"content": {"parts": [{"text": '{"page_confidence": 92, "findings": []}'}]}}]})

    rep2 = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-fb"),
        http_client_factory=_FallbackAfter503Client,
        sleep_fn=waits_2.append,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert rep2.ai_verified is True
    assert rep2.model_used == "gemini-2.5-flash"
    assert gets_2 == ["https://generativelanguage.googleapis.com/v1beta/models"]
    assert [u for u, _ in posts_2] == [
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.0-flash:generateContent",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    ]
    assert waits_2 == [1.5, 3.5]
    # Contents preserved identically across retries and model switches; generationConfig adapted for 2.5
    assert posts_2[0][1]["contents"] == posts_2[-1][1]["contents"]
    assert posts_2[0][1]["generationConfig"] == {
        "responseMimeType": "application/json",
        "thinkingConfig": {"thinkingLevel": "LOW"},
    }
    assert posts_2[-1][1]["generationConfig"] == {
        "temperature": 0.1,
        "responseMimeType": "application/json",
        "thinkingConfig": {"thinkingBudget": 1024},
    }

    # 3. 500/502/504 bounded retries + exhausted fallback produces concise actionable error
    def _make_all_fail_transient_client(code: int, urls_out: list[str]):
        class _AllFailTransientClient:
            def __init__(self, **_kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

            def get(self, *_args, **_kwargs):
                return _Resp(200, payload={"models": [{"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]}]})

            def post(self, url: str, **_kwargs):
                urls_out.append(url)
                return _Resp(code, payload={"error": {"message": f"Backend error {code}"}})

        return _AllFailTransientClient

    for transient_code in (500, 502, 503, 504):
        attempts_t: list[str] = []
        rep_t = verify_omr_with_gemini_vision(
            xml,
            source_files=[(img, "image/png")],
            settings=Settings(GEMINI_API_KEY="key-t"),
            http_client_factory=_make_all_fail_transient_client(transient_code, attempts_t),
            sleep_fn=lambda _: None,
            jitter_fn=lambda _a, _b: 0.0,
        )
        assert rep_t.score_status == "ai_failed"
        assert len(attempts_t) == 6  # 3 on gemini-3.8-flash + 3 on gemini-2.5-flash
        err_msg = rep_t.ai_error or ""
        assert "gemini-3.8-flash" in err_msg
        assert f"HTTP {transient_code}" in err_msg
        assert "3 attempt(s)" in err_msg
        assert "fallback models also unavailable" in err_msg

    # 4. 429 respects Retry-After header (capped by max_wait_seconds) and stops without cycling models
    waits_429: list[float] = []
    posts_429: list[str] = []
    gets_429: list[str] = []

    class _Quota429Client:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, url: str, **_kwargs):
            gets_429.append(url)
            return _Resp(200, payload={"models": []})

        def post(self, url: str, **_kwargs):
            posts_429.append(url)
            return _Resp(
                429,
                payload={"error": {"status": "RESOURCE_EXHAUSTED", "message": "Quota exceeded for project."}},
                headers={"Retry-After": "9" if len(posts_429) == 1 else "60"},
            )

    rep_429 = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-q", GEMINI_RETRY_MAX_WAIT_SECONDS=12.0),
        http_client_factory=_Quota429Client,
        sleep_fn=waits_429.append,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert rep_429.score_status == "ai_failed"
    assert gets_429 == []
    assert len(posts_429) == 3
    assert waits_429 == [9.0, 12.0]  # Retry-After honored & capped at max_wait_seconds
    assert "429" in (rep_429.ai_error or "")
    assert "fallback=not attempted" in (rep_429.ai_error or "")


def test_gemini_httpx_timeout_config_and_timeout_retry_fallback(tmp_path: Path):
    import httpx

    from app.notation.omr_verification import build_gemini_http_timeout

    # 1. Default explicit httpx.Timeout configuration
    timeout_cfg = build_gemini_http_timeout(Settings())
    assert isinstance(timeout_cfg, httpx.Timeout)
    assert timeout_cfg.connect == 10.0
    assert timeout_cfg.read == 90.0
    assert timeout_cfg.write == 30.0
    assert timeout_cfg.pool == 10.0

    img = tmp_path / "score.png"
    Image.new("RGB", (300, 400), color="white").save(img, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    # 2. ReadTimeout x2 -> 200 recovers on primary without duplicate findings, passing explicit httpx.Timeout
    seen_timeouts: list[httpx.Timeout] = []
    waits_rt: list[float] = []
    attempts_rt = 0

    class _ReadTimeoutRecoverClient:
        def __init__(self, **kwargs):
            seen_timeouts.append(kwargs["timeout"])

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url: str, **_kwargs):
            nonlocal attempts_rt
            attempts_rt += 1
            if attempts_rt <= 2:
                raise httpx.ReadTimeout("The read operation timed out")

            class _Ok:
                status_code = 200

                def json(self):
                    return {
                        "candidates": [
                            {
                                "content": {
                                    "parts": [
                                        {
                                            "text": json.dumps(
                                                {
                                                    "page_confidence": 95,
                                                    "findings": [
                                                        {
                                                            "measure": 1,
                                                            "part_id": "P1",
                                                            "category": "accidental",
                                                            "severity": "medium",
                                                            "description": "Sharp missing on C4",
                                                            "confidence": 95,
                                                            "proposed_fix": {
                                                                "action": "set_accidental",
                                                                "part_id": "P1",
                                                                "measure": 1,
                                                                "note_index": 0,
                                                                "alter": 1,
                                                            },
                                                        }
                                                    ],
                                                }
                                            )
                                        }
                                    ]
                                }
                            }
                        ]
                    }

            return _Ok()

    rep_rt = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-rt"),
        http_client_factory=_ReadTimeoutRecoverClient,
        sleep_fn=waits_rt.append,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert rep_rt.ai_verified is True
    assert rep_rt.model_used == "gemini-3.8-flash"
    assert attempts_rt == 3
    assert waits_rt == [1.5, 3.5]
    assert len(rep_rt.findings) == 1
    assert isinstance(seen_timeouts[0], httpx.Timeout)
    assert seen_timeouts[0].read == 90.0
    assert seen_timeouts[0].connect == 10.0
    assert seen_timeouts[0].write == 30.0
    assert seen_timeouts[0].pool == 10.0

    # 3. ConnectTimeout exhausting primary -> ListModels -> recovers on gemini-2.5-flash with thinkingBudget=1024
    fb_posts: list[tuple[str, dict]] = []

    class _TimeoutFallbackClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def get(self, *_args, **_kwargs):
            class _ListOk:
                status_code = 200

                def json(self):
                    return {
                        "models": [
                            {"name": "models/gemini-2.5-flash", "supportedGenerationMethods": ["generateContent"]},
                        ]
                    }

            return _ListOk()

        def post(self, url: str, headers=None, json=None):
            fb_posts.append((url, dict(json or {})))
            if "gemini-3.8-flash" in url:
                raise httpx.ConnectTimeout("The connect operation timed out")

            class _Ok2:
                status_code = 200

                def json(self):
                    return {"candidates": [{"content": {"parts": [{"text": '{"page_confidence": 91, "findings": []}'}]}}]}

            return _Ok2()

    rep_fb = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-ct"),
        http_client_factory=_TimeoutFallbackClient,
        sleep_fn=lambda _: None,
        jitter_fn=lambda _a, _b: 0.0,
    )
    assert rep_fb.ai_verified is True
    assert rep_fb.model_used == "gemini-2.5-flash"
    assert len(fb_posts) == 4  # 3 timeouts on primary + 1 success on fallback
    assert fb_posts[-1][1]["generationConfig"]["thinkingConfig"] == {"thinkingBudget": 1024}


def test_gemini_25_thinking_budget_and_rejection_recovery(tmp_path: Path):
    from app.notation.omr_verification import build_gemini_generation_config

    cfg_25_flash = build_gemini_generation_config("gemini-2.5-flash", thinking_budget=1024)
    assert cfg_25_flash == {
        "temperature": 0.1,
        "responseMimeType": "application/json",
        "thinkingConfig": {"thinkingBudget": 1024},
    }
    cfg_25_pro = build_gemini_generation_config("gemini-2.5-pro", thinking_budget=1024)
    assert cfg_25_pro["thinkingConfig"] == {"thinkingBudget": 1024}

    # Older models do NOT receive thinkingConfig blindly
    assert build_gemini_generation_config("gemini-2.0-flash") == {
        "temperature": 0.1,
        "responseMimeType": "application/json",
    }
    assert build_gemini_generation_config("gemini-1.5-pro") == {
        "temperature": 0.1,
        "responseMimeType": "application/json",
    }

    # If a model explicitly rejects thinkingConfig (HTTP 400), retry once WITHOUT repeating the invalid payload
    img = tmp_path / "s.png"
    Image.new("RGB", (200, 300), color="white").save(img, format="PNG")
    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    seen_gen_cfgs: list[dict] = []

    class _ThinkingRejectRecoverClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url: str, headers=None, json=None):
            gen_cfg = dict((json or {}).get("generationConfig") or {})
            seen_gen_cfgs.append(gen_cfg)
            if "thinkingConfig" in gen_cfg:
                class _Bad400:
                    status_code = 400
                    text = ""

                    def json(self):
                        return {"error": {"message": "Unknown name \"thinkingBudget\" at 'generation_config.thinking_config'"}}

                return _Bad400()

            class _Ok200:
                status_code = 200

                def json(self):
                    return {"candidates": [{"content": {"parts": [{"text": '{"page_confidence": 92, "findings": []}'}]}}]}

            return _Ok200()

    rep = verify_omr_with_gemini_vision(
        xml,
        source_files=[(img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-tb", GEMINI_VISION_MODEL="gemini-2.5-flash"),
        http_client_factory=_ThinkingRejectRecoverClient,
    )
    assert rep.ai_verified is True
    assert len(seen_gen_cfgs) == 2
    assert "thinkingConfig" in seen_gen_cfgs[0]
    assert "thinkingConfig" not in seen_gen_cfgs[1]


def test_gemini_verification_jpeg_derivative_original_preservation_and_highres_fallback(tmp_path: Path):
    import base64
    import io

    # High-res 3000x2000 uploaded PNG must remain bit-for-bit untouched while sending 1600px JPEG q=88 -> 2400px fallback
    orig_img = tmp_path / "sheet_hires.png"
    Image.new("RGBA", (3000, 2000), color=(255, 255, 255, 255)).save(orig_img, format="PNG")
    orig_bytes = orig_img.read_bytes()

    xml = _sample_musicxml(
        """
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    """
    )

    received_images: list[tuple[str, tuple[int, int], bytes]] = []

    class _HighResFallbackClient:
        def __init__(self, **_kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def post(self, url: str, **_kwargs):
            req_body = _kwargs["json"]
            inline = req_body["contents"][0]["parts"][1]["inlineData"]
            raw = base64.b64decode(inline["data"])
            with Image.open(io.BytesIO(raw)) as sent_im:
                dims = sent_im.size
                fmt = sent_im.format
            assert fmt == "JPEG"
            assert raw[:2] == b"\xff\xd8"
            received_images.append((inline["mimeType"], dims, raw))

            call_idx = len(received_images)

            class _Resp:
                status_code = 200

                def json(self):
                    if call_idx == 1:
                        payload = {
                            "page_confidence": 58,
                            "findings": [
                                {
                                    "measure": 1,
                                    "part_id": "P1",
                                    "category": "accidental",
                                    "severity": "medium",
                                    "uncertain": True,
                                    "description": "Accidental blurry at 1600px derivative.",
                                    "confidence": 58,
                                    "proposed_fix": None,
                                }
                            ],
                        }
                    else:
                        payload = {
                            "page_confidence": 96,
                            "findings": [
                                {
                                    "measure": 1,
                                    "part_id": "P1",
                                    "category": "accidental",
                                    "severity": "medium",
                                    "uncertain": False,
                                    "description": "F4 should be F#4.",
                                    "confidence": 96,
                                    "proposed_fix": {
                                        "action": "set_accidental",
                                        "part_id": "P1",
                                        "measure": 1,
                                        "note_index": 0,
                                        "alter": 1,
                                    },
                                }
                            ],
                        }
                    return {"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]}

            return _Resp()

    report = verify_omr_with_gemini_vision(
        xml,
        source_files=[(orig_img, "image/png")],
        settings=Settings(GEMINI_API_KEY="key-img"),
        http_client_factory=_HighResFallbackClient,
    )

    # Original file is completely untouched
    assert orig_img.read_bytes() == orig_bytes
    assert len(received_images) == 2
    assert received_images[0][0] == "image/jpeg"
    assert received_images[0][1] == (1600, 1067)
    assert received_images[1][0] == "image/jpeg"
    assert received_images[1][1] == (2400, 1600)
    assert report.ai_verified is True
    assert report.ai_confidence == 96.0
    assert len(report.findings) == 1
    assert report.findings[0].status == "confirmed"
    assert report.findings[0].proposed_fix is not None


def test_gemini_config_exports_and_startup_imports():
    import importlib

    config = importlib.import_module("app.core.config")
    omr_verification = importlib.import_module("app.notation.omr_verification")
    main_mod = importlib.import_module("app.main")
    worker_agent = importlib.import_module("app.worker_agent")
    worker_controller = importlib.import_module("app.worker_controller")

    assert config.DEFAULT_GEMINI_VISION_MODEL == "gemini-3.8-flash"
    assert config.DEFAULT_GEMINI_THINKING_LEVEL == "LOW"
    assert config.SUPPORTED_GEMINI_3_THINKING_LEVELS == ("LOW", "MEDIUM", "HIGH")
    assert config.DEFAULT_GEMINI_25_THINKING_BUDGET == 1024
    assert config.DEFAULT_GEMINI_CONNECT_TIMEOUT_SECONDS == 10.0
    assert config.DEFAULT_GEMINI_READ_TIMEOUT_SECONDS == 90.0
    assert config.DEFAULT_GEMINI_WRITE_TIMEOUT_SECONDS == 30.0
    assert config.DEFAULT_GEMINI_POOL_TIMEOUT_SECONDS == 10.0

    fields = config.Settings.model_fields
    assert fields["GEMINI_VISION_MODEL"].default == config.DEFAULT_GEMINI_VISION_MODEL
    assert fields["GEMINI_THINKING_LEVEL"].default == config.DEFAULT_GEMINI_THINKING_LEVEL
    assert fields["GEMINI_25_THINKING_BUDGET"].default == config.DEFAULT_GEMINI_25_THINKING_BUDGET
    assert fields["GEMINI_API_TIMEOUT_SECONDS"].default == config.DEFAULT_GEMINI_READ_TIMEOUT_SECONDS
    assert fields["GEMINI_MAX_RETRIES"].default == 2
    assert fields["GEMINI_RETRY_MAX_WAIT_SECONDS"].default == 15.0
    assert fields["GEMINI_RETRY_JITTER_MAX_SECONDS"].default == 0.5

    assert worker_agent._omr_verification is omr_verification
    assert hasattr(main_mod, "app")
    assert hasattr(worker_controller, "main") or worker_controller is not None
