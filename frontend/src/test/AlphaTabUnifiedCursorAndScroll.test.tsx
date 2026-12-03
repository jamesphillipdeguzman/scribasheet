import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractAlphaTabGeometry } from "@/features/editor/alphaTabCoordinateUtils";
import { AlphaTabSheetViewer } from "@/features/editor/AlphaTabSheetViewer";
import { midiSynth } from "@/features/editor/midiSynth";
import { buildMusicXmlTimeline } from "@/features/editor/musicXmlTimeline";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import type { PlaybackSequence } from "@/features/editor/playbackSequence";

function parseTranslate3d(el: HTMLElement): { x: number; y: number } {
  const m = /translate3d\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px\s*,\s*([-\d.]+)(?:px)?\s*\)/i.exec(
    el.style.transform || "",
  );
  if (m) {
    return { x: Number.parseFloat(m[1]), y: Number.parseFloat(m[2]) };
  }
  return {
    x: Number.parseFloat(el.style.left || "0"),
    y: Number.parseFloat(el.style.top || "0"),
  };
}

const mockClock = { isPlaying: false, currentSec: 0 };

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
      update: vi.fn(),
      GNotesUnderCursor: () => [],
      cursorElement: null as HTMLElement | null,
      iterator: { EndReached: false, currentTimeStamp: { RealValue: 0 }, CurrentMeasureIndex: 0 },
    };
    private xml = "";
    constructor(container: HTMLElement) {
      this.container = container;
      const el = document.createElement("img");
      Object.defineProperty(el, "offsetLeft", { value: 40, configurable: true });
      Object.defineProperty(el, "offsetTop", { value: 40, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: 140, configurable: true });
      this.cursor.cursorElement = el;
    }
    async load(xml: string) {
      this.xml = xml;
    }
    render() {
      this.container.innerHTML = "";
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("width", "1200");
      svg.setAttribute("height", "4800");
      this.container.appendChild(svg);

      const doc = new DOMParser().parseFromString(this.xml, "application/xml");
      const measureEls = Array.from(doc.getElementsByTagName("measure"));
      const measureList: unknown[][] = [];

      measureEls.forEach((mEl, mIdx) => {
        const mNum = Number.parseInt(mEl.getAttribute("number") || String(mIdx + 1), 10);
        const sysIdx = Math.floor(mIdx / 4);
        const colIdx = mIdx % 4;
        const left = 20 + colIdx * 280;
        const trebleTop = 40 + sysIdx * 180;
        const bassTop = trebleTop + 70;

        const gNoteHead = document.createElementNS(ns, "g");
        gNoteHead.setAttribute("class", "vf-notehead");
        gNoteHead.getBoundingClientRect = () =>
          ({
            left: left + 20,
            top: trebleTop + 10,
            right: left + 32,
            bottom: trebleTop + 20,
            width: 12,
            height: 10,
            x: left + 20,
            y: trebleTop + 10,
            toJSON: () => ({}),
          }) as DOMRect;
        svg.appendChild(gNoteHead);

        const gNote = {
          sourceNote: {
            Pitch: { halfTone: 48 },
            isRest: () => false,
            Length: { RealValue: 1 },
          },
          PositionAndShape: {
            AbsolutePosition: { x: (left + 20) / 10, y: trebleTop / 10 },
            BorderTop: -0.5,
            BorderBottom: 0.5,
            BorderLeft: -0.5,
            BorderRight: 0.5,
          },
          getSVGGElement: () => gNoteHead,
        };

        const makeStaff = (yTop: number, idInSheet: number) => ({
          MeasureNumber: mNum,
          PositionAndShape: {
            AbsolutePosition: { x: left / 10, y: yTop / 10 },
            Size: { width: 26, height: 5 },
            BorderTop: 0,
            BorderBottom: 5,
            BorderLeft: 0,
            BorderRight: 26,
          },
          ParentStaff: { idInMusicSheet: idInSheet },
          ParentStaffLine: {
            PositionAndShape: {
              AbsolutePosition: { x: 2, y: trebleTop / 10 },
              Size: { width: 112, height: 14 },
              BorderTop: 0,
              BorderBottom: 14,
            },
          },
          staffEntries: [
            {
              graphicalVoiceEntries: [
                {
                  parentVoiceEntry: { Timestamp: { RealValue: 0 } },
                  notes: idInSheet === 0 ? [gNote] : [],
                },
              ],
            },
          ],
        });

        measureList.push([makeStaff(trebleTop, 0), makeStaff(bassTop, 1)]);
      });
      this.GraphicSheet = { MeasureList: measureList };
    }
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
    score = { tracks: [{ index: 0, name: "Piano" }] };
    player = { output: { handler: null, updatePosition: vi.fn() } };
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
    }
    updateSettings() {}
    load(bytes: Uint8Array) {
      this.loadedXml = new TextDecoder().decode(bytes);
      this.scoreLoaded.emit({ tracks: [{ index: 0, name: "Piano" }] });
      return true;
    }
    renderTracks() {
      this.render();
    }
    render() {
      this.container.innerHTML = "";
      const doc = new DOMParser().parseFromString(this.loadedXml, "application/xml");
      const measureEls = Array.from(doc.getElementsByTagName("measure"));
      const staffSystems: Array<{ visualBounds: Record<string, number>; bars: unknown[] }> = [];

      measureEls.forEach((_mEl, i) => {
        const sysIdx = Math.floor(i / 4);
        const colIdx = i % 4;
        const left = 20 + colIdx * 280;
        const top = 40 + sysIdx * 180;
        const width = 260;
        const height = 140;

        if (!staffSystems[sysIdx]) {
          staffSystems[sysIdx] = {
            visualBounds: { x: 10, y: top, w: 1140, h: height },
            bars: [],
          };
        }
        const barTicks = 3840;
        const mb = {
          index: i,
          visualBounds: { x: left, y: top, w: width, h: height },
          realBounds: { x: left, y: top, w: width, h: height },
          bars: [
            {
              staffIndex: 0,
              beats: [
                {
                  beat: {
                    absolutePlaybackStart: i * barTicks,
                    isRest: false,
                    voice: { index: 0 },
                  },
                  visualBounds: { x: left + 20, y: top + 10, w: 18, h: 40 },
                  notes: [{ note: { realValue: 60 }, noteHeadBounds: { x: left + 20, y: top + 20, w: 10, h: 8 } }],
                },
                {
                  beat: {
                    absolutePlaybackStart: i * barTicks + 1920,
                    isRest: false,
                    voice: { index: 0 },
                  },
                  visualBounds: { x: left + 140, y: top + 10, w: 18, h: 40 },
                  notes: [{ note: { realValue: 64 }, noteHeadBounds: { x: left + 140, y: top + 20, w: 10, h: 8 } }],
                },
              ],
            },
          ],
        };
        staffSystems[sysIdx].bars.push(mb);
      });

      this.boundsLookup = { staffSystems };
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this.container.appendChild(svg);
      this.renderFinished.emit();
    }
    destroy() {
      this.container.innerHTML = "";
    }
  }
  return { ...actual, AlphaTabApi: MockAlphaTabApi };
});

function build132MeasureXml(): string {
  const measures = Array.from({ length: 132 }, (_, idx) => {
    const m = idx + 1;
    const attrs =
      m === 1
        ? `<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`
        : "";
    return `<measure number="${m}">${attrs}
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
    </measure>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">${measures.join("")}</part>
</score-partwise>`;
}

const LONG_XML = build132MeasureXml();

describe("Unified AlphaTab & OSMD Playback Cursor and Follow Cursor Auto-Scroll", () => {
  beforeEach(() => {
    mockClock.isPlaying = false;
    mockClock.currentSec = 0;
    vi.spyOn(midiSynth, "getPlaybackClock").mockImplementation(() => ({
      isPlaying: mockClock.isPlaying,
      currentSec: mockClock.currentSec,
    }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("suppresses default AlphaTab block cursors, renders OSMD-matching 3px blue line spanning active system, and interpolates across playback & seek", async () => {
    const { rerender } = render(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={0} isPlaying={false} />,
    );

    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );

    const viewer = await screen.findByTestId("alphatab-sheet-music-viewer");
    const styleTag = viewer.querySelector("style");
    expect(styleTag?.textContent).toContain(".at-cursor-bar, .at-cursor-beat");
    expect(styleTag?.textContent).toContain("display: none !important");

    const playhead = await screen.findByTestId("sheet-music-playhead");
    expect(playhead.style.width).toBe("3px");
    expect(playhead.style.backgroundColor).toBe("rgb(59, 130, 246)");
    expect(playhead.style.boxShadow).toContain("rgba(59, 130, 246, 0.75)");
    expect(playhead.style.transition).toBe("none");
    expect(parseTranslate3d(playhead).y).toBe(40);
    expect(playhead.style.height).toBe("140px");
    const initialLeft = parseTranslate3d(playhead).x;

    // Mid-beat interpolation at 0.5s (1 beat into measure 1 at 120 BPM)
    rerender(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={0.5} isPlaying={false} />,
    );
    const midLeft = parseTranslate3d(screen.getByTestId("sheet-music-playhead")).x;
    expect(midLeft).toBeGreaterThan(initialLeft);

    // Seek to Measure 101 (system 25, top = 40 + 25*180 = 4540px)
    rerender(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={200} isPlaying={false} />,
    );
    const distantPlayhead = screen.getByTestId("sheet-music-playhead");
    expect(parseTranslate3d(distantPlayhead).y).toBe(4540);
    expect(distantPlayhead.style.height).toBe("140px");
  }, 20000);

  it("scrolls only the AlphaTab container (not window) across systems when Follow Cursor is enabled, respects disabled state, and works in embedded + maximized modes", async () => {
    const windowScrollSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});

    const { rerender } = render(
      <SheetMusicViewer
        musicxml={LONG_XML}
        tempoBpm={120}
        playheadSec={0}
        isPlaying={false}
        isFocusMode={false}
      />,
    );

    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );
    await screen.findByTestId("sheet-music-playhead");

    const scroller = screen.getByTestId("alphatab-surface").parentElement!.parentElement!;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 0 });
    const containerScrollSpy = vi.fn(({ top }: { top?: number }) => {
      if (typeof top === "number") scroller.scrollTop = top;
    });
    scroller.scrollTo = containerScrollSpy as unknown as typeof scroller.scrollTo;

    // Seek to system 20 (sec = 160s -> measure 81 -> top = 40 + 20*180 = 3640px) with Follow Cursor ON
    rerender(
      <SheetMusicViewer
        musicxml={LONG_XML}
        tempoBpm={120}
        playheadSec={160}
        isPlaying={false}
        isFocusMode={false}
      />,
    );
    expect(containerScrollSpy).toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(3604); // sysTop (3640) - 36 comfort margin
    expect(windowScrollSpy).not.toHaveBeenCalled();

    // Disable Follow Cursor via View menu -> seeking must NOT scroll
    containerScrollSpy.mockClear();
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "View menu" })).getByRole("menuitem", {
        name: /Follow Cursor/i,
      }),
    );

    rerender(
      <SheetMusicViewer
        musicxml={LONG_XML}
        tempoBpm={120}
        playheadSec={240}
        isPlaying={false}
        isFocusMode={false}
      />,
    );
    expect(containerScrollSpy).not.toHaveBeenCalled();

    // Re-enable Follow Cursor and test maximized (isFocusMode=true) layout
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "View menu" })).getByRole("menuitem", {
        name: /Follow Cursor/i,
      }),
    );
    rerender(
      <SheetMusicViewer
        musicxml={LONG_XML}
        tempoBpm={120}
        playheadSec={200}
        isPlaying={false}
        isFocusMode={true}
      />,
    );
    expect(scroller.className).toContain("flex-1 h-full max-h-none min-h-0 overflow-y-auto");
    expect(containerScrollSpy).toHaveBeenCalled();
    expect(windowScrollSpy).not.toHaveBeenCalled();
  }, 20000);

  it("switches cleanly between AlphaTab and OSMD without duplicate playheads or OSMD cursor regression", async () => {
    render(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={0} isPlaying={false} />,
    );

    // OSMD initially has 1 playhead
    await waitFor(() => {
      expect(screen.getAllByTestId("sheet-music-playhead")).toHaveLength(1);
    });

    // Switch to AlphaTab -> still exactly 1 playhead
    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("alphatab-sheet-music-viewer")).toBeInTheDocument();
      expect(screen.getAllByTestId("sheet-music-playhead")).toHaveLength(1);
    });

    // Switch back to OSMD -> still exactly 1 playhead
    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "OSMD" }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId("alphatab-sheet-music-viewer")).toBeNull();
      expect(screen.getAllByTestId("sheet-music-playhead")).toHaveLength(1);
    });
  }, 20000);

  it("eliminates back-and-forth shaking across interleaved polyphonic voices, collision offsets, duplicate anchors, system breaks, repeats, and stale callbacks at 5ms intervals", async () => {
    // 3 measures: M1 & M2 on System 0 (y=40), M3 on System 1 (y=220, X resets to 20)
    const polyXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>F</step><octave>5</octave></pitch><duration>8</duration><voice>1</voice><type>half</type><staff>1</staff></note>
    </measure>
    <measure number="3">
      <note><pitch><step>G</step><octave>5</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>`;

    const tl = buildMusicXmlTimeline(polyXml, 120);
    // Construct a mock AlphaTab BoundsLookup with deliberately out-of-order Voice 1 / Voice 2 beats,
    // collision-shifted visualBounds.x vs onNotesX, and duplicate onset anchors.
    const polyLookup = {
      staffSystems: [
        {
          visualBounds: { x: 10, y: 40, w: 600, h: 140 },
          bars: [
            {
              index: 0,
              visualBounds: { x: 20, y: 40, w: 260, h: 140 },
              bars: [
                {
                  // Voice 1 beat 2 (tick 1920) appears BEFORE beat 1 (tick 0) + duplicate anchor
                  beats: [
                    {
                      beat: { absolutePlaybackStart: 1920, isRest: false, voice: { index: 0 } },
                      onNotesX: 160,
                      visualBounds: { x: 120, y: 50, w: 20, h: 40 },
                      notes: [{ note: { realValue: 76 }, noteHeadBounds: { x: 155, y: 55, w: 10, h: 8 } }],
                    },
                    {
                      beat: { absolutePlaybackStart: 0, isRest: false, voice: { index: 0 } },
                      onNotesX: 60,
                      visualBounds: { x: 40, y: 50, w: 20, h: 40 },
                      notes: [{ note: { realValue: 72 }, noteHeadBounds: { x: 55, y: 55, w: 10, h: 8 } }],
                    },
                  ],
                },
                {
                  // Voice 2 in Staff 2 with collision-shifted visualBounds.x (smaller than beat 1) & duplicate onset
                  beats: [
                    {
                      beat: { absolutePlaybackStart: 0, isRest: false, voice: { index: 1 } },
                      onNotesX: 62,
                      visualBounds: { x: 30, y: 120, w: 20, h: 40 },
                      notes: [{ note: { realValue: 48 }, noteHeadBounds: { x: 58, y: 125, w: 10, h: 8 } }],
                    },
                    {
                      beat: { absolutePlaybackStart: 960, isRest: false, voice: { index: 1 } },
                      onNotesX: 110,
                      visualBounds: { x: 45, y: 120, w: 20, h: 40 },
                      notes: [{ note: { realValue: 55 }, noteHeadBounds: { x: 105, y: 125, w: 10, h: 8 } }],
                    },
                    {
                      beat: { absolutePlaybackStart: 2880, isRest: false, voice: { index: 1 } },
                      onNotesX: 215,
                      visualBounds: { x: 190, y: 120, w: 20, h: 40 },
                      notes: [{ note: { realValue: 52 }, noteHeadBounds: { x: 210, y: 125, w: 10, h: 8 } }],
                    },
                  ],
                },
              ],
            },
            {
              index: 1,
              visualBounds: { x: 280, y: 40, w: 260, h: 140 },
              bars: [
                {
                  beats: [
                    {
                      beat: { absolutePlaybackStart: 3840, isRest: false, voice: { index: 0 } },
                      onNotesX: 305,
                      visualBounds: { x: 290, y: 50, w: 20, h: 40 },
                      notes: [{ note: { realValue: 74 }, noteHeadBounds: { x: 300, y: 55, w: 10, h: 8 } }],
                    },
                    {
                      beat: { absolutePlaybackStart: 5760, isRest: false, voice: { index: 0 } },
                      onNotesX: 430,
                      visualBounds: { x: 410, y: 50, w: 20, h: 40 },
                      notes: [{ note: { realValue: 77 }, noteHeadBounds: { x: 425, y: 55, w: 10, h: 8 } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          // System 1: X resets to left margin (20..280)
          visualBounds: { x: 10, y: 220, w: 300, h: 140 },
          bars: [
            {
              index: 2,
              visualBounds: { x: 20, y: 220, w: 260, h: 140 },
              bars: [
                {
                  beats: [
                    {
                      beat: { absolutePlaybackStart: 7680, isRest: false, voice: { index: 0 } },
                      onNotesX: 60,
                      visualBounds: { x: 45, y: 230, w: 20, h: 40 },
                      notes: [{ note: { realValue: 79 }, noteHeadBounds: { x: 55, y: 235, w: 10, h: 8 } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { cursorSnapshots } = extractAlphaTabGeometry({ boundsLookup: polyLookup }, null, polyXml, tl);
    // Verify chronological ordering & non-decreasing X within System 0 (M1 + M2), then clean reset on System 1 (M3)
    const sys0 = cursorSnapshots.filter((s) => s.systemIndex === 0);
    const sys1 = cursorSnapshots.filter((s) => s.systemIndex === 1);
    expect(sys0.length).toBeGreaterThanOrEqual(6);
    for (let i = 1; i < sys0.length; i++) {
      expect(sys0[i].wholeNote).toBeGreaterThanOrEqual(sys0[i - 1].wholeNote);
      expect(sys0[i].left).toBeGreaterThanOrEqual(sys0[i - 1].left);
    }
    expect(sys1[0].left).toBe(60); // Clean system-break coordinate reset

    // Now test live 5ms-interval playback interpolation in AlphaTabSheetViewer
    // with repeat sequence (M1 played twice: 0..2s and 2..4s) and rAF interception
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }) as typeof requestAnimationFrame;
    window.cancelAnimationFrame = vi.fn();

    const repeatSeq: PlaybackSequence = {
      visits: [
        {
          visitIndex: 0,
          measureIndex: 0,
          measureNumber: 1,
          isPickup: false,
          playbackSecStart: 0,
          playbackSecEnd: 2,
          physicalSecStart: 0,
          physicalSecEnd: 2,
          physicalWholeStart: 0,
          physicalWholeEnd: 1,
          timeBeats: 4,
          timeBeatType: 4,
          tempoBpm: 120,
          actualQuarters: 4,
        },
        {
          visitIndex: 1,
          measureIndex: 0,
          measureNumber: 1,
          isPickup: false,
          playbackSecStart: 2,
          playbackSecEnd: 4,
          physicalSecStart: 0,
          physicalSecEnd: 2,
          physicalWholeStart: 0,
          physicalWholeEnd: 1,
          timeBeats: 4,
          timeBeatType: 4,
          tempoBpm: 120,
          actualQuarters: 4,
        },
        {
          visitIndex: 2,
          measureIndex: 1,
          measureNumber: 2,
          isPickup: false,
          playbackSecStart: 4,
          playbackSecEnd: 6,
          physicalSecStart: 2,
          physicalSecEnd: 4,
          physicalWholeStart: 1,
          physicalWholeEnd: 2,
          timeBeats: 4,
          timeBeatType: 4,
          tempoBpm: 120,
          actualQuarters: 4,
        },
      ],
      playbackNotes: [],
      totalPlaybackSec: 6,
      hasRepeatsOrNavigation: true,
      hasPickup: false,
      pickupBeatsInUnit: 0,
      baseBeatType: 4,
      metronomeBeats: [],
      warnings: [],
    };

    try {
      mockClock.isPlaying = true;
      mockClock.currentSec = 0;

      render(
        <AlphaTabSheetViewer
          musicxml={LONG_XML}
          tempoBpm={120}
          playheadSec={0}
          isPlaying={true}
          playbackSequence={repeatSeq}
        />,
      );

      const playhead = await screen.findByTestId("sheet-music-playhead");
      const sampledXFirstPass: number[] = [];
      for (let tMs = 0; tMs <= 1950; tMs += 5) {
        mockClock.currentSec = tMs / 1000;
        const cb = rafCallbacks.shift();
        if (cb) cb(tMs);
        sampledXFirstPass.push(parseTranslate3d(playhead).x);
      }

      // Every 5ms step within Measure 1 must be strictly non-decreasing (no shaking backward!)
      for (let i = 1; i < sampledXFirstPass.length; i++) {
        expect(sampledXFirstPass[i]).toBeGreaterThanOrEqual(sampledXFirstPass[i - 1] - 1e-6);
      }
      expect(sampledXFirstPass[sampledXFirstPass.length - 1]).toBeGreaterThan(sampledXFirstPass[0]);

      // Repeat pass (2.0s..3.95s maps back to Measure 1 cleanly)
      mockClock.currentSec = 2.05;
      const repeatCb = rafCallbacks.shift();
      if (repeatCb) repeatCb(2050);
      const repeatX = parseTranslate3d(playhead).x;
      expect(repeatX).toBeLessThan(sampledXFirstPass[sampledXFirstPass.length - 1]);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
    }
  }, 20000);
});
