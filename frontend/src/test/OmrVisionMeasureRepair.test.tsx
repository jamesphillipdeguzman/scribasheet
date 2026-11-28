import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api, ApiError } from "@/services/api";
import type {
  OmrApplyFixesResponse,
  OmrVerificationReport,
  OmrVerificationStatusResponse,
  Project,
  ProjectScoreResponse,
  ScoreData,
  TranscriptionJob,
} from "@/types/api";

vi.mock("@/features/editor/SheetMusicViewer", async () => {
  const actual = await vi.importActual<typeof import("@/features/editor/SheetMusicViewer")>(
    "@/features/editor/SheetMusicViewer",
  );
  return {
    ...actual,
    SheetMusicViewer: ({
      musicxml,
      canUndo,
      canRedo,
      onUndo,
      onRedo,
      notes,
    }: {
      musicxml: string | null;
      canUndo?: boolean;
      canRedo?: boolean;
      onUndo?: () => void;
      onRedo?: () => void;
      notes?: Array<{ id: string }>;
    }) => (
      <div data-testid="mock-sheet-viewer" data-note-count={notes?.length ?? 0}>
        <button type="button" data-testid="test-undo-btn" disabled={!canUndo} onClick={onUndo}>
          Undo
        </button>
        <button type="button" data-testid="test-redo-btn" disabled={!canRedo} onClick={onRedo}>
          Redo
        </button>
        <pre data-testid="mock-sheet-xml">{musicxml || ""}</pre>
      </div>
    ),
  };
});

const ORIG_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Go Tell It On The Mountain</work-title></work>
  <part-list><score-part id="P1"><part-name>Vocal</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>48</duration><type>whole</type><lyric number="1"><syllabic>single</syllabic><text>ManualOriginal</text></lyric></note>
    </measure>
  </part>
</score-partwise>`;

const REPAIRED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Go Tell It On The Mountain</work-title></work>
  <part-list><score-part id="P1"><part-name>Vocal</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>12</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>48</duration><type>whole</type><lyric number="1"><syllabic>single</syllabic><text>ManualOriginal</text></lyric></note>
    </measure>
    <measure number="9">
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>8</duration><type>quarter</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>
    </measure>
  </part>
</score-partwise>`;

function makeScore(noteCount: number, verif: OmrVerificationReport): ScoreData {
  return {
    title: "Go Tell It On The Mountain",
    tempo_bpm: 120,
    tempo_estimated: false,
    time_signature: "4/4",
    time_signature_estimated: false,
    key_signature: "C major",
    key_signature_estimated: false,
    duration_seconds: 8,
    tracks: [{ index: 0, name: "Vocal", instrument: "vocals", clef: "treble", program: 0, muted: false }],
    notes: Array.from({ length: noteCount }, (_, idx) => ({
      id: `n-${idx + 1}`,
      pitch_midi: 67 + idx,
      onset_sec: idx * 0.5,
      offset_sec: (idx + 1) * 0.5,
      velocity: 85,
      track_index: 0,
    })),
    chords: [],
    analysis: { mode: "satb_pdf", job_id: "job-1", omr_verification: verif },
  };
}

function makeProject(): Project {
  return {
    id: "proj-repair-ui",
    user_id: "u1",
    title: "Go Tell It On The Mountain",
    description: "",
    instrument: "vocals",
    transcription_mode: "satb_pdf",
    status: "ready",
    duration_seconds: 8,
    created_at: "2026-11-29T00:00:00Z",
    updated_at: "2026-11-29T00:00:00Z",
    media_assets: [
      {
        id: "asset-pdf-1",
        project_id: "proj-repair-ui",
        asset_type: "original",
        original_filename: "go_tell_it_on_the_mountain.pdf",
        mime_type: "application/pdf",
        size_bytes: 2048,
        duration_seconds: null,
        sample_rate: null,
        channels: null,
        created_at: "2026-11-29T00:00:00Z",
      },
    ],
  };
}

function makeVerifiedReportWithProposals(): OmrVerificationReport {
  return {
    omr_match_score: 76,
    score_status: "verified",
    structural_score: 75.0,
    rhythm_validity_score: 75.0,
    structural_consistency_score: 100.0,
    ai_verified: true,
    ai_confidence: 94.0,
    source_available: true,
    source_message: null,
    formula_note: "Formula",
    total_measures: 16,
    valid_rhythm_measures: 12,
    flagged_measures: [9, 13, 14, 15],
    content_hash: "hash1",
    applied_finding_ids: [],
    can_revert: false,
    findings: [
      {
        id: "fix-m9",
        source: "ai_vision",
        page: 1,
        measure: 9,
        part_id: "P1",
        category: "rhythm_overflow",
        severity: "high",
        description: "Measure 9 requires 3:2 quarter-note triplet scaling.",
        confidence: 96,
        status: "confirmed",
        proposed_fix: {
          action: "replace_measure",
          part_id: "P1",
          measure: 9,
          change_summary: "Fix quarter triplet and chords",
          measure_xml: '<measure number="9"><note><pitch><step>E</step><octave>5</octave></pitch><duration>48</duration><type>whole</type></note></measure>',
          validated: true,
        },
      },
      {
        id: "fix-m13",
        source: "ai_vision",
        page: 2,
        measure: 13,
        part_id: "P1",
        category: "rhythm_overflow",
        severity: "high",
        description: "Measure 13 requires 3:2 eighth-note triplet.",
        confidence: 95,
        status: "confirmed",
        proposed_fix: {
          action: "replace_measure",
          part_id: "P1",
          measure: 13,
          change_summary: "Fix eighth triplet",
          measure_xml: '<measure number="13"><note><pitch><step>C</step><octave>5</octave></pitch><duration>48</duration><type>whole</type></note></measure>',
          validated: true,
        },
      },
      {
        id: "fix-m14",
        source: "ai_vision",
        page: 2,
        measure: 14,
        part_id: "P1",
        category: "rhythm_overflow",
        severity: "high",
        description: "Measure 14 requires 3:2 triplet.",
        confidence: 94,
        status: "confirmed",
        proposed_fix: {
          action: "replace_measure",
          part_id: "P1",
          measure: 14,
          change_summary: "Fix triplet durations",
          measure_xml: '<measure number="14"><note><pitch><step>D</step><octave>5</octave></pitch><duration>48</duration><type>whole</type></note></measure>',
          validated: true,
        },
      },
      {
        id: "fix-m15",
        source: "ai_vision",
        page: 2,
        measure: 15,
        part_id: "P1",
        category: "rhythm_overflow",
        severity: "high",
        description: "Measure 15 requires 3:2 triplet.",
        confidence: 95,
        status: "confirmed",
        proposed_fix: {
          action: "replace_measure",
          part_id: "P1",
          measure: 15,
          change_summary: "Fix triplet + lyric syllabic order",
          measure_xml: '<measure number="15"><note><pitch><step>G</step><octave>4</octave></pitch><duration>48</duration><type>whole</type></note></measure>',
          validated: true,
        },
      },
      {
        id: "uncertain-m5",
        source: "ai_vision",
        page: 1,
        measure: 5,
        part_id: "P1",
        category: "pitch",
        severity: "low",
        description: "Smudged notehead in m.5.",
        confidence: 58,
        status: "uncertain",
        validation_notes: ["Visual interpretation is uncertain; manual review recommended."],
        proposed_fix: null,
      },
    ],
  };
}

function renderStudio() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/projects/proj-repair-ui"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

describe("OMR Vision Measure Repair One-Click Flow, Validation Distinction, Failure Safety & Undo/Redo", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    try {
      window.localStorage.clear();
    } catch {
      // ignore
    }
    vi.spyOn(api, "getLyrics").mockResolvedValue({ text: "", segments: [] } as never);
    vi.spyOn(api, "listExports").mockResolvedValue([]);
    vi.spyOn(api, "getWorkerStatus").mockResolvedValue({
      worker_online: true,
      status: "online",
      last_seen_seconds: 1,
      worker_id: "w-1",
      active_job_count: 0,
      queue_depth: 0,
      freshness_threshold_seconds: 30,
    });
    vi.spyOn(api, "getProject").mockResolvedValue(makeProject());
    const job: TranscriptionJob = {
      id: "job-1",
      project_id: "proj-repair-ui",
      user_id: "u1",
      source_asset_id: "asset-pdf-1",
      status: "completed",
      progress: 100,
      current_stage: "Completed",
      engine: "omr",
      settings_json: { mode: "satb_pdf", satb_mode: "auto_satb" } as never,
      error_code: null,
      error_message: null,
      created_at: "2026-11-29T00:00:00Z",
      started_at: "2026-11-29T00:00:01Z",
      completed_at: "2026-11-29T00:00:08Z",
    };
    vi.spyOn(api, "listTranscriptions").mockResolvedValue([job]);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows Apply AI Vision Fixes button for 4 confirmed measures, ignores uncertain ones, prevents duplicates, and supports Undo/Redo", async () => {
    const initialReport = makeVerifiedReportWithProposals();
    const initialScore: ProjectScoreResponse = {
      id: "score-1",
      project_id: "proj-repair-ui",
      version: 1,
      score_json: makeScore(1, initialReport),
      musicxml: ORIG_XML,
      updated_at: "2026-11-29T00:00:00Z",
    };

    const repairedReport: OmrVerificationReport = {
      ...initialReport,
      omr_match_score: 96,
      structural_score: 100,
      rhythm_validity_score: 100,
      valid_rhythm_measures: 16,
      flagged_measures: [5],
      applied_finding_ids: ["fix-m9", "fix-m13", "fix-m14", "fix-m15"],
      can_revert: true,
    };
    const repairedScoreResp: ProjectScoreResponse = {
      id: "score-1",
      project_id: "proj-repair-ui",
      version: 2,
      score_json: makeScore(2, repairedReport),
      musicxml: REPAIRED_XML,
      updated_at: "2026-11-29T00:05:00Z",
    };

    vi.spyOn(api, "getScore").mockResolvedValue(initialScore);
    const verStatus: OmrVerificationStatusResponse = {
      verification: initialReport,
      gemini_configured: true,
      source_available: true,
      source_message: null,
      can_revert: false,
      can_restore_previous: false,
    };
    vi.spyOn(api, "getOmrVerification").mockResolvedValue(verStatus);

    let resolveApply!: (value: OmrApplyFixesResponse) => void;
    const applySpy = vi.spyOn(api, "applyOmrFixes").mockImplementation(
      () =>
        new Promise<OmrApplyFixesResponse>((resolve) => {
          resolveApply = resolve;
        }),
    );

    renderStudio();

    const headerApplyBtn = await screen.findByTestId("omr-apply-header-btn");
    expect(headerApplyBtn).toBeEnabled();
    expect(headerApplyBtn).toHaveTextContent("Apply AI Vision Fixes (4 measures)");
    expect(screen.getByTestId("omr-repairable-measures")).toHaveTextContent("m.9, 13, 14, 15");

    // Expand findings to verify confirmed vs uncertain status badges
    fireEvent.click(screen.getByTestId("omr-match-badge"));
    expect(screen.getByTestId("omr-finding-fix-m9")).toHaveTextContent("Confirmed Fix: replace_measure");
    expect(screen.getByTestId("omr-finding-uncertain-m5")).toHaveTextContent("Uncertain — Manual Review");

    // Double-click Apply -> single API request, button disabled in flight
    fireEvent.click(headerApplyBtn);
    fireEvent.click(headerApplyBtn);
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy).toHaveBeenCalledWith("proj-repair-ui", ["fix-m9", "fix-m13", "fix-m14", "fix-m15"]);
    expect(screen.getByTestId("omr-apply-header-btn")).toBeDisabled();

    resolveApply({
      score: repairedScoreResp,
      verification: repairedReport,
      applied_ids: ["fix-m9", "fix-m13", "fix-m14", "fix-m15"],
      skipped_ids: [],
    });

    await waitFor(() => {
      expect(screen.getByTestId("omr-match-badge")).toHaveTextContent("OMR Match: 96%");
      expect(screen.getByTestId("mock-sheet-xml")).toHaveTextContent('<measure number="9">');
      expect(screen.getByTestId("mock-sheet-viewer")).toHaveAttribute("data-note-count", "2");
      expect(screen.getByTestId("omr-verification-notice")).toHaveTextContent("Applied 4 validated correction(s) (m.9, 13, 14, 15)");
      expect(screen.getByTestId("omr-verification-notice")).toHaveTextContent("1 proposal(s) (m.5) left for manual review");
    });

    // Undo restores pre-repair score & MusicXML immediately
    const undoBtn = screen.getByTestId("test-undo-btn");
    expect(undoBtn).not.toBeDisabled();
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(screen.getByTestId("mock-sheet-xml")).not.toHaveTextContent('<measure number="9">');
      expect(screen.getByTestId("mock-sheet-viewer")).toHaveAttribute("data-note-count", "1");
    });

    // Redo restores the repaired measures cleanly
    const redoBtn = screen.getByTestId("test-redo-btn");
    expect(redoBtn).not.toBeDisabled();
    fireEvent.click(redoBtn);

    await waitFor(() => {
      expect(screen.getByTestId("mock-sheet-xml")).toHaveTextContent('<measure number="9">');
      expect(screen.getByTestId("mock-sheet-viewer")).toHaveAttribute("data-note-count", "2");
    });
  });

  it("disables Apply AI Vision Fixes and shows clear feedback when no repairable measures are found", async () => {
    const prelimReport: OmrVerificationReport = {
      ...makeVerifiedReportWithProposals(),
      omr_match_score: 90,
      score_status: "preliminary",
      ai_verified: false,
      ai_confidence: null,
      flagged_measures: [],
      findings: [],
    };
    const cleanVerifiedReport: OmrVerificationReport = {
      ...prelimReport,
      omr_match_score: 97,
      score_status: "verified",
      ai_verified: true,
      ai_confidence: 96,
      findings: [],
    };
    vi.spyOn(api, "getScore").mockResolvedValue({
      id: "score-1",
      project_id: "proj-repair-ui",
      version: 1,
      score_json: makeScore(1, prelimReport),
      musicxml: ORIG_XML,
      updated_at: "2026-11-29T00:00:00Z",
    });
    vi.spyOn(api, "getOmrVerification").mockResolvedValue({
      verification: prelimReport,
      gemini_configured: true,
      source_available: true,
      source_message: null,
      can_revert: false,
      can_restore_previous: false,
    });
    vi.spyOn(api, "runOmrVisionVerify").mockResolvedValueOnce({
      verification: cleanVerifiedReport,
      gemini_configured: true,
      source_available: true,
      source_message: null,
      can_revert: false,
      can_restore_previous: false,
    });

    renderStudio();

    const applyBtn = await screen.findByTestId("omr-apply-header-btn");
    expect(applyBtn).toBeDisabled();
    expect(screen.queryByTestId("omr-repairable-measures")).toBeNull();

    fireEvent.click(screen.getByTestId("omr-ai-verify-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("omr-verification-notice")).toHaveTextContent(/No repairable measures were found/i);
    });
    expect(screen.getByTestId("omr-apply-header-btn")).toBeDisabled();
  });

  it("does not update score or report completion when persistence fails", async () => {
    const initialReport = makeVerifiedReportWithProposals();
    vi.spyOn(api, "getScore").mockResolvedValue({
      id: "score-1",
      project_id: "proj-repair-ui",
      version: 1,
      score_json: makeScore(1, initialReport),
      musicxml: ORIG_XML,
      updated_at: "2026-11-29T00:00:00Z",
    });
    vi.spyOn(api, "getOmrVerification").mockResolvedValue({
      verification: initialReport,
      gemini_configured: true,
      source_available: true,
      source_message: null,
      can_revert: false,
      can_restore_previous: false,
    });
    vi.spyOn(api, "applyOmrFixes").mockRejectedValueOnce(new ApiError(503, "R2 write error", true));

    renderStudio();

    const headerApplyBtn = await screen.findByTestId("omr-apply-header-btn");
    fireEvent.click(headerApplyBtn);

    await waitFor(() => {
      expect(screen.getByTestId("omr-verification-error")).toHaveTextContent("R2 write error");
    });
    expect(screen.getByTestId("mock-sheet-xml")).not.toHaveTextContent('<measure number="9">');
    expect(screen.getByTestId("omr-match-badge")).toHaveTextContent("OMR Match: 76%");
  });
});
