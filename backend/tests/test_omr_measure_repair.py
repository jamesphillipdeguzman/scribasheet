"""Tests for voice-aware OMR rhythm checks, Gemini Vision measure repair validation, and R2 persistence."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
from unittest.mock import MagicMock, patch

from botocore.exceptions import ClientError

from app.core.config import Settings, get_settings
from app.core.security import create_access_token, hash_password
from app.models import MediaAsset, Project, ProjectScore, TranscriptionJob, User
from app.notation.omr_verification import (
    evaluate_omr_structure,
    validate_measure_patch,
    verify_omr_with_gemini_vision,
)
from app.storage.service import storage_service


def _build_16_bar_score_with_overflows() -> str:
    """Build a 16-bar 4/4 score with manual Measure 1, pickup Measure 0, multi-voice Measure 2, and overflows in 9, 13, 14, 15."""
    measures: list[str] = []

    # Measure 0: Pickup (1 beat = 12 divisions at divisions=12)
    measures.append(
        """
    <measure number="0" implicit="yes">
      <attributes>
        <divisions>12</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>12</duration><voice>1</voice><type>quarter</type>
        <lyric number="1"><syllabic>single</syllabic><text>Go</text></lyric>
      </note>
    </measure>"""
    )

    # Measure 1: Manual edit we must preserve verbatim
    measures.append(
        """
    <measure number="1">
      <harmony><root><root-step>G</root-step></root><kind>major</kind></harmony>
      <note>
        <pitch><step>B</step><octave>4</octave></pitch>
        <duration>48</duration><voice>1</voice><type>whole</type>
        <lyric number="1"><syllabic>single</syllabic><text>ManualEditKept</text></lyric>
      </note>
    </measure>"""
    )

    # Measure 2: Independent simultaneous voices (Voice 1 = 4 beats + backup + Voice 2 = 4 beats)
    measures.append(
        """
    <measure number="2">
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>24</duration><voice>1</voice><type>half</type></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>24</duration><voice>1</voice><type>half</type></note>
      <backup><duration>48</duration></backup>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>48</duration><voice>2</voice><type>whole</type></note>
    </measure>"""
    )

    # Measures 3..15 (flagged 9, 13, 14, 15 overflow 5.00 vs 4.00 beats)
    for m_num in range(3, 16):
        if m_num in (9, 13, 14, 15):
            measures.append(
                f"""
    <measure number="{m_num}">
      <harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
      <harmony><root><root-step>G</root-step></root><kind>dominant</kind></harmony>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>12</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>12</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>12</duration><voice>1</voice><type>quarter</type></note>
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>24</duration><voice>1</voice><type>half</type></note>
    </measure>"""
            )
        else:
            measures.append(
                f"""
    <measure number="{m_num}">
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type></note>
    </measure>"""
            )

    # Measure 16: Incomplete final measure (3 beats = 36 ticks -> valid closing bar)
    measures.append(
        """
    <measure number="16">
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>36</duration><voice>1</voice><type>half</type><dot/></note>
    </measure>"""
    )

    return f"""<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Go Tell It On The Mountain</work-title></work>
  <part-list><score-part id="P1"><part-name>Vocal</part-name></score-part></part-list>
  <part id="P1">
    {''.join(measures)}
  </part>
</score-partwise>"""


def _repaired_quarter_triplet_measure(m_num: int) -> str:
    """Measure with 3:2 quarter-note triplet (8+8+8=24 ticks) + half note (24 ticks) = 48 ticks = 4.00 beats, chords & lyrics."""
    return f"""<measure number="{m_num}">
  <harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
  <note>
    <pitch><step>E</step><octave>5</octave></pitch>
    <duration>8</duration><voice>1</voice><type>quarter</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <notations><tuplet type="start"/></notations>
    <lyric number="1"><syllabic>begin</syllabic><text>ev</text></lyric>
  </note>
  <note>
    <pitch><step>D</step><octave>5</octave></pitch>
    <duration>8</duration><voice>1</voice><type>quarter</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <lyric number="1"><syllabic>middle</syllabic><text>ery</text></lyric>
  </note>
  <note>
    <pitch><step>C</step><octave>5</octave></pitch>
    <duration>8</duration><voice>1</voice><type>quarter</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <notations><tuplet type="stop"/></notations>
    <lyric number="1"><syllabic>end</syllabic><text>where</text></lyric>
  </note>
  <harmony><root><root-step>G</root-step></root><kind>dominant</kind></harmony>
  <note>
    <pitch><step>A</step><octave>4</octave></pitch>
    <duration>24</duration><voice>1</voice><type>half</type>
    <lyric number="1"><syllabic>single</syllabic><text>now</text></lyric>
  </note>
</measure>"""


def _repaired_eighth_triplet_measure(m_num: int) -> str:
    """Measure with 3:2 eighth-note triplet (4+4+4=12 ticks) + dotted half (36 ticks) = 48 ticks = 4.00 beats."""
    return f"""<measure number="{m_num}">
  <harmony><root><root-step>F</root-step></root><kind>major</kind></harmony>
  <note>
    <pitch><step>C</step><octave>5</octave></pitch>
    <duration>4</duration><voice>1</voice><type>eighth</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <notations><tuplet type="start"/></notations>
  </note>
  <note>
    <pitch><step>D</step><octave>5</octave></pitch>
    <duration>4</duration><voice>1</voice><type>eighth</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
  </note>
  <note>
    <pitch><step>E</step><octave>5</octave></pitch>
    <duration>4</duration><voice>1</voice><type>eighth</type>
    <time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>
    <notations><tuplet type="stop"/></notations>
  </note>
  <note><pitch><step>G</step><octave>4</octave></pitch><duration>36</duration><voice>1</voice><type>half</type><dot/></note>
</measure>"""


def test_structural_validator_flags_measures_9_13_14_15_while_respecting_voices_pickup_and_incomplete_bar():
    xml = _build_16_bar_score_with_overflows()
    report = evaluate_omr_structure(xml)
    assert report.flagged_measures == [9, 13, 14, 15]
    overflow_measures = sorted(f.measure for f in report.findings if f.category == "rhythm_overflow")
    assert overflow_measures == [9, 13, 14, 15]
    # Measure 0 (pickup), Measure 2 (2 independent voices), Measure 16 (incomplete final bar) must pass cleanly
    assert 0 not in report.flagged_measures
    assert 2 not in report.flagged_measures
    assert 16 not in report.flagged_measures


def test_validate_measure_patch_rejects_malformed_bad_tuplet_overlapping_chords_and_bad_lyrics():
    xml = _build_16_bar_score_with_overflows()

    # Valid quarter-note triplet patch & eighth-note triplet patch succeed
    ok_q, reasons_q, _ = validate_measure_patch(
        xml, part_id="P1", measure_number=9, proposed_measure_xml=_repaired_quarter_triplet_measure(9)
    )
    assert ok_q is True and reasons_q == []

    ok_e, reasons_e, _ = validate_measure_patch(
        xml, part_id="P1", measure_number=13, proposed_measure_xml=_repaired_eighth_triplet_measure(13)
    )
    assert ok_e is True and reasons_e == []

    # 1. Malformed XML
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml="<measure number='9'><broken")
    assert ok is False and any("malformed" in r.lower() for r in reasons)

    # 2. Wrong measure number
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml=_repaired_quarter_triplet_measure(10))
    assert ok is False and any("does not match target measure 9" in r for r in reasons)

    # 3. Invalid unscaled triplet durations (12 ticks instead of 8 -> 5 beats overflow)
    bad_tuplet = _repaired_quarter_triplet_measure(9).replace("<duration>8</duration>", "<duration>12</duration>")
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml=bad_tuplet)
    assert ok is False and any("tuplet duration" in r.lower() or "overflow" in r.lower() for r in reasons)

    # 4. Overlapping <harmony> chords at exact same beat position
    overlapping_chords = """<measure number="9">
      <harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
      <harmony><root><root-step>G</root-step></root><kind>dominant</kind></harmony>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type></note>
    </measure>"""
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml=overlapping_chords)
    assert ok is False and any("overlapping <harmony>" in r for r in reasons)

    # 5. Lyric attached to rest rejected
    lyric_on_rest = """<measure number="9">
      <note><rest/><duration>48</duration><voice>1</voice><type>whole</type><lyric number="1"><syllabic>single</syllabic><text>Bad</text></lyric></note>
    </measure>"""
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml=lyric_on_rest)
    assert ok is False and any("rest" in r.lower() for r in reasons)

    # 6. Orphan 'end' lyric syllable without prior 'begin' rejected
    bad_syllabic = """<measure number="9">
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>48</duration><voice>1</voice><type>whole</type>
        <lyric number="1"><syllabic>end</syllabic><text>orphan</text></lyric>
      </note>
    </measure>"""
    ok, reasons, _ = validate_measure_patch(xml, part_id="P1", measure_number=9, proposed_measure_xml=bad_syllabic)
    assert ok is False and any("orphan" in r.lower() for r in reasons)


def test_ai_vision_verify_and_apply_repairs_end_to_end_with_r2_undo_preservation_and_idempotency(client, db_session, tmp_path: Path):
    from PIL import Image

    xml = _build_16_bar_score_with_overflows()
    img_path = tmp_path / "score_page1.png"
    Image.new("RGB", (600, 800), color="white").save(img_path, format="PNG")

    owner = User(
        id="repair-owner-1",
        email="repair-owner@example.com",
        password_hash=hash_password("secret123"),
        display_name="Repair Tester",
    )
    db_session.add(owner)
    db_session.flush()

    project = Project(
        id="proj-omr-repair",
        user_id=owner.id,
        title="Go Tell It On The Mountain",
        instrument="vocals",
        transcription_mode="satb_pdf",
        status="ready",
    )
    db_session.add(project)
    db_session.flush()

    # Configure mocked R2 bucket
    prev_backend = os.environ.get("STORAGE_BACKEND")
    prev_ep = os.environ.get("S3_ENDPOINT_URL")
    prev_b = os.environ.get("S3_BUCKET_NAME")
    prev_ak = os.environ.get("S3_ACCESS_KEY_ID")
    prev_sk = os.environ.get("S3_SECRET_ACCESS_KEY")
    prev_gem = os.environ.get("GEMINI_API_KEY")

    os.environ["STORAGE_BACKEND"] = "s3"
    os.environ["S3_ENDPOINT_URL"] = "https://mock-r2.example.com"
    os.environ["S3_BUCKET_NAME"] = "scribasheet-private"
    os.environ["S3_ACCESS_KEY_ID"] = "ak"
    os.environ["S3_SECRET_ACCESS_KEY"] = "sk"
    os.environ["GEMINI_API_KEY"] = "test-repair-key"
    get_settings.cache_clear()

    r2_store: dict[str, tuple[bytes, str]] = {}
    fail_put = {"active": False}
    mock_s3 = MagicMock()

    def _head(Bucket: str, Key: str):
        if Key not in r2_store:
            raise ClientError({"Error": {"Code": "404"}, "ResponseMetadata": {"HTTPStatusCode": 404}}, "HeadObject")
        return {"ContentLength": len(r2_store[Key][0]), "ContentType": r2_store[Key][1]}

    def _get(Bucket: str, Key: str):
        if Key not in r2_store:
            raise ClientError({"Error": {"Code": "NoSuchKey"}, "ResponseMetadata": {"HTTPStatusCode": 404}}, "GetObject")
        return {"Body": io.BytesIO(r2_store[Key][0])}

    def _put(Bucket: str, Key: str, Body: bytes, ContentType: str = "application/octet-stream"):
        if fail_put["active"]:
            raise RuntimeError("Simulated R2 put failure")
        r2_store[Key] = (bytes(Body), ContentType)

    mock_s3.head_object.side_effect = _head
    mock_s3.get_object.side_effect = _get
    mock_s3.put_object.side_effect = _put
    mock_s3.delete_object.side_effect = lambda Bucket, Key: r2_store.pop(Key, None)

    try:
        with patch.object(storage_service, "_s3_client", return_value=mock_s3):
            img_key = storage_service.build_key(owner.id, project.id, "originals", "page1.png")
            storage_service.save_bytes(img_key, img_path.read_bytes(), content_type="image/png")

            xml_key = storage_service.build_key(owner.id, project.id, "musicxml", "score.musicxml")
            storage_service.save_bytes(xml_key, xml.encode("utf-8"), content_type="application/vnd.recordare.musicxml+xml")

            asset = MediaAsset(
                project_id=project.id,
                user_id=owner.id,
                asset_type="original",
                storage_path=img_key,
                original_filename="page1.png",
                mime_type="image/png",
                size_bytes=img_path.stat().st_size,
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
            score_row = ProjectScore(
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
                    "duration_seconds": 16.0,
                    "tracks": [{"index": 0, "name": "Vocal", "instrument": "vocals", "clef": "treble", "program": 0, "muted": False}],
                    "notes": [{"id": "n1", "pitch_midi": 67, "onset_sec": 0.0, "offset_sec": 0.5, "velocity": 80, "track_index": 0}],
                    "chords": [],
                    "analysis": {"mode": "satb_pdf", "is_active": True},
                },
                musicxml_path=xml_key,
                midi_path=None,
            )
            db_session.add(score_row)
            db_session.commit()

            seen_prompts: list[str] = []

            class _RepairGeminiClient:
                def __init__(self, **_kwargs):
                    pass

                def __enter__(self):
                    return self

                def __exit__(self, *_args):
                    return False

                def post(self, *_args, **kwargs):
                    prompt_txt = kwargs["json"]["contents"][0]["parts"][0]["text"]
                    seen_prompts.append(prompt_txt)

                    class _Resp:
                        status_code = 200

                        def json(self):
                            payload = {
                                "page_confidence": 94,
                                "findings": [
                                    {
                                        "measure": 9,
                                        "part_id": "P1",
                                        "category": "rhythm_overflow",
                                        "severity": "high",
                                        "description": "Measure 9 uses a quarter-note triplet on beats 1-2.",
                                        "confidence": 96,
                                        "proposed_fix": {
                                            "action": "replace_measure",
                                            "part_id": "P1",
                                            "measure": 9,
                                            "change_summary": "Convert beats 1-2 to 3:2 quarter-note triplet and align C/G7 chords & lyrics.",
                                            "measure_xml": _repaired_quarter_triplet_measure(9),
                                        },
                                    },
                                    {
                                        "measure": 13,
                                        "part_id": "P1",
                                        "category": "rhythm_overflow",
                                        "severity": "high",
                                        "description": "Measure 13 missing 3:2 eighth-note triplet modifier.",
                                        "confidence": 95,
                                        "proposed_fix": {
                                            "action": "replace_measure",
                                            "part_id": "P1",
                                            "measure": 13,
                                            "change_summary": "Apply 3:2 eighth-note triplet scaling.",
                                            "measure_xml": _repaired_eighth_triplet_measure(13),
                                        },
                                    },
                                    {
                                        "measure": 14,
                                        "part_id": "P1",
                                        "category": "rhythm_overflow",
                                        "severity": "high",
                                        "description": "Measure 14 missing 3:2 quarter triplet modifier.",
                                        "confidence": 94,
                                        "proposed_fix": {
                                            "action": "replace_measure",
                                            "part_id": "P1",
                                            "measure": 14,
                                            "change_summary": "Apply 3:2 quarter-note triplet scaling.",
                                            "measure_xml": _repaired_quarter_triplet_measure(14),
                                        },
                                    },
                                    {
                                        "measure": 15,
                                        "part_id": "P1",
                                        "category": "rhythm_overflow",
                                        "severity": "high",
                                        "description": "Measure 15 missing 3:2 eighth triplet modifier.",
                                        "confidence": 95,
                                        "proposed_fix": {
                                            "action": "replace_measure",
                                            "part_id": "P1",
                                            "measure": 15,
                                            "change_summary": "Apply 3:2 eighth-note triplet scaling.",
                                            "measure_xml": _repaired_eighth_triplet_measure(15),
                                        },
                                    },
                                    # Invalid proposal must be flagged manual_review and stripped of proposed_fix
                                    {
                                        "measure": 4,
                                        "part_id": "P1",
                                        "category": "rhythm_overflow",
                                        "severity": "medium",
                                        "description": "Invalid broken patch candidate.",
                                        "confidence": 90,
                                        "proposed_fix": {
                                            "action": "replace_measure",
                                            "part_id": "P1",
                                            "measure": 4,
                                            "measure_xml": "<measure number='4'><note><rest/><duration>99</duration></note></measure>",
                                        },
                                    },
                                    # Uncertain visual interpretation
                                    {
                                        "measure": 5,
                                        "part_id": "P1",
                                        "category": "pitch",
                                        "severity": "low",
                                        "uncertain": True,
                                        "description": "Smudged accidental in Measure 5; inspect manually.",
                                        "confidence": 60,
                                        "proposed_fix": {
                                            "action": "set_accidental",
                                            "part_id": "P1",
                                            "measure": 5,
                                            "note_index": 0,
                                            "alter": 1,
                                        },
                                    },
                                ],
                            }
                            return {"candidates": [{"content": {"parts": [{"text": json.dumps(payload)}]}}]}

                    return _Resp()

            import httpx

            headers = {"Authorization": f"Bearer {create_access_token(owner.id)}"}
            with patch.object(httpx, "Client", _RepairGeminiClient):
                ver_res = client.post(f"/api/v1/projects/{project.id}/score/omr-verify", json={"force": True}, headers=headers)
            assert ver_res.status_code == 200, ver_res.text

            # Gemini received exact flagged context for Measures 9, 13, 14, 15
            assert any("Measure 9" in p and "Measure 15" in p for p in seen_prompts)

            findings = ver_res.json()["verification"]["findings"]
            confirmed_ids = [f["id"] for f in findings if f["source"] == "ai_vision" and f["status"] == "confirmed"]
            assert len(confirmed_ids) == 4
            assert any(f["status"] == "manual_review" and f["proposed_fix"] is None and f["validation_notes"] for f in findings)
            assert any(f["status"] == "uncertain" and f["proposed_fix"] is None for f in findings)

            # Failing R2 write rolls back DB cleanly without corrupting stored score
            fail_put["active"] = True
            fail_res = client.post(
                f"/api/v1/projects/{project.id}/score/omr-apply-fixes",
                json={"finding_ids": confirmed_ids},
                headers=headers,
            )
            assert fail_res.status_code == 503
            db_session.expire_all()
            assert db_session.query(ProjectScore).filter(ProjectScore.project_id == project.id).first().version == 1

            # Restore R2 -> apply all 4 measure repairs atomically
            fail_put["active"] = False
            apply_res = client.post(
                f"/api/v1/projects/{project.id}/score/omr-apply-fixes",
                json={"finding_ids": confirmed_ids},
                headers=headers,
            )
            assert apply_res.status_code == 200, apply_res.text
            apply_body = apply_res.json()
            assert len(apply_body["applied_ids"]) == 4
            assert apply_body["verification"]["rhythm_validity_score"] == 100.0
            assert apply_body["verification"]["ai_verified"] is True
            assert apply_body["verification"]["omr_match_score"] > ver_res.json()["verification"]["omr_match_score"]

            repaired_xml = apply_body["score"]["musicxml"]
            assert "ManualEditKept" in repaired_xml
            assert "<actual-notes>3</actual-notes>" in repaired_xml
            assert "<syllabic>begin</syllabic>" in repaired_xml
            assert "<syllabic>middle</syllabic>" in repaired_xml
            assert "<syllabic>end</syllabic>" in repaired_xml

            # Reload via GET /score from R2 and verify repaired MusicXML & non-destructive original asset
            reloaded = client.get(f"/api/v1/projects/{project.id}/score", headers=headers)
            assert reloaded.status_code == 200
            assert "ManualEditKept" in reloaded.json()["musicxml"]
            assert img_key in r2_store

            # Repeated verification on already-repaired score does not flag Measures 9, 13, 14, 15
            post_report = evaluate_omr_structure(reloaded.json()["musicxml"])
            assert post_report.flagged_measures == []
            assert post_report.rhythm_validity_score == 100.0

            # Standalone verify_omr_with_gemini_vision on repaired score does not re-flag
            repeat_res = verify_omr_with_gemini_vision(
                reloaded.json()["musicxml"],
                source_files=[(img_path, "image/png")],
                settings=Settings(GEMINI_API_KEY="k"),
                http_client_factory=type(
                    "_CleanClient",
                    (),
                    {
                        "__init__": lambda self, **kw: None,
                        "__enter__": lambda self: self,
                        "__exit__": lambda self, *a: False,
                        "post": lambda self, *a, **kw: type(
                            "_R",
                            (),
                            {
                                "status_code": 200,
                                "json": lambda self_r: {
                                    "candidates": [
                                        {"content": {"parts": [{"text": json.dumps({"page_confidence": 98, "findings": []})}]}}
                                    ]
                                },
                            },
                        )(),
                    },
                ),
            )
            assert repeat_res.flagged_measures == []
            assert repeat_res.ai_confidence == 98.0

            # Duplicate apply of already-applied finding IDs is blocked (400)
            dup_res = client.post(
                f"/api/v1/projects/{project.id}/score/omr-apply-fixes",
                json={"finding_ids": confirmed_ids},
                headers=headers,
            )
            assert dup_res.status_code == 400

            # Modifying stored MusicXML after verification makes report stale -> rejected with 409 Conflict
            from app.notation.omr_verification import _build_flagged_measure_context

            ctx = _build_flagged_measure_context(xml, [9, 13, 14, 15], 1, 16)
            assert "Adjacent m.8:" in ctx
            assert "Adjacent m.10:" in ctx
            assert "voices=" in ctx

            # Seed an unapplied finding while mutating stored MusicXML to simulate concurrent edit
            db_session.expire_all()
            row_after = db_session.query(ProjectScore).filter(ProjectScore.project_id == project.id).first()
            stale_analysis = dict((row_after.score_json or {}).get("analysis") or {})
            stale_ver = dict(stale_analysis["omr_verification"])
            stale_ver["content_hash"] = "outdated-hash-from-earlier-score"
            stale_ver["findings"] = [
                {
                    "id": "stale-fix-1",
                    "source": "ai_vision",
                    "page": 1,
                    "measure": 1,
                    "part_id": "P1",
                    "category": "accidental",
                    "severity": "medium",
                    "description": "Stale accidental",
                    "confidence": 95,
                    "status": "confirmed",
                    "proposed_fix": {"action": "set_accidental", "part_id": "P1", "measure": 1, "note_index": 0, "alter": 1},
                }
            ]
            stale_analysis["omr_verification"] = stale_ver
            row_after.score_json = {**(row_after.score_json or {}), "analysis": stale_analysis}
            db_session.commit()

            stale_res = client.post(
                f"/api/v1/projects/{project.id}/score/omr-apply-fixes",
                json={"finding_ids": ["stale-fix-1"]},
                headers=headers,
            )
            assert stale_res.status_code == 409
            assert "changed since AI Vision verification" in stale_res.json()["detail"]
    finally:
        for var, val in (
            ("STORAGE_BACKEND", prev_backend),
            ("S3_ENDPOINT_URL", prev_ep),
            ("S3_BUCKET_NAME", prev_b),
            ("S3_ACCESS_KEY_ID", prev_ak),
            ("S3_SECRET_ACCESS_KEY", prev_sk),
            ("GEMINI_API_KEY", prev_gem),
        ):
            if val is None:
                os.environ.pop(var, None)
            else:
                os.environ[var] = val
        get_settings.cache_clear()
