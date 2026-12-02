import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { midiSynth } from "@/features/editor/midiSynth";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";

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
    expect(playhead.style.top).toBe("40px");
    expect(playhead.style.height).toBe("140px");
    const initialLeft = Number.parseFloat(playhead.style.left);

    // Mid-beat interpolation at 0.5s (1 beat into measure 1 at 120 BPM)
    rerender(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={0.5} isPlaying={false} />,
    );
    const midLeft = Number.parseFloat(screen.getByTestId("sheet-music-playhead").style.left);
    expect(midLeft).toBeGreaterThan(initialLeft);

    // Seek to Measure 101 (system 25, top = 40 + 25*180 = 4540px)
    rerender(
      <SheetMusicViewer musicxml={LONG_XML} tempoBpm={120} playheadSec={200} isPlaying={false} />,
    );
    const distantPlayhead = screen.getByTestId("sheet-music-playhead");
    expect(distantPlayhead.style.top).toBe("4540px");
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
});
