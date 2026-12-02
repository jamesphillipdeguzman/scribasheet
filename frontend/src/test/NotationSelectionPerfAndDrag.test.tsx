import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MidiSynthesizer, midiSynth } from "@/features/editor/midiSynth";
import * as musicXmlEditor from "@/features/editor/musicXmlEditor";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import type { ScoreNote } from "@/types/api";

if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
  class MockPointerEvent extends MouseEvent {
    pointerId: number;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 1;
    }
  }
  (window as unknown as { PointerEvent: typeof PointerEvent }).PointerEvent =
    MockPointerEvent as unknown as typeof PointerEvent;
}

const perfCounters = {
  osmdRenderCount: 0,
  alphaTabLoadCount: 0,
  alphaTabRenderCount: 0,
};

const mockState = {
  latestOsmdNoteEls: new Map<string, SVGGElement>(),
  latestAlphaTabNoteRects: new Map<string, { left: number; top: number; width: number; height: number }>(),
  scale: 1,
};

vi.mock("opensheetmusicdisplay", () => {
  class MockOSMD {
    container: HTMLElement;
    Zoom = 1;
    GraphicSheet: { MeasureList: unknown[][] } = { MeasureList: [] };
    cursor = {
      hidden: true,
      show: vi.fn(),
      hide: vi.fn(),
      reset: vi.fn(),
      next: vi.fn(),
      CursorElement: null as HTMLElement | null,
      Iterator: {
        EndReached: false,
        currentTimeStamp: { RealValue: 0 },
        CurrentMeasureIndex: 0,
      },
    };
    private xml = "";

    constructor(container: HTMLElement) {
      this.container = container;
    }

    async load(xml: string) {
      this.xml = xml;
    }

    render() {
      perfCounters.osmdRenderCount += 1;
      this.container.innerHTML = "";
      mockState.latestOsmdNoteEls.clear();

      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("width", "1200");
      svg.setAttribute("height", "2400");
      svg.setAttribute("viewBox", "0 0 1200 2400");
      this.container.appendChild(svg);

      const doc = new DOMParser().parseFromString(this.xml, "application/xml");
      const firstPart = doc.getElementsByTagName("part")[0];
      const measureEls = firstPart
        ? Array.from(firstPart.children).filter((c) => c.tagName.toLowerCase() === "measure")
        : [];
      const measureList: unknown[][] = [];

      measureEls.forEach((mEl, mIdx) => {
        const mNum = Number.parseInt(mEl.getAttribute("number") || String(mIdx + 1), 10);
        const sysIdx = Math.floor(mIdx / 4);
        const colIdx = mIdx % 4;
        const left = 20 + colIdx * 280;
        const trebleTop = 40 + sysIdx * 180;
        const bassTop = trebleTop + 70;

        const gMeasure = document.createElementNS(ns, "g");
        gMeasure.setAttribute("class", "vf-measure");
        svg.appendChild(gMeasure);

        const trebleVoiceEntries: unknown[] = [];
        const bassVoiceEntries: unknown[] = [];

        const noteEls = Array.from(mEl.children).filter((c) => c.tagName.toLowerCase() === "note");
        const pcMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
        let trebleIdx = 0;
        let bassIdx = 0;
        noteEls.forEach((nEl, nIdx) => {
          const staff = Number.parseInt(nEl.getElementsByTagName("staff")[0]?.textContent || "1", 10);
          const isBass = staff === 2;
          const voice = nEl.getElementsByTagName("voice")[0]?.textContent?.trim() || (isBass ? "5" : "1");
          const isChord = nEl.getElementsByTagName("chord").length > 0;
          const pitchEl = nEl.getElementsByTagName("pitch")[0];
          let pitchMidi: number | null = null;
          if (pitchEl) {
            const step = (pitchEl.getElementsByTagName("step")[0]?.textContent || "C").trim();
            const octave = Number.parseInt(pitchEl.getElementsByTagName("octave")[0]?.textContent || "4", 10);
            const alter = Number.parseInt(pitchEl.getElementsByTagName("alter")[0]?.textContent || "0", 10) || 0;
            pitchMidi = (octave + 1) * 12 + (pcMap[step] ?? 0) + alter;
          }
          const idxInStaff = isBass ? bassIdx : trebleIdx;
          const onsetWhole = (Math.floor((isChord ? Math.max(0, idxInStaff - 1) : idxInStaff) / 2) * 0.25) % 1;
          if (isBass) bassIdx += 1;
          else trebleIdx += 1;

          const x = left + 20 + Math.round(onsetWhole * 160);
          const y = (isBass ? bassTop : trebleTop) + (nIdx % 4) * 8;

          const gStaveNote = document.createElementNS(ns, "g");
          gStaveNote.setAttribute("class", "vf-stavenote");
          const gNoteHead = document.createElementNS(ns, "g");
          gNoteHead.setAttribute("class", "vf-notehead");
          const path = document.createElementNS(ns, "path");
          path.setAttribute("fill", "#111827");
          path.setAttribute("d", `M ${x} ${y} l 10 0 l 0 8 l -10 0 z`);
          gNoteHead.appendChild(path);
          gStaveNote.appendChild(gNoteHead);
          gMeasure.appendChild(gStaveNote);

          const rect = {
            left: x * this.Zoom,
            top: y * this.Zoom,
            right: (x + 12) * this.Zoom,
            bottom: (y + 10) * this.Zoom,
            width: 12 * this.Zoom,
            height: 10 * this.Zoom,
            x: x * this.Zoom,
            y: y * this.Zoom,
            toJSON: () => ({}),
          };
          gNoteHead.getBoundingClientRect = () => rect as DOMRect;
          gStaveNote.getBoundingClientRect = () => rect as DOMRect;
          path.getBoundingClientRect = () => rect as DOMRect;

          const key = `${mNum}:${staff}:${idxInStaff}`;
          mockState.latestOsmdNoteEls.set(key, gNoteHead);

          const gNote = {
            sourceNote: {
              Pitch: pitchMidi !== null ? { halfTone: pitchMidi - 12, getHalfTone: () => pitchMidi! - 12 } : null,
              isRest: () => pitchMidi === null,
              Length: { RealValue: 0.25 },
              VoiceEntry: {
                ParentVoice: { VoiceId: Number.parseInt(voice, 10) || 1 },
              },
            },
            PositionAndShape: {
              AbsolutePosition: { x: x / 10, y: y / 10 },
              BorderTop: -0.5,
              BorderBottom: 0.5,
              BorderLeft: -0.5,
              BorderRight: 0.5,
            },
            getSVGGElement: () => gNoteHead,
          };

          const entry = {
            parentVoiceEntry: {
              Timestamp: { RealValue: onsetWhole },
            },
            notes: [gNote],
          };
          if (isBass) bassVoiceEntries.push(entry);
          else trebleVoiceEntries.push(entry);
        });

        const makeStaffMeasure = (yTop: number, entries: unknown[]) => ({
          MeasureNumber: mNum,
          PositionAndShape: {
            AbsolutePosition: { x: left / 10, y: yTop / 10 },
            Size: { width: 26, height: 4 },
            BorderTop: 0,
            BorderBottom: 4,
            BorderLeft: 0,
            BorderRight: 26,
          },
          ParentStaff: { idInMusicSheet: isBassOrTreble(yTop, bassTop) },
          ParentStaffLine: {
            PositionAndShape: {
              AbsolutePosition: { x: 2, y: trebleTop / 10 },
              Size: { width: 112, height: 14 },
              BorderTop: 0,
              BorderBottom: 14,
            },
          },
          staffEntries: [{ graphicalVoiceEntries: entries }],
        });

        measureList.push([
          makeStaffMeasure(trebleTop, trebleVoiceEntries),
          makeStaffMeasure(bassTop, bassVoiceEntries),
        ]);
      });

      this.GraphicSheet = { MeasureList: measureList };
    }
  }

  function isBassOrTreble(yTop: number, bassTop: number) {
    return yTop === bassTop ? 1 : 0;
  }

  return { OpenSheetMusicDisplay: MockOSMD };
});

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
    score: { tracks: Array<{ index: number; name: string }> } | null = null;
    player = {
      output: { handler: null, updatePosition: vi.fn() },
    };
    playerReady = makeEvent<void>();
    scoreLoaded = makeEvent<{ tracks: Array<{ index: number; name: string }> }>();
    renderFinished = makeEvent<void>();
    activeBeatsChanged = makeEvent<{ activeBeats: Array<Record<string, unknown>> }>();
    beatMouseDown = makeEvent<unknown>();
    error = makeEvent<unknown>();
    private loadedXml = "";

    constructor(container: HTMLElement, settings: Record<string, any>) {
      this.container = container;
      this.settings = settings;
      mockState.scale = settings?.display?.scale ?? 1;
    }

    updateSettings() {
      mockState.scale = this.settings?.display?.scale ?? 1;
    }

    load(bytes: Uint8Array) {
      perfCounters.alphaTabLoadCount += 1;
      this.loadedXml = new TextDecoder().decode(bytes);
      const tracks = [{ index: 0, name: "Piano" }];
      this.score = { tracks };
      this.scoreLoaded.emit({ tracks });
      return true;
    }

    renderTracks() {
      this.render();
    }

    render() {
      perfCounters.alphaTabRenderCount += 1;
      this.container.innerHTML = "";
      mockState.latestAlphaTabNoteRects.clear();

      const scale = mockState.scale || 1;
      const doc = new DOMParser().parseFromString(this.loadedXml, "application/xml");
      const firstPart = doc.getElementsByTagName("part")[0];
      const measureEls = firstPart
        ? Array.from(firstPart.children).filter((c) => c.tagName.toLowerCase() === "measure")
        : [];

      const staffSystems: unknown[] = [];
      for (let i = 0; i < measureEls.length; i++) {
        const mEl = measureEls[i];
        const mNum = Number.parseInt(mEl.getAttribute("number") || String(i + 1), 10);
        const sysIdx = Math.floor(i / 4);
        const colIdx = i % 4;
        const left = (20 + colIdx * 280) * scale;
        const top = (40 + sysIdx * 180) * scale;
        const width = 270 * scale;
        const height = 140 * scale;

        const trebleBeats: unknown[] = [];
        const bassBeats: unknown[] = [];
        const noteEls = Array.from(mEl.children).filter((c) => c.tagName.toLowerCase() === "note");
        let nCursor = 0;
        for (const nEl of noteEls) {
          const staff = Number.parseInt(nEl.getElementsByTagName("staff")[0]?.textContent || "1", 10);
          const pitchEl = nEl.getElementsByTagName("pitch")[0];
          if (!pitchEl) continue;
          const step = (pitchEl.getElementsByTagName("step")[0]?.textContent || "C").trim();
          const octave = Number.parseInt(pitchEl.getElementsByTagName("octave")[0]?.textContent || "4", 10);
          const alter = Number.parseInt(pitchEl.getElementsByTagName("alter")[0]?.textContent || "0", 10) || 0;
          const pcMap: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
          const realValue = (octave + 1) * 12 + (pcMap[step] ?? 0) + alter;

          const x = left + 20 + (nCursor % 4) * 45 * scale;
          const y = top + (staff === 2 ? 85 : 20) * scale + (nCursor % 4) * 8 * scale;
          const rect = { x, y, w: 12 * scale, h: 10 * scale };
          mockState.latestAlphaTabNoteRects.set(`${mNum}:${staff}:${nCursor}`, {
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
          });
          const beatObj = {
            beat: {
              playbackStart: Math.floor(nCursor / 4) * 960,
              playbackDuration: 960,
              isRest: false,
              voice: { index: 0 },
            },
            notes: [
              {
                note: { realValue, isRest: false },
                noteHeadBounds: rect,
              },
            ],
          };
          if (staff === 2) bassBeats.push(beatObj);
          else trebleBeats.push(beatObj);
          nCursor += 1;
        }

        const mb = {
          index: i,
          visualBounds: { x: left, y: top, w: width, h: height },
          realBounds: { x: left, y: top, w: width, h: height },
          bars: [
            {
              staffIndex: 0,
              visualBounds: { x: left, y: top, w: width, h: 65 * scale },
              beats: trebleBeats,
            },
            {
              staffIndex: 1,
              visualBounds: { x: left, y: top + 70 * scale, w: width, h: 65 * scale },
              beats: bassBeats,
            },
          ],
        };
        if (!staffSystems[sysIdx]) {
          staffSystems[sysIdx] = {
            visualBounds: { x: 10 * scale, y: top, w: 1140 * scale, h: height },
            bars: [],
          };
        }
        (staffSystems[sysIdx] as { bars: unknown[] }).bars.push(mb);
      }

      this.boundsLookup = { staffSystems };
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this.container.appendChild(svg);
      this.container.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 1200, height: 6400, right: 1200, bottom: 6400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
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

/**
 * Build a realistic 138-measure Grand Staff score with 16 pitched notes/measure = 2,208 notes.
 * Measure 1 contains a stacked Treble chord (E4, G4, B4) for chord-isolation drag tests.
 */
function buildLargeGrandStaffXml(measureCount = 138): string {
  const measures: string[] = [];
  for (let m = 1; m <= measureCount; m++) {
    const attrBlock =
      m === 1
        ? `<attributes>
            <divisions>4</divisions>
            <key><fifths>0</fifths></key>
            <time><beats>4</beats><beat-type>4</beat-type></time>
            <staves>2</staves>
            <clef number="1"><sign>G</sign><line>2</line></clef>
            <clef number="2"><sign>F</sign><line>4</line></clef>
          </attributes>
          <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>`
        : "";

    const trebleNotes =
      m === 1
        ? `
          <note><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <note><chord/><pitch><step>B</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
          <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration><voice>1</voice><type>16th</type><staff>1</staff></note>`
        : `
          <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>D</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>
          <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>eighth</type><staff>1</staff></note>`;

    const bassNotes = `
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>D</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>E</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>F</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>A</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>B</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>5</voice><type>eighth</type><staff>2</staff></note>`;

    measures.push(
      `<measure number="${m}">${attrBlock}${trebleNotes}<backup><duration>16</duration></backup>${bassNotes}</measure>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">${measures.join("\n")}</part>
</score-partwise>`;
}

const LARGE_XML = buildLargeGrandStaffXml(138);
const EMPTY_NOTES: ScoreNote[] = [];

describe("2,208-Note Grand Staff Selection Performance, Hover, Pitch Drag & Note Input", () => {
  beforeEach(() => {
    perfCounters.osmdRenderCount = 0;
    perfCounters.alphaTabLoadCount = 0;
    perfCounters.alphaTabRenderCount = 0;
    window.localStorage?.clear?.();
    vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => {});
    vi.spyOn(midiSynth, "startSustainedNote").mockImplementation(() => {});
    vi.spyOn(midiSynth, "stopSustainedNote").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it(
    "selects and hovers notes on a 138-measure / 2,208-note score without OSMD render(), AlphaTab load(), or musicXmlToScoreNotes()",
    async () => {
    const parseNotesSpy = vi.spyOn(musicXmlEditor, "musicXmlToScoreNotes");
    const onXmlChange = vi.fn();

    render(
      <SheetMusicViewer
        musicxml={LARGE_XML}
        notes={EMPTY_NOTES}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={onXmlChange}
      />,
    );

    await waitFor(() => {
      expect(perfCounters.osmdRenderCount).toBe(1);
      expect(screen.queryByText("Rendering notation...")).toBeNull();
    });

    const rendersBefore = perfCounters.osmdRenderCount;
    const loadsBefore = perfCounters.alphaTabLoadCount;
    const parseCallsBefore = parseNotesSpy.mock.calls.length;

    const scrollContainer = screen.getByTestId("sheet-music-scroll-container");
    const note1 = mockState.latestOsmdNoteEls.get("1:1:0")!;
    const note2 = mockState.latestOsmdNoteEls.get("120:1:2")!;
    expect(note1).toBeTruthy();
    expect(note2).toBeTruthy();

    // Hover note 1 -> note 2
    const hoverStart = performance.now();
    fireEvent.pointerMove(scrollContainer, { clientX: 44, clientY: 44, pointerId: 1 });
    fireEvent.pointerMove(scrollContainer, { clientX: 600, clientY: 500, pointerId: 1 });
    const hoverDurationMs = performance.now() - hoverStart;

    // Click note 1 (initializes read-only XML cache) then note 2 (uses cached XML index)
    const select1Start = performance.now();
    fireEvent.click(note1, { clientX: 44, clientY: 44 });
    const select1DurationMs = performance.now() - select1Start;

    const select2Start = performance.now();
    fireEvent.click(note2, { clientX: 250, clientY: 50 });
    const select2DurationMs = performance.now() - select2Start;

    expect(perfCounters.osmdRenderCount).toBe(rendersBefore);
    expect(perfCounters.alphaTabLoadCount).toBe(loadsBefore);
    expect(parseNotesSpy.mock.calls.length).toBe(parseCallsBefore);
    expect(onXmlChange).not.toHaveBeenCalled();
    expect(note2.getAttribute("data-selected-notehead")).toBe("true");
    expect(screen.getByTestId("note-drag-affordance")).toHaveTextContent("Drag ↕ to change pitch");

    console.info(
      `[Perf 2,208 notes OSMD] hover=${hoverDurationMs.toFixed(2)}ms select1=${select1DurationMs.toFixed(2)}ms select2_cached=${select2DurationMs.toFixed(2)}ms renders=${perfCounters.osmdRenderCount}`,
    );
  }, 25000);

  it(
    "previews pitch drag in OSMD without XML mutation, commits 4-step drag once on pointerup, isolates chord siblings, and cancels cleanly on Escape",
    async () => {
    let currentXml = LARGE_XML;
    const undoStack: string[] = [];
    const onXmlChange = vi.fn((nextXml: string) => {
      undoStack.push(currentXml);
      currentXml = nextXml;
    });

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={currentXml}
        notes={EMPTY_NOTES}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={onXmlChange}
      />,
    );

    await waitFor(() => {
      expect(mockState.latestOsmdNoteEls.get("1:1:0")).toBeTruthy();
      expect(screen.queryByText("Rendering notation...")).toBeNull();
    });

    const scrollContainer = screen.getByTestId("sheet-music-scroll-container");
    const bottomChordNote = mockState.latestOsmdNoteEls.get("1:1:0")!; // E4 in (E4, G4, B4) chord
    const rect = bottomChordNote.getBoundingClientRect();
    const startX = rect.left + 4;
    const startY = rect.top + 4;

    const rendersBeforeDrag = perfCounters.osmdRenderCount;

    // 1. Pointerdown + Escape cancellation restores transform and leaves XML untouched
    fireEvent.pointerDown(bottomChordNote, { clientX: startX, clientY: startY, button: 0, pointerId: 1 });
    fireEvent.pointerMove(scrollContainer, { clientX: startX, clientY: startY - 20, pointerId: 1 });
    expect(bottomChordNote.style.transform).toContain("translateY(");
    expect(screen.getByTestId("staff-drag-pitch-tooltip")).toHaveTextContent("E4 →");
    expect(onXmlChange).not.toHaveBeenCalled();
    expect(perfCounters.osmdRenderCount).toBe(rendersBeforeDrag);

    fireEvent.keyDown(scrollContainer, { key: "Escape" });
    expect(bottomChordNote.style.transform).toBe("");
    expect(onXmlChange).not.toHaveBeenCalled();

    // 2. Dragging 4 diatonic staff steps up (4 * 5px = 20px at default lineSpacingPx=10 -> stepPx=5): E4 -> B4
    const moveStart = performance.now();
    fireEvent.pointerDown(bottomChordNote, { clientX: startX, clientY: startY, button: 0, pointerId: 2 });
    fireEvent.pointerMove(scrollContainer, { clientX: startX, clientY: startY - 20, pointerId: 2 });
    const moveDurationMs = performance.now() - moveStart;
    expect(screen.getByTestId("staff-drag-pitch-tooltip")).toHaveTextContent("E4 → B4");
    expect(onXmlChange).not.toHaveBeenCalled();

    const upStart = performance.now();
    fireEvent.pointerUp(scrollContainer, { clientX: startX, clientY: startY - 20, pointerId: 2 });
    const upDurationMs = performance.now() - upStart;

    expect(onXmlChange).toHaveBeenCalledTimes(1);
    expect(undoStack).toHaveLength(1);
    const updatedNotes = musicXmlEditor.musicXmlToScoreNotes(currentXml, [], 120).notes;
    // Neighboring chord notes G4 (67) and B4 (71) remain intact, dragged E4 (64) became B4 (71)
    const m1Pitches = updatedNotes.filter((n) => n.onset_sec === 0 && n.track_index === 0).map((n) => n.pitch_midi);
    expect(m1Pitches).toEqual(expect.arrayContaining([67, 71]));
    expect(m1Pitches).not.toContain(64);

    rerender(
      <SheetMusicViewer
        musicxml={currentXml}
        notes={EMPTY_NOTES}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={onXmlChange}
      />,
    );

    console.info(
      `[Perf 2,208 notes OSMD drag] move=${moveDurationMs.toFixed(2)}ms up=${upDurationMs.toFixed(2)}ms`,
    );
  }, 25000);

  it(
    "supports Note Input (N) preserving existing selection, selecting active measure note when empty, and dragging in AlphaTab",
    async () => {
    let currentXml = LARGE_XML;
    const onXmlChange = vi.fn((nextXml: string) => {
      currentXml = nextXml;
    });

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={currentXml}
        notes={EMPTY_NOTES}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={onXmlChange}
      />,
    );

    await waitFor(() => {
      expect(mockState.latestOsmdNoteEls.get("1:1:0")).toBeTruthy();
      expect(screen.queryByText("Rendering notation...")).toBeNull();
    });

    const scrollContainer = screen.getByTestId("sheet-music-scroll-container");
    const note1 = mockState.latestOsmdNoteEls.get("1:1:0")!;
    fireEvent.click(note1, { clientX: 44, clientY: 44 });
    expect(note1.getAttribute("data-selected-notehead")).toBe("true");

    // Pressing N preserves the selected note and displays the drag-ready affordance immediately
    fireEvent.keyDown(scrollContainer, { key: "n" });
    expect(note1.getAttribute("data-selected-notehead")).toBe("true");
    expect(screen.getByTestId("note-drag-affordance")).toHaveTextContent("Drag ↕ to change pitch");

    // Clear selection with Escape (first Escape exits Note Input, second clears selection)
    fireEvent.keyDown(scrollContainer, { key: "Escape" });
    fireEvent.keyDown(scrollContainer, { key: "Escape" });
    expect(screen.queryByTestId("note-drag-affordance")).toBeNull();

    // Pressing N with no selection selects the active cursor measure's note automatically
    fireEvent.keyDown(scrollContainer, { key: "n" });
    expect(screen.getByTestId("note-drag-affordance")).toBeInTheDocument();

    // Switch to AlphaTab and verify hover + pitch drag commit + playback isolation
    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );
    await waitFor(() => {
      expect(perfCounters.alphaTabRenderCount).toBeGreaterThanOrEqual(1);
    });

    const loadsBeforeClick = perfCounters.alphaTabLoadCount;
    const atContainer = screen.getByTestId("alphatab-surface").parentElement!.parentElement!;
    const noteRect = mockState.latestAlphaTabNoteRects.get("1:1:0")!;
    const cx = noteRect.left + noteRect.width / 2;
    const cy = noteRect.top + noteRect.height / 2;

    // Hover & click in AlphaTab without triggering reload
    fireEvent.pointerMove(atContainer, { clientX: cx, clientY: cy, pointerId: 3 });
    expect(screen.getByTestId("alphatab-hovered-note-ring")).toBeInTheDocument();
    fireEvent.click(atContainer, { clientX: cx, clientY: cy });
    expect(perfCounters.alphaTabLoadCount).toBe(loadsBeforeClick);

    // Drag in AlphaTab 2 staff steps up (E4 -> G4)
    fireEvent.pointerDown(atContainer, { clientX: cx, clientY: cy, button: 0, pointerId: 4 });
    fireEvent.pointerMove(atContainer, { clientX: cx, clientY: cy - 10, pointerId: 4 });
    expect(screen.getByTestId("alphatab-drag-preview-note")).toBeInTheDocument();
    expect(screen.getByTestId("staff-drag-pitch-tooltip")).toHaveTextContent("E4 → G4");
    fireEvent.pointerUp(atContainer, { clientX: cx, clientY: cy - 10, pointerId: 4 });

    expect(onXmlChange).toHaveBeenCalledTimes(1);
    rerender(
      <SheetMusicViewer
        musicxml={currentXml}
        notes={EMPTY_NOTES}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={onXmlChange}
      />,
    );

    // Auditioning during drag never interrupts an active MidiSynthesizer playback loop
    const origAudioCtx = (window as unknown as { AudioContext?: unknown }).AudioContext;
    const makeMockNode = () => ({
      connect: vi.fn(),
      disconnect: vi.fn(),
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        cancelScheduledValues: vi.fn(),
      },
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      type: "triangle",
      frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      start: vi.fn(),
      stop: vi.fn(),
      onended: null,
    });
    (window as unknown as { AudioContext: unknown }).AudioContext = function MockAudioCtx() {
      return {
        currentTime: 0,
        sampleRate: 44100,
        state: "running",
        destination: makeMockNode(),
        resume: vi.fn().mockResolvedValue(undefined),
        createGain: vi.fn(makeMockNode),
        createDynamicsCompressor: vi.fn(makeMockNode),
        createConvolver: vi.fn(makeMockNode),
        createBuffer: vi.fn(() => ({ getChannelData: () => new Float32Array(128) })),
        createBiquadFilter: vi.fn(makeMockNode),
        createOscillator: vi.fn(makeMockNode),
      };
    };

    const synth = new MidiSynthesizer();
    try {
      synth.start({
        notes: [
          { id: "p1", pitch_midi: 60, onset_sec: 0, offset_sec: 2, velocity: 80, track_index: 0 },
        ],
        fromSec: 0,
        durationSec: 2,
        tempoBpm: 120,
        playbackRate: 1,
        volume: 0.8,
        loop: false,
        metronome: false,
        onPosition: vi.fn(),
        onEnd: vi.fn(),
      });
      synth.startSustainedNote(67, 82, 0.75, 0);
      synth.stopSustainedNote(67);
      expect(synth.getPlaybackClock().isPlaying).toBe(true);
    } finally {
      synth.dispose();
      (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioCtx;
    }
  }, 30000);
});
