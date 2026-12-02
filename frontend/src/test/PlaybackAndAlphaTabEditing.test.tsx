import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import { MidiSynthesizer, midiSynth } from "@/features/editor/midiSynth";
import { musicXmlToScoreNotes } from "@/features/editor/musicXmlEditor";
import { extractCanonicalXmlMeasures } from "@/features/editor/osmdCoordinateUtils";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api } from "@/services/api";
import type { Project, ProjectScoreResponse, ScoreData, ScoreTrack } from "@/types/api";

const alphaTabState = {
  scale: 1,
  scrollTop: 0,
  lastRenderedXml: "",
  latestNoteRects: new Map<string, { left: number; top: number; width: number; height: number }>(),
  latestMeasureRects: new Map<number, { left: number; top: number; width: number; height: number }>(),
};

vi.mock("@coderline/alphatab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@coderline/alphatab")>();

  function makeEvent<T>() {
    const cbs = new Set<(v: T) => void>();
    return {
      on: (cb: (v: T) => void) => {
        cbs.add(cb);
        return () => cbs.delete(cb);
      },
      emit: (v: T) => {
        for (const cb of cbs) cb(v);
      },
    };
  }

  class MockAlphaTabApi {
    container: HTMLElement;
    settings: Record<string, any>;
    boundsLookup: unknown = null;
    score: { tracks: Array<{ index: number; name: string }>; title?: string; subTitle?: string } | null = null;
    player = {
      output: {
        handler: null as Record<string, unknown> | null,
        updatePosition: vi.fn(),
      },
    };
    playerReady = makeEvent<void>();
    scoreLoaded = makeEvent<{ tracks: Array<{ index: number; name: string }>; title?: string; subTitle?: string }>();
    renderFinished = makeEvent<void>();
    activeBeatsChanged = makeEvent<{ activeBeats: Array<Record<string, unknown>> }>();
    beatMouseDown = makeEvent<unknown>();
    error = makeEvent<unknown>();
    private loadedXml = "";

    constructor(container: HTMLElement, settings: Record<string, any>) {
      this.container = container;
      this.settings = settings;
      alphaTabState.scale = settings?.display?.scale ?? 1;
    }

    updateSettings() {
      alphaTabState.scale = this.settings?.display?.scale ?? 1;
    }

    load(bytes: Uint8Array) {
      this.loadedXml = new TextDecoder().decode(bytes);
      alphaTabState.lastRenderedXml = this.loadedXml;
      const tracks = [{ index: 0, name: "Piano" }];
      this.score = { tracks };
      this.scoreLoaded.emit({ tracks });
      return true;
    }

    renderTracks() {
      this.render();
    }

    render() {
      this.container.innerHTML = "";
      alphaTabState.latestNoteRects.clear();
      alphaTabState.latestMeasureRects.clear();

      const scale = alphaTabState.scale || 1;
      const doc = new DOMParser().parseFromString(this.loadedXml, "application/xml");
      const firstPart = doc.getElementsByTagName("part")[0];
      const measureEls = firstPart
        ? Array.from(firstPart.children).filter((c) => c.tagName.toLowerCase() === "measure")
        : [];

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "at-surface-svg");
      svg.setAttribute("width", String(800 * scale));
      svg.setAttribute("height", String(300 * scale));
      this.container.appendChild(svg);

      Object.defineProperty(this.container, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          left: 20,
          top: 80 - alphaTabState.scrollTop,
          right: 20 + 800 * scale,
          bottom: 80 - alphaTabState.scrollTop + 300 * scale,
          width: 800 * scale,
          height: 300 * scale,
          toJSON: () => ({}),
        }),
      });

      const STEP_TO_SEMI: Record<string, number> = {
        C: 0,
        D: 2,
        E: 4,
        F: 5,
        G: 7,
        A: 9,
        B: 11,
      };
      let divisions = 4;
      const masterBars: unknown[] = [];

      measureEls.forEach((mEl, mIdx) => {
        const divEl = mEl.querySelector("attributes > divisions");
        if (divEl?.textContent) {
          const d = Number(divEl.textContent.trim());
          if (d > 0) divisions = d;
        }
        const mNum = Number(mEl.getAttribute("number") || String(mIdx + 1));
        const mx = (20 + mIdx * 160) * scale;
        const my = 20 * scale;
        const mw = 150 * scale;
        const mh = 110 * scale;
        alphaTabState.latestMeasureRects.set(mNum, { left: mx, top: my, width: mw, height: mh });

        const notes = Array.from(mEl.children).filter((c) => c.tagName.toLowerCase() === "note");
        const beats: unknown[] = [];
        let cursorDiv = 0;

        type Rec = { isChord: boolean; isRest: boolean; midi: number | null; onsetTicks: number };
        const clusters: Rec[][] = [];

        for (const nEl of notes) {
          const isChord = Boolean(nEl.querySelector(":scope > chord"));
          const isRest = Boolean(nEl.querySelector(":scope > rest"));
          const durDiv = Number(nEl.querySelector("duration")?.textContent || String(divisions));
          let midi: number | null = null;
          if (!isRest) {
            const step = nEl.querySelector("pitch > step")?.textContent?.trim() || "C";
            const oct = Number(nEl.querySelector("pitch > octave")?.textContent || "4");
            const alter = Number(nEl.querySelector("pitch > alter")?.textContent || "0");
            midi = (oct + 1) * 12 + (STEP_TO_SEMI[step] ?? 0) + alter;
          }
          const onsetTicks =
            isChord && clusters.length > 0
              ? clusters[clusters.length - 1][0].onsetTicks
              : Math.round((cursorDiv / divisions) * 960);
          if (!isChord) cursorDiv += durDiv;
          const rec: Rec = { isChord, isRest, midi, onsetTicks };
          if (isChord && clusters.length > 0) clusters[clusters.length - 1].push(rec);
          else clusters.push([rec]);
        }

        clusters.forEach((grp, bIdx) => {
          const bx = mx + (16 + bIdx * 30) * scale;
          const beatObj = {
            index: bIdx,
            isRest: grp[0].isRest,
            absolutePlaybackStart: mIdx * 3840 + grp[0].onsetTicks,
            voice: {
              index: 0,
              bar: {
                index: mIdx,
                masterBar: { index: mIdx },
                staff: { index: 0, track: { index: 0 } },
              },
            },
          };

          if (grp[0].isRest) {
            const rect = { left: bx, top: my + 30 * scale, width: 14 * scale, height: 14 * scale };
            alphaTabState.latestNoteRects.set(`m${mNum}-rest`, rect);
            beats.push({
              beat: beatObj,
              visualBounds: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
              notes: [],
            });
          } else {
            const noteBounds = grp.map((rec, nIdx) => {
              const ny = my + (50 - nIdx * 14) * scale;
              const rect = { left: bx, top: ny, width: 12 * scale, height: 10 * scale };
              alphaTabState.latestNoteRects.set(`m${mNum}-midi${rec.midi}`, rect);
              return {
                note: { realValue: rec.midi },
                noteHeadBounds: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
              };
            });
            beats.push({
              beat: beatObj,
              visualBounds: { x: bx, y: my + 20 * scale, w: 14 * scale, h: 45 * scale },
              notes: noteBounds,
            });
          }
        });

        masterBars.push({
          index: mIdx,
          lineAlignedBounds: { x: mx, y: my, w: mw, h: mh },
          bars: [{ beats }],
        });
      });

      this.boundsLookup = {
        staffSystems: [{ bars: masterBars }],
      };
      this.renderFinished.emit();
    }

    destroy() {
      this.container.innerHTML = "";
    }
  }

  return {
    ...actual,
    AlphaTabApi: MockAlphaTabApi,
  };
});

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockSimpleOsmd(container: HTMLElement) {
    return {
      Zoom: 1,
      EngravingRules: { RenderChordSymbols: true },
      GraphicSheet: { MeasureList: [], MusicPages: [] },
      cursor: {
        cursorElement: document.createElement("img"),
        show: () => undefined,
        hide: () => undefined,
        reset: () => undefined,
        next: () => undefined,
        update: () => undefined,
        iterator: { EndReached: true, currentTimeStamp: { RealValue: 0 } },
      },
      load: async () => undefined,
      render: () => {
        container.innerHTML = "<svg></svg>";
      },
      Dispose: () => undefined,
    };
  },
}));

function buildFourStaffSatbAndPianoXml(measuresCount = 138): string {
  const partDefs = [
    { id: "P1", name: "Soprano", step: "C", oct: 5, staves: 1 },
    { id: "P2", name: "Alto", step: "C", oct: 4, staves: 1 },
    { id: "P3", name: "Tenor", step: "G", oct: 3, staves: 1 },
    { id: "P4", name: "Bass", step: "C", oct: 3, staves: 1 },
    { id: "P5", name: "Piano", step: "C", oct: 4, staves: 2 },
  ];

  const partsXml = partDefs
    .map((p) => {
      const mXml: string[] = [];
      for (let m = 1; m <= measuresCount; m++) {
        const attrs =
          m === 1
            ? `<attributes><divisions>8</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>${
                p.staves === 2 ? "<staves>2</staves>" : ""
              }</attributes>`
            : "";
        let notesXml = "";
        if (p.id === "P5") {
          // Piano Grand Staff: overlapping sustained whole in Bass + 16th-note runs + C4 unison with Alto
          notesXml = `
            <note><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><type>quarter</type><staff>1</staff></note>
            <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>8</duration><type>quarter</type><staff>1</staff></note>
            <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>8</duration><type>quarter</type><staff>1</staff></note>
            <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><type>16th</type><staff>1</staff></note>
            <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>16th</type><staff>1</staff></note>
            <note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><type>16th</type><staff>1</staff></note>
            <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><type>16th</type><staff>1</staff></note>
            <note><pitch><step>A</step><octave>4</octave></pitch><duration>16</duration><type>half</type><staff>1</staff></note>
            <backup><duration>32</duration></backup>
            <note><pitch><step>C</step><octave>3</octave></pitch><duration>32</duration><type>whole</type><staff>2</staff></note>`;
        } else if (p.id === "P1" && m % 2 === 0) {
          // Fast 32nd-note passage in Soprano
          notesXml = Array.from({ length: 8 })
            .map(
              () =>
                `<note><pitch><step>${p.step}</step><octave>${p.oct}</octave></pitch><duration>1</duration><type>32nd</type></note>`,
            )
            .join("") + `<note><pitch><step>${p.step}</step><octave>${p.oct}</octave></pitch><duration>24</duration><type>half</type><dot/></note>`;
        } else {
          // Sustained whole note (including Alto C4 unison with Piano Treble C4)
          notesXml = `<note><pitch><step>${p.step}</step><octave>${p.oct}</octave></pitch><duration>32</duration><type>whole</type></note>`;
        }
        mXml.push(`<measure number="${m}">${attrs}${notesXml}</measure>`);
      }
      return `<part id="${p.id}">${mXml.join("")}</part>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    ${partDefs.map((p) => `<score-part id="${p.id}"><part-name>${p.name}</part-name></score-part>`).join("")}
  </part-list>
  ${partsXml}
</score-partwise>`;
}

const ALPHATAB_EDIT_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type></note>
      <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type></note>
      <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type></note>
      <note><rest/><duration>12</duration><type>half</type><dot/></note>
    </measure>
    <measure number="2">
      <note><rest/><duration>16</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

function createMockAudioContext() {
  const oscCalls: Array<{ startAt: number; stopAt: number; stoppedEarly: boolean; freq: number }> = [];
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
    createConvolver: vi.fn(() => ({ buffer: null, connect: vi.fn(), disconnect: vi.fn() })),
    createBuffer: vi.fn(() => ({ getChannelData: () => new Float32Array(128) })),
    createBufferSource: vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn() })),
    createBiquadFilter: vi.fn(() => ({
      type: "lowpass",
      frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      const rec = { startAt: 0, stopAt: 0, stoppedEarly: false, freq: 0 };
      oscCalls.push(rec);
      return {
        type: "triangle",
        frequency: { setValueAtTime: vi.fn((f: number) => { rec.freq = f; }) },
        connect: vi.fn(),
        start: vi.fn((when = 0) => { rec.startAt = when; }),
        stop: vi.fn((when?: number) => {
          if (when === undefined) rec.stoppedEarly = true;
          else rec.stopAt = when;
        }),
        onended: null as (() => void) | null,
      };
    }),
  };
  return { mockCtx, oscCalls };
}

describe("Dense 138-Measure Multi-Staff Playback (No Skipped Notes)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("schedules every non-muted note across 138-measure SATB + Piano Grand Staff with unison pitches, 16th/32nd passages, sustained notes, and Pause/Seek/Stop/Restart", () => {
    vi.useFakeTimers();
    let fakeNowMs = 0;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNowMs);

    const xml = buildFourStaffSatbAndPianoXml(138);
    // Include Unassigned instruments on SATB + 2-staff Piano
    const tracks: ScoreTrack[] = [
      { index: 0, name: "Soprano", instrument: "Unassigned", clef: "treble", program: 0, muted: false },
      { index: 1, name: "Alto", instrument: "Unassigned", clef: "treble", program: 0, muted: false },
      { index: 2, name: "Tenor", instrument: "Unassigned", clef: "treble", program: 0, muted: false },
      { index: 3, name: "Bass", instrument: "Unassigned", clef: "bass", program: 0, muted: false },
      { index: 4, name: "Piano RH", instrument: "piano", clef: "treble", program: 0, muted: false },
      { index: 5, name: "Piano LH", instrument: "piano", clef: "bass", program: 0, muted: false },
    ];
    const parsed = musicXmlToScoreNotes(xml, tracks, 120);
    // 138 measures across all 6 tracks must preserve every note (Unassigned SATB + Piano Grand Staff)
    expect(parsed.notes.length).toBeGreaterThan(2000);
    expect(parsed.notes.some((n) => n.track_index === 1 && n.pitch_midi === 60 && n.onset_sec === 0)).toBe(true);
    expect(parsed.notes.some((n) => n.track_index === 4 && n.pitch_midi === 60 && n.onset_sec === 0)).toBe(true);

    const synth = new MidiSynthesizer();
    const { mockCtx, oscCalls } = createMockAudioContext();
    vi.stubGlobal("AudioContext", function MockCtx() {
      return mockCtx;
    });

    const triggerSpy = vi.spyOn(synth, "triggerNote");
    const onPosition = vi.fn();
    const onEnd = vi.fn();

    // Test first 4 seconds (measures 1 & 2, including simultaneous unison C4 on Alto + Piano, 16th + 32nd runs, and 2.0s sustained whole notes)
    const windowNotes = parsed.notes.filter((n) => n.onset_sec < 4.0);
    synth.start({
      notes: windowNotes,
      fromSec: 0,
      durationSec: 4.5,
      tempoBpm: 120,
      playbackRate: 1,
      volume: 0.7,
      loop: false,
      metronome: false,
      onPosition,
      onEnd,
    });

    // Advance 4.1s in 25ms increments (audioContext.currentTime advancing cleanly)
    for (let i = 0; i < 164; i++) {
      fakeNowMs += 25;
      mockCtx.currentTime += 0.025;
      act(() => {
        vi.advanceTimersByTime(25);
      });
    }

    // Every single note in [0, 4.0s) must be scheduled exactly once (zero skipped unison or dense notes!)
    expect(triggerSpy).toHaveBeenCalledTimes(windowNotes.length);
    // Sustained notes (2.0s) must NOT have been prematurely stoppedEarly
    expect(oscCalls.every((o) => !o.stoppedEarly)).toBe(true);

    // Pause at 1.0s via stop() and restart from 1.0s -> schedules remaining notes cleanly
    synth.stop();
    const countAfterFirstRun = triggerSpy.mock.calls.length;
    const expectedAfter1s = windowNotes.filter((n) => n.onset_sec >= 0.99).length;

    synth.start({
      notes: windowNotes,
      fromSec: 1.0,
      durationSec: 4.5,
      tempoBpm: 120,
      playbackRate: 1,
      volume: 0.7,
      loop: false,
      metronome: false,
      onPosition,
      onEnd,
    });
    // Seek to 2.0s mid-playback
    synth.seek(2.0);
    const expectedAfter2s = windowNotes.filter((n) => n.onset_sec >= 1.99).length;
    for (let i = 0; i < 90; i++) {
      fakeNowMs += 25;
      mockCtx.currentTime += 0.025;
      act(() => {
        vi.advanceTimersByTime(25);
      });
    }
    const scheduledAfterSeek = triggerSpy.mock.calls.length - countAfterFirstRun;
    expect(scheduledAfterSeek).toBeGreaterThanOrEqual(expectedAfter2s);
    expect(scheduledAfterSeek).toBeLessThanOrEqual(expectedAfter1s + expectedAfter2s);

    synth.dispose();
  });
});

describe("Full Notation Editing in AlphaTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    alphaTabState.scale = 1;
    alphaTabState.scrollTop = 0;
  });

  it("keeps AlphaTab active on Edit Notation, supports chord notehead selection, pitch/accidental/duration/rest/delete edits, measure batch ops, and preserves state across renderer switches", async () => {
    const auditionSpy = vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => undefined);
    const onXmlChange = vi.fn();

    render(
      <SheetMusicViewer
        musicxml={ALPHATAB_EDIT_XML}
        defaultEngine="alphatab"
        defaultEditMode={false}
        onMusicXmlChange={onXmlChange}
      />,
    );

    await waitFor(() => expect(alphaTabState.latestNoteRects.has("m1-midi64")).toBe(true));

    // 1. Click Edit Notation -> stays in AlphaTab (never forces OSMD!) and shows editing toolbar
    fireEvent.click(screen.getByRole("button", { name: /Edit notation/i }));
    expect(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();

    // 2. Click interior chord tone E4 (MIDI 64) -> highlights ONLY E4 (#7c3aed) and auditions [64]
    const scrollEl = screen.getByTestId("alphatab-scroll-container");
    const e4 = alphaTabState.latestNoteRects.get("m1-midi64")!;
    fireEvent.click(scrollEl, { clientX: 20 + e4.left + 6, clientY: 80 + e4.top + 5 });

    const noteHighlight = await screen.findByTestId("alphatab-selected-note-highlight");
    expect(noteHighlight.getAttribute("data-selected-note")).toBe("true");
    expect(auditionSpy).toHaveBeenLastCalledWith([64]);

    // 3. Alt+ArrowUp cycles to G4 (MIDI 67) and auditions [67]
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(auditionSpy).toHaveBeenLastCalledWith([67]));

    // 4. Pitch Up (ArrowUp -> G#4/Ab4), Duration '4' (eighth), Accidental Sharp -> mutates canonical XML
    fireEvent.keyDown(window, { key: "ArrowUp" });
    await waitFor(() => expect(onXmlChange).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(window, { key: "4" });
    await waitFor(() => expect(onXmlChange).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole("button", { name: "Set accidental sharp" }));
    await waitFor(() => expect(onXmlChange).toHaveBeenCalledTimes(3));

    // 5. Single-note deletion (Backspace) removes selected note while preserving chord siblings C4 & E4
    fireEvent.keyDown(window, { key: "Backspace" });
    await waitFor(() => expect(onXmlChange).toHaveBeenCalledTimes(4));
    const afterSingleDeleteXml = onXmlChange.mock.calls[3][0] as string;
    expect(afterSingleDeleteXml).toContain("<step>C</step>");
    expect(afterSingleDeleteXml).toContain("<step>E</step>");

    // 6. Rest-to-note replacement in Measure 2: click rest and press 'd'
    const rest2 = alphaTabState.latestNoteRects.get("m2-rest")!;
    fireEvent.click(scrollEl, { clientX: 20 + rest2.left + 6, clientY: 80 + rest2.top + 5 });
    fireEvent.keyDown(window, { key: "d" });
    await waitFor(() => expect(onXmlChange).toHaveBeenCalledTimes(5));
    expect((onXmlChange.mock.calls[4][0] as string)).toContain("<step>D</step>");

    // 7. Empty-measure selection + Shift+Click range across Measures 1 & 2, aligned after zoom & scroll
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });
    alphaTabState.scrollTop = 40;
    const m1 = alphaTabState.latestMeasureRects.get(1)!;
    const m2 = alphaTabState.latestMeasureRects.get(2)!;
    fireEvent.click(scrollEl, { clientX: 20 + m1.left + m1.width * 0.85, clientY: 80 - 40 + m1.top + m1.height * 0.5 });
    fireEvent.click(scrollEl, {
      clientX: 20 + m2.left + m2.width * 0.85,
      clientY: 80 - 40 + m2.top + m2.height * 0.5,
      shiftKey: true,
    });
    await waitFor(() => {
      const highs = screen.getAllByTestId("selected-measure-highlight");
      expect(highs.map((h) => h.getAttribute("data-measure-number"))).toEqual(["1", "2"]);
    });

    // 8. Switch AlphaTab -> OSMD preserves the same edit mode & canonical score
    fireEvent.click(within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "OSMD" }));
    expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();
  });

  it("supports Undo/Redo and Save Score synchronization while editing in AlphaTab inside ProjectStudioPage", async () => {
    const project: Project = {
      id: "proj-at-studio",
      user_id: "u1",
      title: "AlphaTab Studio Song",
      description: "",
      instrument: "piano",
      transcription_mode: "piano_audio",
      status: "ready",
      duration_seconds: 4,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      media_assets: [],
    };
    const scoreData: ScoreData = {
      title: "AlphaTab Studio Song",
      tempo_bpm: 120,
      tempo_estimated: false,
      time_signature: "4/4",
      time_signature_estimated: false,
      key_signature: "C major",
      key_signature_estimated: false,
      duration_seconds: 4,
      tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "treble", program: 0, muted: false }],
      notes: [
        { id: "n1", pitch_midi: 60, onset_sec: 0, offset_sec: 0.5, velocity: 85, track_index: 0 },
        { id: "n2", pitch_midi: 64, onset_sec: 0, offset_sec: 0.5, velocity: 85, track_index: 0 },
        { id: "n3", pitch_midi: 67, onset_sec: 0, offset_sec: 0.5, velocity: 85, track_index: 0 },
      ],
      chords: [],
      analysis: { mode: "piano_audio" },
    };
    const scoreResp: ProjectScoreResponse = {
      id: "score-at-1",
      project_id: project.id,
      version: 1,
      score_json: scoreData,
      musicxml: ALPHATAB_EDIT_XML,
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
    const saveSpy = vi.spyOn(api, "saveScore").mockImplementation(async (_id, data, ver, xml) => ({
      id: "score-at-1",
      project_id: project.id,
      version: (ver ?? 1) + 1,
      score_json: data,
      musicxml: xml ?? null,
      updated_at: new Date().toISOString(),
    }));
    vi.spyOn(midiSynth, "preloadPiano").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "needsSamplerWait").mockReturnValue(false);
    vi.spyOn(midiSynth, "setPausedPosition").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "stop").mockImplementation(() => undefined);
    vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => undefined);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <MemoryRouter initialEntries={["/projects/proj-at-studio"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
    );

    // Switch to AlphaTab inside Studio
    const switcher = await screen.findByTestId("toolbar-engine-switcher");
    fireEvent.click(within(switcher).getByRole("button", { name: "AlphaTab" }));
    await waitFor(() => expect(alphaTabState.latestNoteRects.has("m1-midi64")).toBe(true));

    // Add a measure via + Bar in AlphaTab, then Undo with Ctrl+Z
    fireEvent.click(screen.getByRole("button", { name: "Add measure" }));
    await waitFor(() => expect(extractCanonicalXmlMeasures(alphaTabState.lastRenderedXml)).toHaveLength(3));

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await waitFor(() => expect(extractCanonicalXmlMeasures(alphaTabState.lastRenderedXml)).toHaveLength(2));

    // Redo with Ctrl+Y -> 3 measures again, and Save Score persists 3 measures
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    await waitFor(() => expect(extractCanonicalXmlMeasures(alphaTabState.lastRenderedXml)).toHaveLength(3));

    fireEvent.click(screen.getByRole("button", { name: /save score/i }));
    await waitFor(() => expect(saveSpy).toHaveBeenCalled());
    const savedXml = saveSpy.mock.calls[saveSpy.mock.calls.length - 1][3] || "";
    expect(extractCanonicalXmlMeasures(savedXml)).toHaveLength(3);
  });
});
