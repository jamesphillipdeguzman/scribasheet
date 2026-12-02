import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import { MidiSynthesizer, midiSynth } from "@/features/editor/midiSynth";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api } from "@/services/api";
import type { Project, ProjectScoreResponse, ScoreData, ScoreNote } from "@/types/api";

const osmdSpy = {
  cursorResetCount: 0,
  renderCount: 0,
};

vi.mock("@coderline/alphatab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@coderline/alphatab")>();
  class MockAlphaTabApi {
    score = null;
    tracks = [];
    player = { output: { sampleRate: 44100 } };
    settings = {
      core: {},
      display: {},
      notation: { elements: new Map() },
      player: {},
    };
    updateSettings() {
      // no-op
    }
    renderFinished = { on: () => undefined, off: () => undefined };
    scoreLoaded = { on: () => undefined, off: () => undefined };
    playerReady = { on: () => undefined, off: () => undefined };
    playerStateChanged = { on: () => undefined, off: () => undefined };
    activeBeatsChanged = { on: () => undefined, off: () => undefined };
    beatMouseDown = { on: () => undefined, off: () => undefined };
    error = { on: () => undefined, off: () => undefined };
    load() {
      return true;
    }
    render() {
      // no-op
    }
    destroy() {
      // no-op
    }
  }
  return {
    ...actual,
    AlphaTabApi: MockAlphaTabApi,
  };
});

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockOsmd(container: HTMLElement) {
    let loadedXml = "";
    const instance = {
      Zoom: 1,
      EngravingRules: { RenderChordSymbols: true },
      GraphicSheet: null as unknown,
      cursor: {
        cursorElement: document.createElement("img"),
        show: () => undefined,
        hide: () => undefined,
        reset: () => {
          osmdSpy.cursorResetCount += 1;
        },
        next: () => undefined,
        update: () => undefined,
        GNotesUnderCursor: () => [],
        iterator: { EndReached: true, currentTimeStamp: { RealValue: 0 } },
      },
      load: async (xml: string) => {
        loadedXml = xml;
      },
      render: () => {
        osmdSpy.renderCount += 1;
        container.innerHTML = "";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("id", "osmdSvgPage1");
        svg.setAttribute("viewBox", "0 0 800 400");
        const doc = new DOMParser().parseFromString(loadedXml, "application/xml");
        const measures = Array.from(doc.querySelectorAll("part > measure"));
        const measureList: unknown[][] = [];

        measures.forEach((mEl, mIdx) => {
          const mNum = Number(mEl.getAttribute("number") || String(mIdx + 1));
          const xU = 2 + mIdx * 16;
          const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
          g.setAttribute("class", "vf-stavenote");
          const head = document.createElementNS("http://www.w3.org/2000/svg", "g");
          head.setAttribute("class", "vf-notehead");
          head.setAttribute("data-testid", `mock-note-m${mNum}`);
          Object.defineProperty(head, "getBoundingClientRect", {
            configurable: true,
            value: () => ({
              left: xU * 10 + 16,
              top: 40 + Math.floor(mIdx / 2) * 160,
              right: xU * 10 + 26,
              bottom: 50 + Math.floor(mIdx / 2) * 160,
              width: 10,
              height: 10,
              toJSON: () => ({}),
            }),
          });
          const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
          p.setAttribute("d", "M0 0 L10 0");
          p.setAttribute("fill", "#000000");
          head.appendChild(p);
          g.appendChild(head);
          svg.appendChild(g);

          measureList.push([
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                MeasureNumberXML: mNum,
                measureListIndex: mIdx,
                AbsoluteTimestamp: { RealValue: mIdx },
              },
              ParentMusicSystem: {
                Id: Math.floor(mIdx / 2),
                Parent: { PageNumber: 1 },
                PositionAndShape: {
                  AbsolutePosition: { x: 2, y: 4 + Math.floor(mIdx / 2) * 16 },
                  Size: { width: 60, height: 12 },
                },
              },
              PositionAndShape: {
                AbsolutePosition: { x: xU, y: 4 + Math.floor(mIdx / 2) * 16 },
                Size: { width: 15, height: 6 },
              },
              staffEntries: [
                {
                  getAbsoluteTimestamp: () => ({ RealValue: mIdx }),
                  graphicalVoiceEntries: [
                    {
                      notes: [
                        {
                          vfnoteIndex: 0,
                          getSVGGElement: () => g,
                          getNoteheadSVGs: () => [head],
                          sourceNote: {
                            isRest: () => false,
                            Pitch: { halfTone: 48 },
                            ParentStaffEntry: { ParentStaff: { idInMusicSheet: 0 } },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ]);
        });

        instance.GraphicSheet = { MeasureList: measureList, MusicPages: [{ PageNumber: 1 }] };
        container.appendChild(svg);
      },
      Dispose: () => undefined,
    };
    return instance;
  },
}));

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="3">
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
    <measure number="4">
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

function createMockAudioContext() {
  const oscCalls: Array<{
    startAt: number;
    stopAt: number;
    stoppedEarly: boolean;
    freq: number;
  }> = [];

  const mockGain = () => ({
    gain: {
      value: 1,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const mockCtx = {
    state: "running" as const,
    currentTime: 0,
    sampleRate: 44100,
    destination: {},
    resume: vi.fn(async () => undefined),
    createGain: vi.fn(mockGain),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createConvolver: vi.fn(() => ({
      buffer: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createBuffer: vi.fn(() => ({
      getChannelData: () => new Float32Array(128),
    })),
    createBufferSource: vi.fn(() => ({
      buffer: null,
      connect: vi.fn(),
      start: vi.fn(),
    })),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass",
      frequency: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      const rec = { startAt: 0, stopAt: 0, stoppedEarly: false, freq: 0 };
      oscCalls.push(rec);
      return {
        type: "triangle",
        frequency: {
          setValueAtTime: vi.fn((f: number) => {
            rec.freq = f;
          }),
        },
        connect: vi.fn(),
        start: vi.fn((when = 0) => {
          rec.startAt = when;
        }),
        stop: vi.fn((when?: number) => {
          if (when === undefined) {
            rec.stoppedEarly = true;
          } else {
            rec.stopAt = when;
          }
        }),
        onended: null as (() => void) | null,
      };
    }),
  };

  return { mockCtx, oscCalls };
}

function makeDenseTranscribedNotes(count = 2070, totalDurationSec = 244): ScoreNote[] {
  const notes: ScoreNote[] = [];
  const step = totalDurationSec / count;
  for (let i = 0; i < count; i++) {
    const onset = Number((i * step).toFixed(4));
    notes.push({
      id: `dense-${i}`,
      pitch_midi: 48 + (i % 36),
      onset_sec: onset,
      offset_sec: onset + 0.18,
      velocity: 85,
      track_index: i % 2,
    });
  }
  return notes;
}

describe("AlphaTab / OSMD Renderer Switcher", () => {
  beforeEach(() => {
    osmdSpy.cursorResetCount = 0;
    osmdSpy.renderCount = 0;
  });

  it("shows AlphaTab | OSMD toggle in toolbar, syncs with View menu, enforces AlphaTab read-only, auto-switches on Edit Notation, and clears overlays on switch back", async () => {
    const onXmlChange = vi.fn();
    render(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        defaultEngine="osmd"
        defaultEditMode={false}
        onMusicXmlChange={onXmlChange}
      />,
    );

    await screen.findByTestId("mock-note-m1");

    // 1. Toggle is visible in the top toolbar right beside Inspector / Edit Notation
    const switcher = screen.getByTestId("toolbar-engine-switcher");
    const alphaBtn = within(switcher).getByRole("button", { name: "AlphaTab" });
    const osmdBtn = within(switcher).getByRole("button", { name: "OSMD" });
    expect(osmdBtn).toHaveAttribute("aria-pressed", "true");
    expect(alphaBtn).toHaveAttribute("aria-pressed", "false");

    // 2. Select a notehead in OSMD so an editing overlay & Edit Mode are active
    fireEvent.click(screen.getByTestId("mock-note-m1"));
    expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("mock-note-m1").querySelector("path")?.getAttribute("data-selected-note")).toBe("true");

    // 3. View menu selection reflects OSMD; clicking Guitar Tab View switches cleanly to AlphaTab
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    const osmdMenuItem = screen.getByRole("menuitem", { name: /Sheet Music View \(OSMD\)/i });
    const alphaMenuItem = screen.getByRole("menuitem", { name: /Guitar Tab View \(alphaTab\)/i });
    expect(osmdMenuItem.querySelector("svg")).not.toBeNull();
    expect(alphaMenuItem.querySelector("svg")).toBeNull();

    fireEvent.click(alphaMenuItem);

    // AlphaTab is now active & read-only: toolbar switcher synced, editing toolbar hidden, canonical score untouched
    await waitFor(() => {
      expect(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" })).toHaveAttribute("aria-pressed", "true");
    });
    expect(screen.queryByTestId("notation-edit-toolbar")).toBeNull();
    expect(screen.queryByTestId("selected-measure-highlight")).toBeNull();
    expect(onXmlChange).not.toHaveBeenCalled();

    // 4. Clicking Edit Notation while AlphaTab is active auto-switches to OSMD and enters Edit Mode
    fireEvent.click(screen.getByRole("button", { name: /Edit notation/i }));
    await waitFor(() => {
      expect(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "OSMD" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();
    });

    // 5. Clicking AlphaTab in toolbar exits editing cleanly and clears stale overlays without mutating XML
    await screen.findByTestId("mock-note-m2");
    fireEvent.click(screen.getByTestId("mock-note-m2"));
    fireEvent.click(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }));

    await waitFor(() => {
      expect(screen.queryByTestId("notation-edit-toolbar")).toBeNull();
      expect(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" })).toHaveAttribute("aria-pressed", "true");
    });
    expect(onXmlChange).not.toHaveBeenCalled();
  });
});

describe("Unified Playback, Voice Isolation, Lookahead Scheduling, and Indexing Performance", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("isolates audition voices from continuous playback and uses bounded lookahead scheduling on 2,070+ dense notes", () => {
    vi.useFakeTimers();
    let fakeNowMs = 0;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNowMs);

    const synth = new MidiSynthesizer();
    const { mockCtx, oscCalls } = createMockAudioContext();
    vi.stubGlobal("AudioContext", function MockAudioCtx() {
      return mockCtx;
    });

    const denseNotes = makeDenseTranscribedNotes(2070, 244);
    const onPosition = vi.fn();
    const onEnd = vi.fn();

    synth.start({
      notes: denseNotes,
      fromSec: 0,
      durationSec: 244,
      tempoBpm: 120,
      playbackRate: 1,
      volume: 0.7,
      loop: false,
      metronome: false,
      onPosition,
      onEnd,
    });

    // Bounded lookahead (150ms): must NOT schedule all 2,070 notes synchronously on t=0!
    // ~2070 / 244 * 0.15 ≈ 1-2 notes -> <= 10 oscillators (each note creates 3 harmonic oscs)
    const initialNoteOscCount = oscCalls.length;
    expect(initialNoteOscCount).toBeGreaterThan(0);
    expect(initialNoteOscCount).toBeLessThan(30);

    // Auditioning a note during playback creates audition voices; subsequent audition stops ONLY old audition voices
    synth.auditionNotes([72], { durationSec: 0.2 });
    const afterAudition1Count = oscCalls.length;
    expect(afterAudition1Count).toBe(initialNoteOscCount + 3);

    synth.auditionNotes([74], { durationSec: 0.2 });
    // First audition's 3 oscs were stopped early, second audition's 3 oscs started;
    // ALL scheduled playback oscs must have stoppedEarly === false!
    const playbackOscs = oscCalls.slice(0, initialNoteOscCount);
    const firstAuditionOscs = oscCalls.slice(initialNoteOscCount, afterAudition1Count);
    expect(playbackOscs.every((o) => !o.stoppedEarly)).toBe(true);
    expect(firstAuditionOscs.every((o) => o.stoppedEarly)).toBe(true);

    // Advance 500ms in 25ms steps -> notes schedule smoothly without duplicates or re-triggering
    for (let step = 0; step < 20; step++) {
      fakeNowMs += 25;
      mockCtx.currentTime += 0.025;
      act(() => {
        vi.advanceTimersByTime(25);
      });
    }
    // Check no duplicate scheduling (expected notes in 0..0.65s at ~8.48 notes/sec ≈ 6 notes = 18 playback oscs + 6 audition oscs)
    const totalPlaybackOscsAfter650ms = oscCalls.length - 6;
    expect(totalPlaybackOscsAfter650ms).toBeGreaterThan(initialNoteOscCount);
    expect(totalPlaybackOscsAfter650ms).toBeLessThan(36);

    synth.dispose();
  });

  it("shares a single authoritative playback session across top Transcribed MIDI and Sheet Music transports", async () => {
    const denseNotes = makeDenseTranscribedNotes(2070, 244);
    const project: Project = {
      id: "proj-christmas",
      user_id: "u1",
      title: "Christmas in Our Hearts",
      description: "",
      instrument: "piano",
      transcription_mode: "piano_audio",
      status: "ready",
      duration_seconds: 244,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      media_assets: [],
    };
    const scoreData: ScoreData = {
      title: "Christmas in Our Hearts",
      tempo_bpm: 120,
      tempo_estimated: false,
      time_signature: "4/4",
      time_signature_estimated: false,
      key_signature: "C major",
      key_signature_estimated: false,
      duration_seconds: 244,
      tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "treble", program: 0, muted: false }],
      notes: denseNotes,
      chords: [],
      analysis: { mode: "piano_audio" },
    };
    const scoreResp: ProjectScoreResponse = {
      id: "score-xmas",
      project_id: project.id,
      version: 1,
      score_json: scoreData,
      musicxml: SAMPLE_XML,
      updated_at: "2026-12-01T00:00:00Z",
    };

    vi.spyOn(api, "getProject").mockResolvedValue(project);
    vi.spyOn(api, "listTranscriptions").mockResolvedValue([]);
    vi.spyOn(api, "getWorkerStatus").mockResolvedValue({
      worker_online: true,
      status: "online",
      last_seen_seconds: 1,
      worker_id: "w-1",
      active_job_count: 0,
      queue_depth: 0,
      freshness_threshold_seconds: 30,
    });
    vi.spyOn(api, "getScore").mockResolvedValue(scoreResp);
    vi.spyOn(api, "getLyrics").mockResolvedValue({
      text: "",
      segments: [],
      language: null,
      source_used: "manual",
      demucs_requested: false,
      demucs_fallback_used: false,
      model_name: "manual",
      device: "browser",
      has_word_timestamps: false,
      uncertain_segments: [],
      manually_edited: false,
      updated_at: null,
    });
    vi.spyOn(midiSynth, "preloadPiano").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "needsSamplerWait").mockReturnValue(false);
    const startSpy = vi.spyOn(midiSynth, "start").mockImplementation(() => undefined);
    const stopSpy = vi.spyOn(midiSynth, "stop").mockImplementation(() => undefined);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <MemoryRouter initialEntries={["/projects/proj-christmas"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    await screen.findByTestId("mock-note-m1");
    const topTransport = screen.getByTestId("studio-waveform-container");
    const topPlayBtn = within(topTransport).getByRole("button", { name: /^Play$/i });

    // Start from top Transcribed MIDI transport -> 1 active session; both transports reflect Pause state
    fireEvent.click(topPlayBtn);
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    expect(within(topTransport).getByRole("button", { name: "Pause playback" })).toBeInTheDocument();
    const sheetPlayPauseBtns = screen.getAllByRole("button", { name: "Pause playback" });
    expect(sheetPlayPauseBtns.length).toBeGreaterThanOrEqual(2);

    // Pause from Sheet Music toolbar stops the SAME session without starting a second one
    fireEvent.click(sheetPlayPauseBtns[sheetPlayPauseBtns.length - 1]);
    await waitFor(() => expect(stopSpy).toHaveBeenCalled());
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(within(topTransport).getByRole("button", { name: /^Play$/i })).toBeInTheDocument();
  });

  it("does not re-index rendered score on playback frames and throttles Follow Cursor scrolling", async () => {
    osmdSpy.cursorResetCount = 0;
    const denseNotes = makeDenseTranscribedNotes(2070, 244);

    let clockSec = 0;
    vi.spyOn(midiSynth, "getPlaybackClock").mockImplementation(() => ({
      isPlaying: true,
      currentSec: clockSec,
    }));

    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        notes={denseNotes}
        defaultEngine="osmd"
        isPlaying={false}
        playheadSec={0}
      />,
    );

    await screen.findByTestId("mock-note-m1");
    const scroller = screen.getByTestId("sheet-music-scroll-container");
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
    const scrollToSpy = vi.fn();
    scroller.scrollTo = scrollToSpy;

    // Start playback
    rerender(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        notes={denseNotes}
        defaultEngine="osmd"
        isPlaying={true}
        playheadSec={0}
      />,
    );
    const resetCountAtPlayStart = osmdSpy.cursorResetCount;

    // Pump 10 animation frames across 160ms
    for (let i = 1; i <= 10; i++) {
      clockSec += 0.016;
      const cb = rafCallbacks.shift();
      if (cb) {
        act(() => {
          cb(i * 16);
        });
      }
    }

    // indexRenderedScore (which calls osmd.cursor.reset) must NOT be called during playback frames!
    expect(osmdSpy.cursorResetCount).toBe(resetCountAtPlayStart);
    // Follow Cursor scrollTo must be throttled (at most 1 scroll for the same system across rapid rAF ticks)
    expect(scrollToSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
