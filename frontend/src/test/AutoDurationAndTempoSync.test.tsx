import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import {
  clampTempoBpm,
  createAutoDurationStepTracker,
  createTapTempoTracker,
  detectAutoStepDuration,
  parseTempoInput,
} from "@/features/editor/autoDurationUtils";
import { metronomeEngine } from "@/features/editor/metronome";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  extractTempoMarkingsFromXml,
  updateXmlScoreHeader,
  updateXmlTempoMarking,
} from "@/features/editor/musicXmlEditor";
import { buildMusicXmlTimeline } from "@/features/editor/musicXmlTimeline";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api } from "@/services/api";

let mockMeasureList: unknown[][] = [];

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockOSMD(container: HTMLElement) {
    return {
      load: async () => undefined,
      render: () => {
        container.innerHTML = "";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");

        // Rendered OSMD StaveTempo marking (e.g., ♩ = 120)
        const tempoG = document.createElementNS("http://www.w3.org/2000/svg", "g");
        tempoG.setAttribute("class", "vf-stavetempo");
        tempoG.setAttribute("data-testid", "mock-osmd-stavetempo");
        const tempoText = document.createElementNS("http://www.w3.org/2000/svg", "text");
        tempoText.textContent = "♩ = 120";
        tempoG.appendChild(tempoText);
        svg.appendChild(tempoG);

        const noteG = document.createElementNS("http://www.w3.org/2000/svg", "g");
        noteG.setAttribute("class", "vf-stavenote");
        const headG = document.createElementNS("http://www.w3.org/2000/svg", "g");
        headG.setAttribute("class", "vf-notehead");
        headG.setAttribute("data-testid", "mock-notehead-c4");
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", "M0 0 L10 0");
        headG.appendChild(path);
        noteG.appendChild(headG);
        svg.appendChild(noteG);

        container.appendChild(svg);

        mockMeasureList = [
          [
            {
              MeasureNumber: 1,
              PositionAndShape: {
                AbsolutePosition: { x: 2, y: 4 },
                Size: { width: 14, height: 6 },
              },
              staffEntries: [
                {
                  getAbsoluteTimestamp: () => ({ RealValue: 0 }),
                  graphicalVoiceEntries: [
                    {
                      notes: [
                        {
                          getSVGGElement: () => noteG,
                          sourceNote: { Pitch: { halfTone: 48 }, isRest: () => false },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        ];
      },
      get GraphicSheet() {
        return {
          MeasureList: mockMeasureList,
          MusicPages: [],
        };
      },
      EngravingRules: { RenderChordSymbols: true },
      Zoom: 1,
      cursor: {
        show: () => undefined,
        hide: () => undefined,
        reset: () => undefined,
        next: () => undefined,
        cursorElement: null,
        iterator: { EndReached: true },
      },
    };
  },
}));

const BASE_SCORE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type>
          <metronome parentheses="no">
            <beat-unit>quarter</beat-unit>
            <per-minute>120</per-minute>
          </metronome>
        </direction-type>
        <sound tempo="120"/>
      </direction>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>48</duration><voice>1</voice><type>quarter</type><staff>1</staff>
      </note>
      <note>
        <rest/><duration>144</duration><voice>1</voice><type>half</type><dot/><staff>1</staff>
      </note>
    </measure>
    <measure number="2">
      <note>
        <pitch><step>E</step><octave>4</octave></pitch>
        <duration>96</duration><voice>1</voice><type>half</type><staff>1</staff>
      </note>
      <note>
        <rest/><duration>96</duration><voice>1</voice><type>half</type><staff>1</staff>
      </note>
    </measure>
  </part>
</score-partwise>`;

function installMockWebMidi() {
  let activePort: {
    id: string;
    name: string;
    state: "connected" | "disconnected";
    connection: "open" | "closed";
    onmidimessage: ((ev: { data: Uint8Array; timeStamp?: number }) => void) | null;
    open: () => Promise<void>;
    close: () => Promise<void>;
  } | null = {
    id: "midi-dev-1",
    name: "Studio Keys 88",
    state: "connected",
    connection: "closed",
    onmidimessage: null,
    open: async () => {
      if (activePort) activePort.connection = "open";
    },
    close: async () => {
      if (activePort) activePort.connection = "closed";
    },
  };

  const inputs = new Map<string, NonNullable<typeof activePort>>([["midi-dev-1", activePort]]);
  const access = {
    inputs,
    onstatechange: null as ((ev: { port?: unknown }) => void) | null,
  };

  Object.defineProperty(navigator, "requestMIDIAccess", {
    configurable: true,
    value: vi.fn().mockResolvedValue(access),
  });

  const emitMidi = (status: number, d1: number, d2: number, timeStamp: number) => {
    activePort?.onmidimessage?.({
      data: new Uint8Array([status, d1, d2]),
      timeStamp,
    });
  };

  const simulateDisconnect = () => {
    if (!activePort) return;
    activePort.state = "disconnected";
    access.onstatechange?.({ port: activePort });
  };

  return { emitMidi, simulateDisconnect };
}

describe("Auto Duration pure logic and edge cases", () => {
  it("maps durationMs accurately across all threshold buckets and respects BPM & Grid floor", () => {
    // At 120 BPM, beatMs = 500ms
    expect(detectAutoStepDuration(1800, 120)).toMatchObject({
      durationType: "whole",
      dotted: false,
      quantizedBeats: 4.0,
    });
    expect(detectAutoStepDuration(1500, 120)).toMatchObject({
      durationType: "half",
      dotted: true,
      quantizedBeats: 3.0,
    });
    expect(detectAutoStepDuration(1000, 120)).toMatchObject({
      durationType: "half",
      dotted: false,
      quantizedBeats: 2.0,
    });
    expect(detectAutoStepDuration(750, 120)).toMatchObject({
      durationType: "quarter",
      dotted: true,
      quantizedBeats: 1.5,
    });
    expect(detectAutoStepDuration(500, 120)).toMatchObject({
      durationType: "quarter",
      dotted: false,
      quantizedBeats: 1.0,
    });
    expect(detectAutoStepDuration(250, 120)).toMatchObject({
      durationType: "eighth",
      dotted: false,
      quantizedBeats: 0.5,
    });
    expect(detectAutoStepDuration(120, 120, "1/16")).toMatchObject({
      durationType: "16th",
      dotted: false,
      quantizedBeats: 0.25,
    });
    // 1/8 Grid floor clamps 16th up to eighth
    expect(detectAutoStepDuration(120, 120, "1/8")).toMatchObject({
      durationType: "eighth",
      dotted: false,
      quantizedBeats: 0.5,
    });

    // BPM sensitivity: same 500ms hold = eighth at 60 BPM, quarter at 120 BPM, half at 240 BPM
    expect(detectAutoStepDuration(500, 60).durationType).toBe("eighth");
    expect(detectAutoStepDuration(500, 120).durationType).toBe("quarter");
    expect(detectAutoStepDuration(500, 240).durationType).toBe("half");
  });

  it("groups chords within 35ms, waits for full chord release, separates >35ms, and handles overlapping & repeated pitches", () => {
    const tracker = createAutoDurationStepTracker({ chordWindowMs: 35 });

    // Chord within 35ms (0ms, 15ms, 32ms); staggered releases (200ms, 450ms, 760ms -> uses 760ms!)
    expect(tracker.noteOn(60, 1000)).toEqual([]);
    expect(tracker.noteOn(64, 1015)).toEqual([]);
    expect(tracker.noteOn(67, 1032)).toEqual([]);
    expect(tracker.getPendingCount()).toBe(3);

    expect(tracker.noteOff(64, 1200)).toEqual([]); // Must not commit prematurely
    expect(tracker.noteOff(60, 1450)).toEqual([]);
    const chordCommit = tracker.noteOff(67, 1760);
    expect(chordCommit).toEqual([
      {
        pitchesMidi: [60, 64, 67],
        firstOnsetMs: 1000,
        releaseMs: 1760,
        durationMs: 760,
      },
    ]);
    expect(tracker.getPendingCount()).toBe(0);

    // Outside 35ms (>35ms gap = overlapping separate notes)
    expect(tracker.noteOn(60, 2000)).toEqual([]);
    expect(tracker.noteOn(62, 2045)).toEqual([]); // 45ms later -> separate group
    expect(tracker.noteOff(60, 2500)).toEqual([
      { pitchesMidi: [60], firstOnsetMs: 2000, releaseMs: 2500, durationMs: 500 },
    ]);
    expect(tracker.noteOff(62, 3045)).toEqual([
      { pitchesMidi: [62], firstOnsetMs: 2045, releaseMs: 3045, durationMs: 1000 },
    ]);

    // Repeated pitch without prior noteOff closes first note cleanly
    expect(tracker.noteOn(65, 4000)).toEqual([]);
    const repeatedCommit = tracker.noteOn(65, 4500);
    expect(repeatedCommit).toEqual([
      { pitchesMidi: [65], firstOnsetMs: 4000, releaseMs: 4500, durationMs: 500 },
    ]);
    expect(tracker.noteOff(65, 4750)).toEqual([
      { pitchesMidi: [65], firstOnsetMs: 4500, releaseMs: 4750, durationMs: 250 },
    ]);

    // Unpaired noteOff ignored safely & reset clears pending state
    expect(tracker.noteOff(99, 5000)).toEqual([]);
    tracker.noteOn(72, 6000);
    expect(tracker.getPendingCount()).toBe(1);
    tracker.reset();
    expect(tracker.getPendingCount()).toBe(0);
  });

  it("computes Tap Tempo accurately and ignores bounce / outlier / long-pause intervals", () => {
    const tapper = createTapTempoTracker();
    expect(tapper.tap(1000)).toEqual({ bpm: null, tapCount: 1 });
    expect(tapper.tap(1080)).toEqual({ bpm: null, tapCount: 1 }); // <150ms bounce ignored
    expect(tapper.tap(1500)).toEqual({ bpm: 120, tapCount: 2 }); // 500ms -> 120 BPM
    expect(tapper.tap(2000)).toEqual({ bpm: 120, tapCount: 3 });
    expect(tapper.tap(2850).bpm).toBe(120); // 850ms outlier filtered against 500ms median
    expect(tapper.tap(6000)).toEqual({ bpm: null, tapCount: 1 }); // >2500ms pause resets window
  });

  it("clamps BPM cleanly to [20, 300] and preserves unrelated MusicXML tempo & notation", () => {
    expect(clampTempoBpm(5)).toBe(20);
    expect(clampTempoBpm(450)).toBe(300);
    expect(parseTempoInput("  abc ")).toBeNull();
    expect(parseTempoInput("142")).toBe(142);

    const twoTempoXml = BASE_SCORE_XML.replace(
      `<measure number="2">`,
      `<measure number="2"><direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>90</per-minute></metronome></direction-type><sound tempo="90"/></direction>`,
    );

    const updatedM1 = updateXmlScoreHeader(twoTempoXml, { tempoBpm: 260 });
    expect(updatedM1).not.toBeNull();
    const temposAfterM1 = extractTempoMarkingsFromXml(updatedM1);
    expect(temposAfterM1).toEqual([
      { measureNumber: 1, bpm: 260, beatUnit: "quarter", dotted: false },
      { measureNumber: 2, bpm: 90, beatUnit: "quarter", dotted: false },
    ]);
    // Measure 2 tempo marking stayed untouched at 90; notes intact; no duplicate tags
    expect(updatedM1!.match(/<sound\b/g)?.length).toBe(2);
    expect(updatedM1!.match(/<metronome\b/g)?.length).toBe(2);

    const updatedM2 = updateXmlTempoMarking(updatedM1!, 75, { measureNumber: 2 });
    const temposAfterM2 = extractTempoMarkingsFromXml(updatedM2);
    expect(temposAfterM2).toEqual([
      { measureNumber: 1, bpm: 260, beatUnit: "quarter", dotted: false },
      { measureNumber: 2, bpm: 75, beatUnit: "quarter", dotted: false },
    ]);
  });
});

describe("SheetMusicViewer Auto Duration, Toolbar BPM, Tap & Editable OSMD Tempo", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(midiSynth, "startSustainedNote").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "stopSustainedNote").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "stopAllSustainedNotes").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => undefined);
  });

  afterEach(() => {
    metronomeEngine.stop();
    cleanup();
  });

  it("supports Auto Duration MIDI Step Input, highlights duration+dot, disables on manual click or shortcut 1-9, and cleans up on disconnect", async () => {
    const { emitMidi, simulateDisconnect } = installMockWebMidi();
    let currentXml = BASE_SCORE_XML;
    let currentTempo = 120;

    const handleXmlChange = vi.fn((nextXml: string) => {
      currentXml = nextXml;
    });
    const handleTempoChange = vi.fn((nextBpm: number) => {
      currentTempo = nextBpm;
      currentXml = updateXmlScoreHeader(currentXml, { tempoBpm: nextBpm }) ?? currentXml;
    });

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={currentXml}
        tempoBpm={currentTempo}
        timeSignature="4/4"
        isMidiPlayground={true}
        defaultEditMode={true}
        isActiveTab={true}
        onMusicXmlChange={handleXmlChange}
        onTempoChange={handleTempoChange}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("notation-auto-duration-btn")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("notation-connect-midi-btn"));
    await waitFor(() => expect(screen.getByTestId("notation-midi-connected-pill")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("notation-step-input-btn"));
    fireEvent.click(screen.getByTestId("notation-auto-duration-btn"));
    expect(screen.getByTestId("notation-auto-duration-btn")).toHaveAttribute("aria-pressed", "true");

    // 750ms at 120 BPM = 1.5 beats => Dotted Quarter
    act(() => {
      emitMidi(0x90, 67, 100, 1000);
      emitMidi(0x80, 67, 0, 1750);
    });

    await waitFor(() => expect(handleXmlChange).toHaveBeenCalledTimes(1));
    expect(currentXml).toContain("<step>G</step>");
    expect(currentXml).toContain("<type>quarter</type>");
    expect(currentXml).toContain("<dot/>");

    expect(screen.getByRole("button", { name: "Set duration quarter" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("palette-dot-btn")).toHaveAttribute("aria-pressed", "true");

    // Rerender with updated XML and verify BPM change changes Auto Duration beatMs calculation
    currentTempo = 60;
    rerender(
      <SheetMusicViewer
        musicxml={currentXml}
        tempoBpm={currentTempo}
        timeSignature="4/4"
        isMidiPlayground={true}
        defaultEditMode={true}
        isActiveTab={true}
        onMusicXmlChange={handleXmlChange}
        onTempoChange={handleTempoChange}
      />,
    );

    // Same 500ms hold at 60 BPM = 0.5 beats => Eighth note
    act(() => {
      emitMidi(0x90, 69, 96, 2000);
      emitMidi(0x80, 69, 0, 2500);
    });
    await waitFor(() => expect(handleXmlChange).toHaveBeenCalledTimes(2));
    expect(currentXml).toContain("<step>A</step>");
    expect(currentXml).toContain("<type>eighth</type>");
    expect(screen.getByRole("button", { name: "Set duration eighth" })).toHaveAttribute("aria-pressed", "true");

    // Pressing shortcut "3" (16th note, fits inside remaining measure space) immediately disables Auto Duration without discarding notes
    fireEvent.keyDown(window, { key: "3" });
    expect(screen.getByTestId("notation-auto-duration-btn")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Set duration 16th" })).toHaveAttribute("aria-pressed", "true");

    // Re-enable Auto Duration then click manual duration button -> disables Auto Duration
    fireEvent.click(screen.getByTestId("notation-auto-duration-btn"));
    expect(screen.getByTestId("notation-auto-duration-btn")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Set duration quarter" }));
    expect(screen.getByTestId("notation-auto-duration-btn")).toHaveAttribute("aria-pressed", "false");

    // Hold note then disconnect MIDI -> must reset cleanly without leaking notes
    fireEvent.click(screen.getByTestId("notation-auto-duration-btn"));
    const commitsBeforeDisconnect = handleXmlChange.mock.calls.length;
    act(() => {
      emitMidi(0x90, 72, 100, 5000);
      simulateDisconnect();
    });
    expect(handleXmlChange).toHaveBeenCalledTimes(commitsBeforeDisconnect);
    expect(currentXml).toContain("<step>G</step>");
    expect(currentXml).toContain("<step>A</step>");
  });

  it("synchronizes toolbar BPM input, Tap tempo, metronome interval, and editable OSMD StaveTempo marking", async () => {
    installMockWebMidi();
    let currentXml = BASE_SCORE_XML;
    let currentTempo = 120;
    const metronomeSettings = {
      enabled: true,
      countInBars: 0 as const,
      sound: "woodblock" as const,
      accentBeatOne: true,
      subdivision: "quarter" as const,
      volume: 0.75,
      timeSignatureOverride: null,
    };

    const handleXmlChange = vi.fn((nextXml: string) => {
      currentXml = nextXml;
    });
    const handleTempoChange = vi.fn((nextBpm: number, measureNum?: number) => {
      if (measureNum === undefined || measureNum === 1) {
        currentTempo = nextBpm;
        currentXml = updateXmlScoreHeader(currentXml, { tempoBpm: nextBpm }) ?? currentXml;
      } else {
        currentXml = updateXmlTempoMarking(currentXml, nextBpm, { measureNumber: measureNum }) ?? currentXml;
      }
    });
    const updateStandaloneSpy = vi.spyOn(metronomeEngine, "updateStandalone");
    const getModeSpy = vi.spyOn(metronomeEngine, "getMode").mockReturnValue("standalone");

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={currentXml}
        tempoBpm={currentTempo}
        timeSignature="4/4"
        isMidiPlayground={true}
        defaultEditMode={true}
        isActiveTab={true}
        metronomeSettings={metronomeSettings}
        onMetronomeSettingsChange={vi.fn()}
        onMusicXmlChange={handleXmlChange}
        onTempoChange={handleTempoChange}
      />,
    );

    const bpmInput = (await screen.findByTestId("notation-bpm-input")) as HTMLInputElement;
    expect(bpmInput.value).toBe("120");

    // ArrowUp steps BPM cleanly
    fireEvent.keyDown(bpmInput, { key: "ArrowUp" });
    expect(handleTempoChange).toHaveBeenLastCalledWith(121);

    // Focused wheel adjusts BPM cleanly
    bpmInput.focus();
    fireEvent.wheel(bpmInput, { deltaY: -100 });
    expect(handleTempoChange).toHaveBeenLastCalledWith(122);

    // Typing invalid then Escape reverts; typing out-of-range 350 + Enter clamps to 300
    fireEvent.change(bpmInput, { target: { value: "99" } });
    fireEvent.keyDown(bpmInput, { key: "Escape" });
    expect(bpmInput.value).toBe("120");

    fireEvent.change(bpmInput, { target: { value: "350" } });
    fireEvent.keyDown(bpmInput, { key: "Enter" });
    expect(handleTempoChange).toHaveBeenLastCalledWith(300);

    // Tap tempo derives BPM and updates authoritative tempo
    let fakePerf = 10000;
    vi.spyOn(performance, "now").mockImplementation(() => fakePerf);
    const tapBtn = screen.getByTestId("notation-tap-tempo-btn");
    fireEvent.click(tapBtn);
    fakePerf += 600; // 100 BPM
    fireEvent.click(tapBtn);
    expect(handleTempoChange).toHaveBeenLastCalledWith(100);

    // Rerender with synced tempo=100 -> metronomeEngine.updateStandalone receives 100 & rendered OSMD mark reflects 100
    rerender(
      <SheetMusicViewer
        musicxml={currentXml}
        tempoBpm={currentTempo}
        timeSignature="4/4"
        isMidiPlayground={true}
        defaultEditMode={true}
        isActiveTab={true}
        metronomeSettings={metronomeSettings}
        onMetronomeSettingsChange={vi.fn()}
        onMusicXmlChange={handleXmlChange}
        onTempoChange={handleTempoChange}
      />,
    );
    await waitFor(() => {
      expect(updateStandaloneSpy).toHaveBeenCalledWith(expect.objectContaining({ bpm: 100 }));
      expect(screen.getByTestId("mock-osmd-stavetempo")).toHaveAttribute("data-tempo-bpm", "100");
    });

    // Click OSMD StaveTempo marking -> opens inline tempo popover; Escape cancels, Enter commits
    fireEvent.click(screen.getByTestId("mock-osmd-stavetempo"));
    const inlineInput = (await screen.findByTestId("inline-tempo-input")) as HTMLInputElement;
    expect(inlineInput.value).toBe("100");
    fireEvent.change(inlineInput, { target: { value: "145" } });
    fireEvent.keyDown(inlineInput, { key: "Escape" });
    expect(screen.queryByTestId("inline-tempo-editor")).toBeNull();
    expect(currentTempo).toBe(100);

    // Re-open on double-click and commit 144 via blur
    fireEvent.doubleClick(screen.getByTestId("mock-osmd-stavetempo"));
    const inlineInput2 = (await screen.findByTestId("inline-tempo-input")) as HTMLInputElement;
    fireEvent.change(inlineInput2, { target: { value: "144" } });
    fireEvent.blur(inlineInput2);

    expect(handleTempoChange).toHaveBeenLastCalledWith(144, 1);
    expect(extractTempoMarkingsFromXml(currentXml)[0]?.bpm).toBe(144);

    // Verify MusicXML timeline duration reflects the updated 144 BPM accurately
    const tl = buildMusicXmlTimeline(currentXml, currentTempo);
    expect(tl.segments[0]?.tempoBpm).toBe(144);
    expect(tl.totalSec).toBeCloseTo((8 * 60) / 144, 2);

    getModeSpy.mockRestore();
  });

  it("persists synchronized tempo edits through ProjectStudioPage autosave and reload", async () => {
    installMockWebMidi();

    let savedXml = BASE_SCORE_XML;
    let savedTempo = 120;

    vi.spyOn(api, "getMe").mockResolvedValue({
      id: "u1",
      email: "user@example.com",
      display_name: "Composer",
      email_verified: true,
      plan_tier: "pro",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    vi.spyOn(api, "getProject").mockResolvedValue({
      id: "proj-tempo-1",
      user_id: "u1",
      title: "Tempo Playground",
      description: "",
      status: "ready",
      instrument: "piano",
      transcription_mode: "midi_playground",
      duration_seconds: 4,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      media_assets: [],
    });
    vi.spyOn(api, "listTranscriptions").mockResolvedValue([]);
    vi.spyOn(api, "getScore").mockImplementation(async () => ({
      id: "score-1",
      project_id: "proj-tempo-1",
      version: 1,
      score_json: {
        title: "Tempo Playground",
        tempo_bpm: savedTempo,
        tempo_estimated: false,
        time_signature: "4/4",
        time_signature_estimated: false,
        key_signature: "C major",
        key_signature_estimated: false,
        duration_seconds: 4,
        tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "treble", program: 0, muted: false }],
        notes: [{ id: "n1", pitch_midi: 60, onset_sec: 0, offset_sec: 0.5, velocity: 85, track_index: 0 }],
        chords: [],
        analysis: { source_type: "midi_playground" },
      },
      musicxml: savedXml,
      updated_at: new Date().toISOString(),
    }));
    const saveSpy = vi
      .spyOn(api, "saveScore")
      .mockImplementation(async (_id, scoreJson, _expectedVersion, nextXml) => {
        if (nextXml) savedXml = nextXml;
        if (scoreJson?.tempo_bpm) savedTempo = scoreJson.tempo_bpm;
        return {
          id: "score-1",
          project_id: "proj-tempo-1",
          version: 2,
          score_json: scoreJson,
          musicxml: savedXml,
          updated_at: new Date().toISOString(),
        };
      });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <MemoryRouter initialEntries={["/projects/proj-tempo-1"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    const bpmInput = (await screen.findByTestId("notation-bpm-input")) as HTMLInputElement;
    expect(bpmInput.value).toBe("120");

    // Edit tempo via rendered OSMD marking -> updates toolbar BPM input & MusicXML
    fireEvent.click(screen.getByTestId("mock-osmd-stavetempo"));
    const inlineInput = await screen.findByTestId("inline-tempo-input");
    fireEvent.change(inlineInput, { target: { value: "88" } });
    fireEvent.keyDown(inlineInput, { key: "Enter" });

    await waitFor(() => {
      expect((screen.getByTestId("notation-bpm-input") as HTMLInputElement).value).toBe("88");
    });

    // Save button persists both score_json.tempo_bpm=88 and synced MusicXML
    const saveBtn = screen.getByRole("button", { name: /Save Score/i });
    fireEvent.click(saveBtn);
    await waitFor(() => expect(saveSpy).toHaveBeenCalled());
    expect(savedTempo).toBe(88);
    expect(extractTempoMarkingsFromXml(savedXml)[0]?.bpm).toBe(88);
  });
});
