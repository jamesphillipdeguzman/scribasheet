import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  computeOsmdMeasureRects,
  extractCanonicalXmlMeasures,
  findMeasureRectAtPoint,
} from "@/features/editor/osmdCoordinateUtils";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { api } from "@/services/api";
import type { Project, ProjectScoreResponse, ScoreData, ScoreNote } from "@/types/api";

/**
 * Dynamic layout harness for OSMD mock:
 * - Simulates multi-system Grand Staff layout across 115+ measures
 * - Includes negative BorderTop (which previously shifted measure overlays into the next system)
 * - Simulates viewBox scaling at arbitrary zoom (90%, 100%, 80%, etc.) and viewport scrolling
 * - Supports live reflow on ResizeObserver (e.g. 4 measures/system -> 6 measures/system)
 */
const layoutState = {
  measuresPerSystem: 4,
  scrollTop: 0,
  viewportWidth: 1000,
  latestRenderedRects: new Map<
    number,
    {
      left: number;
      top: number;
      width: number;
      height: number;
      trebleTop: number;
      bassBottom: number;
    }
  >(),
  resizeCallbacks: new Set<ResizeObserverCallback>(),
};

class MockResizeObserver {
  private cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) {
    this.cb = cb;
    layoutState.resizeCallbacks.add(cb);
  }
  observe() {
    // registered
  }
  unobserve() {
    // no-op
  }
  disconnect() {
    layoutState.resizeCallbacks.delete(this.cb);
  }
}

vi.stubGlobal("ResizeObserver", MockResizeObserver);

function triggerMockResize(nextWidth: number, nextMeasuresPerSystem: number) {
  layoutState.viewportWidth = nextWidth;
  layoutState.measuresPerSystem = nextMeasuresPerSystem;
  const fakeEntry = [{ contentRect: { width: nextWidth, height: 500 } }] as unknown as ResizeObserverEntry[];
  for (const cb of layoutState.resizeCallbacks) {
    cb(fakeEntry, {} as ResizeObserver);
  }
}

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockLongGrandStaffOSMD(container: HTMLElement) {
    let loadedXml = "";
    let currentZoom = 1;
    let currentSvg: SVGSVGElement | null = null;

    const instance = {
      get Zoom() {
        return currentZoom;
      },
      set Zoom(z: number) {
        currentZoom = z;
      },
      EngravingRules: { RenderChordSymbols: true },
      GraphicSheet: null as unknown,
      Drawer: {
        Backends: [
          {
            graphicalMusicPage: { PageNumber: 1 },
            getSvgElement: () => currentSvg,
          },
        ],
      },
      cursor: {
        cursorElement: document.createElement("img"),
        show: () => undefined,
        hide: () => undefined,
        reset: () => undefined,
        next: () => undefined,
        update: () => undefined,
        GNotesUnderCursor: () => [],
        iterator: { EndReached: true, currentTimeStamp: { RealValue: 0 } },
      },
      load: async (xml: string) => {
        loadedXml = xml;
      },
      render: () => {
        container.innerHTML = "";
        layoutState.latestRenderedRects.clear();

        const doc = new DOMParser().parseFromString(loadedXml, "application/xml");
        const firstPart = doc.getElementsByTagName("part")[0];
        const measureEls = firstPart
          ? Array.from(firstPart.children).filter((el) => el.tagName.toLowerCase() === "measure")
          : [];

        const perSys = layoutState.measuresPerSystem;
        const sysCount = Math.max(1, Math.ceil(measureEls.length / perSys));

        // User-space units: 1 OSMD unit = 10 SVG user units
        const MARGIN_X_U = 2;
        const MEAS_W_U = 20;
        const SYS_START_Y_U = 4;
        const SYS_PITCH_U = 24; // System N starts at Y + N*24 units (240 SVG units/system)
        const TREBLE_OFFSET_U = 0; // 4 units tall (0..4)
        const BASS_OFFSET_U = 8; // 4 units tall (8..12) => Grand Staff spans 0..12 (120 SVG units)
        const STAFF_H_U = 4;

        const vbWidth = (MARGIN_X_U * 2 + perSys * MEAS_W_U) * 10;
        const vbHeight = (SYS_START_Y_U + sysCount * SYS_PITCH_U + 4) * 10;

        // OSMD scales SVG width/height by currentZoom around the unzoomed viewBox
        const renderedSvgWidth = vbWidth * currentZoom;
        const renderedSvgHeight = vbHeight * currentZoom;

        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("id", "osmdSvgPage1");
        svg.setAttribute("viewBox", `0 0 ${vbWidth} ${vbHeight}`);
        svg.setAttribute("width", String(renderedSvgWidth));
        svg.setAttribute("height", String(renderedSvgHeight));
        currentSvg = svg;

        // Live scroll-aware getBoundingClientRect for container and svg
        Object.defineProperty(container, "clientWidth", {
          configurable: true,
          get: () => layoutState.viewportWidth,
        });
        Object.defineProperty(container, "getBoundingClientRect", {
          configurable: true,
          value: () => {
            const top = 120 - layoutState.scrollTop;
            const left = 40;
            return {
              left,
              top,
              right: left + renderedSvgWidth,
              bottom: top + renderedSvgHeight,
              width: renderedSvgWidth,
              height: renderedSvgHeight,
              x: left,
              y: top,
              toJSON: () => ({}),
            };
          },
        });
        Object.defineProperty(svg, "getBoundingClientRect", {
          configurable: true,
          value: () => {
            const top = 120 - layoutState.scrollTop;
            const left = 40;
            return {
              left,
              top,
              right: left + renderedSvgWidth,
              bottom: top + renderedSvgHeight,
              width: renderedSvgWidth,
              height: renderedSvgHeight,
              x: left,
              y: top,
              toJSON: () => ({}),
            };
          },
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
        let runningWhole = 0;
        const measureList: unknown[][] = [];

        measureEls.forEach((mEl, mIdx) => {
          const divEl = mEl.querySelector("attributes > divisions");
          if (divEl?.textContent) {
            const d = Number(divEl.textContent.trim());
            if (d > 0) divisions = d;
          }
          const mNum = Number(mEl.getAttribute("number") || String(mIdx + 1));
          const sysIdx = Math.floor(mIdx / perSys);
          const colIdx = mIdx % perSys;

          const xU = MARGIN_X_U + colIdx * MEAS_W_U;
          const trebleYU = SYS_START_Y_U + sysIdx * SYS_PITCH_U + TREBLE_OFFSET_U;
          const bassYU = SYS_START_Y_U + sysIdx * SYS_PITCH_U + BASS_OFFSET_U;

          // Record exact screen-container-local coordinates expected at currentZoom
          const leftPx = xU * 10 * currentZoom;
          const widthPx = MEAS_W_U * 10 * currentZoom;
          const trebleTopPx = trebleYU * 10 * currentZoom;
          const bassBottomPx = (bassYU + STAFF_H_U) * 10 * currentZoom;
          layoutState.latestRenderedRects.set(mNum, {
            left: leftPx,
            top: trebleTopPx,
            width: widthPx,
            height: bassBottomPx - trebleTopPx,
            trebleTop: trebleTopPx,
            bassBottom: bassBottomPx,
          });

          const measureStartWhole = runningWhole;
          const notes = Array.from(mEl.children).filter((c) => c.tagName === "note");

          // Group non-chord notes + their stacked <chord/> siblings into GraphicalVoiceEntries
          const staff1Entries: unknown[] = [];
          const staff2Entries: unknown[] = [];

          let s1CursorWhole = 0;
          let s2CursorWhole = 0;
          let maxEndWhole = measureStartWhole;

          type NoteRec = {
            el: Element;
            idx: number;
            isChord: boolean;
            isRest: boolean;
            midi: number | null;
            staff: number;
            durWhole: number;
            onsetWhole: number;
          };

          const recs: NoteRec[] = [];
          notes.forEach((nEl, nIdx) => {
            const isChord = Boolean(nEl.querySelector(":scope > chord"));
            const isRest = Boolean(nEl.querySelector(":scope > rest"));
            const staff = Number(nEl.querySelector("staff")?.textContent || "1");
            const durDivs = Number(nEl.querySelector("duration")?.textContent || String(divisions));
            const durWhole = durDivs / (4 * divisions);
            let midi: number | null = null;
            if (!isRest) {
              const step = nEl.querySelector("pitch > step")?.textContent?.trim() || "C";
              const octave = Number(nEl.querySelector("pitch > octave")?.textContent || "4");
              const alter = Number(nEl.querySelector("pitch > alter")?.textContent || "0");
              midi = (octave + 1) * 12 + (STEP_TO_SEMI[step] ?? 0) + alter;
            }
            let onsetWhole: number;
            if (isChord && recs.length > 0) {
              onsetWhole = recs[recs.length - 1].onsetWhole;
            } else if (staff === 2) {
              onsetWhole = measureStartWhole + s2CursorWhole;
              s2CursorWhole += durWhole;
            } else {
              onsetWhole = measureStartWhole + s1CursorWhole;
              s1CursorWhole += durWhole;
            }
            if (onsetWhole + durWhole > maxEndWhole) maxEndWhole = onsetWhole + durWhole;
            recs.push({ el: nEl, idx: nIdx, isChord, isRest, midi, staff, durWhole, onsetWhole });
          });

          // Cluster chords for GraphicalVoiceEntry creation
          const groups: NoteRec[][] = [];
          for (const rec of recs) {
            if (rec.isChord && groups.length > 0) {
              groups[groups.length - 1].push(rec);
            } else {
              groups.push([rec]);
            }
          }

          for (const grp of groups) {
            const staff = grp[0].staff;
            const staveGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
            staveGroup.setAttribute("class", "vf-stavenote");
            const heads: Element[] = [];
            const gNotes: unknown[] = [];

            grp.forEach((rec, gIdx) => {
              const head = document.createElementNS("http://www.w3.org/2000/svg", "g");
              head.setAttribute("class", "vf-notehead");
              head.setAttribute(
                "data-testid",
                `mock-m${mNum}-s${staff}-${rec.isRest ? "rest" : `midi${rec.midi}`}`,
              );
              const baseYU = staff === 2 ? bassYU : trebleYU;
              // Stacked notes get distinct Y offsets within the staff (higher MIDI -> higher visually / smaller top)
              const relSlot = grp.length - 1 - gIdx;
              const hxU = (xU + 3 + (rec.onsetWhole - measureStartWhole) * 14) * 10;
              const hyU = (baseYU + 0.5 + relSlot * 0.8) * 10;

              Object.defineProperty(head, "getBoundingClientRect", {
                configurable: true,
                value: () => {
                  const left = 40 + hxU * currentZoom;
                  const top = 120 - layoutState.scrollTop + hyU * currentZoom;
                  return {
                    left,
                    top,
                    right: left + 10 * currentZoom,
                    bottom: top + 8 * currentZoom,
                    width: 10 * currentZoom,
                    height: 8 * currentZoom,
                    x: left,
                    y: top,
                    toJSON: () => ({}),
                  };
                },
              });

              const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
              path.setAttribute("d", "M0 0 L10 0");
              path.setAttribute("fill", "#000000");
              head.appendChild(path);
              staveGroup.appendChild(head);
              heads.push(head);

              gNotes.push({
                vfnoteIndex: gIdx,
                getSVGGElement: () => staveGroup,
                getNoteheadSVGs: () => heads,
                sourceNote: {
                  isRest: () => rec.isRest,
                  Pitch: rec.midi !== null ? { halfTone: rec.midi - 12 } : undefined,
                  ParentStaffEntry: { ParentStaff: { idInMusicSheet: staff - 1 } },
                },
              });
            });

            svg.appendChild(staveGroup);
            const seObj = {
              getAbsoluteTimestamp: () => ({ RealValue: grp[0].onsetWhole }),
              graphicalVoiceEntries: [{ notes: gNotes }],
            };
            if (staff === 2) staff2Entries.push(seObj);
            else staff1Entries.push(seObj);
          }

          runningWhole = Math.max(measureStartWhole + 1, maxEndWhole);

          // Construct Grand Staff row with NEGATIVE BorderTop (-4) + tall Size.height (10)
          // AND live getVFStave() returning VexFlow staff coordinates
          measureList.push([
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                MeasureNumberXML: mNum,
                measureListIndex: mIdx,
                AbsoluteTimestamp: { RealValue: measureStartWhole },
              },
              ParentMusicSystem: {
                Id: sysIdx,
                Parent: { PageNumber: 1 },
                PositionAndShape: {
                  AbsolutePosition: { x: MARGIN_X_U, y: SYS_START_Y_U + sysIdx * SYS_PITCH_U },
                  Size: { width: perSys * MEAS_W_U, height: 14 },
                },
              },
              getVFStave: () => ({
                getX: () => xU * 10,
                getWidth: () => MEAS_W_U * 10,
                getTopLineTopY: () => trebleYU * 10,
                getBottomLineBottomY: () => (trebleYU + STAFF_H_U) * 10,
              }),
              PositionAndShape: {
                AbsolutePosition: { x: xU, y: trebleYU },
                Size: { width: MEAS_W_U, height: 10 },
                BorderLeft: 0,
                BorderRight: MEAS_W_U,
                BorderTop: -4,
                BorderBottom: 6,
              },
              staffEntries: staff1Entries,
            },
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                MeasureNumberXML: mNum,
                measureListIndex: mIdx,
                AbsoluteTimestamp: { RealValue: measureStartWhole },
              },
              ParentMusicSystem: {
                Id: sysIdx,
                Parent: { PageNumber: 1 },
                PositionAndShape: {
                  AbsolutePosition: { x: MARGIN_X_U, y: SYS_START_Y_U + sysIdx * SYS_PITCH_U },
                  Size: { width: perSys * MEAS_W_U, height: 14 },
                },
              },
              getVFStave: () => ({
                getX: () => xU * 10,
                getWidth: () => MEAS_W_U * 10,
                getTopLineTopY: () => bassYU * 10,
                getBottomLineBottomY: () => (bassYU + STAFF_H_U) * 10,
              }),
              PositionAndShape: {
                AbsolutePosition: { x: xU, y: bassYU },
                Size: { width: MEAS_W_U, height: 10 },
                BorderLeft: 0,
                BorderRight: MEAS_W_U,
                BorderTop: -4,
                BorderBottom: 6,
              },
              staffEntries: staff2Entries,
            },
          ]);
        });

        instance.GraphicSheet = {
          MeasureList: measureList,
          MusicPages: [{ PageNumber: 1 }],
        };
        container.appendChild(svg);
      },
    };
    return instance;
  },
}));

function buildLongGrandStaffTranscribedXml(totalMeasures = 118): string {
  const measuresXml: string[] = [];
  for (let m = 1; m <= totalMeasures; m++) {
    const attrs =
      m === 1
        ? `
      <attributes>
        <divisions>4</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>`
        : "";

    let trebleNotes: string;
    let bassNotes: string;

    if (m === 111) {
      // Measure 111: stacked chord C4-E4-G4-A5 (ledger line above Treble) + C3-G3 in Bass
      trebleNotes = `
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><chord/><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><chord/><pitch><step>A</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>12</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>`;
      bassNotes = `
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>`;
    } else if (m === 112) {
      // Measure 112: rests for rest-to-note replacement test
      trebleNotes = `
      <note><rest/><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>`;
      bassNotes = `
      <note><pitch><step>G</step><octave>2</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>`;
    } else {
      const steps = ["C", "D", "E", "F", "G", "A", "B"];
      const s = steps[(m - 1) % steps.length];
      trebleNotes = `
      <note><pitch><step>${s}</step><octave>5</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>`;
      bassNotes = `
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>`;
    }

    measuresXml.push(`
    <measure number="${m}">${attrs}${trebleNotes}
      <backup><duration>16</duration></backup>${bassNotes}
    </measure>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">${measuresXml.join("")}
  </part>
</score-partwise>`;
}

function makeTranscribedProjectAndScore(xml: string): {
  project: Project;
  scoreResp: ProjectScoreResponse;
} {
  const notes: ScoreNote[] = [
    { id: "n-111-c4", pitch_midi: 60, onset_sec: 220.0, offset_sec: 220.5, velocity: 85, track_index: 0 },
    { id: "n-111-e4", pitch_midi: 64, onset_sec: 220.0, offset_sec: 220.5, velocity: 85, track_index: 0 },
    { id: "n-111-g4", pitch_midi: 67, onset_sec: 220.0, offset_sec: 220.5, velocity: 85, track_index: 0 },
    { id: "n-111-a5", pitch_midi: 81, onset_sec: 220.0, offset_sec: 220.5, velocity: 85, track_index: 0 },
  ];
  const project: Project = {
    id: "proj-transcribed-118",
    user_id: "user-1",
    title: "Long Transcribed Sonata",
    description: "",
    instrument: "piano",
    transcription_mode: "piano_audio",
    status: "ready",
    duration_seconds: 236,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    media_assets: [],
  };
  const scoreData: ScoreData = {
    title: "Long Transcribed Sonata",
    tempo_bpm: 120,
    tempo_estimated: false,
    time_signature: "4/4",
    time_signature_estimated: false,
    key_signature: "C major",
    key_signature_estimated: false,
    duration_seconds: 236,
    tracks: [
      { index: 0, name: "Treble", instrument: "piano", clef: "treble", program: 0, muted: false },
      { index: 1, name: "Bass", instrument: "piano", clef: "bass", program: 0, muted: false },
    ],
    notes,
    chords: [],
    analysis: { mode: "piano_audio" },
  };
  return {
    project,
    scoreResp: {
      id: "score-transcribed-118",
      project_id: project.id,
      version: 1,
      score_json: scoreData,
      musicxml: xml,
      updated_at: "2026-12-01T00:00:00Z",
    },
  };
}

function renderTranscribedStudio() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/projects/proj-transcribed-118"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

function clickEmptyMeasureCenter(measureNumber: number, options?: { shiftKey?: boolean; ctrlKey?: boolean }) {
  const scrollContainer = screen.getByTestId("sheet-music-scroll-container");
  const containerDiv = scrollContainer.querySelector("#osmdSvgPage1")?.parentElement as HTMLElement | null;
  const cRect = containerDiv?.getBoundingClientRect() ?? { left: 40, top: 120 - layoutState.scrollTop };
  const m = layoutState.latestRenderedRects.get(measureNumber);
  if (!m) throw new Error(`Missing rendered rect for measure ${measureNumber}`);

  // Click empty right half of the Grand Staff (between treble & bass staves / right edge away from beat-1 noteheads)
  const clientX = cRect.left + m.left + m.width * 0.75;
  const clientY = cRect.top + m.top + m.height * 0.55;
  fireEvent.click(scrollContainer, {
    clientX,
    clientY,
    shiftKey: Boolean(options?.shiftKey),
    ctrlKey: Boolean(options?.ctrlKey),
  });
}

describe("osmdCoordinateUtils unit correctness", () => {
  it("prevents negative BorderTop from shifting overlays downward into the next system and preserves pickup/multi-page mapping", () => {
    const pickupXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="0"><attributes><divisions>4</divisions></attributes></measure>
    <measure number="1"></measure>
    <measure number="2"></measure>
  </part>
</score-partwise>`;

    const xmlMeasures = extractCanonicalXmlMeasures(pickupXml);
    expect(xmlMeasures.map((m) => m.measureNumber)).toEqual([0, 1, 2]);
    expect(xmlMeasures.map((m) => m.measureIndex)).toEqual([0, 1, 2]);

    const container = document.createElement("div");
    Object.defineProperty(container, "getBoundingClientRect", {
      value: () => ({ left: 100, top: 50, right: 900, bottom: 950, width: 800, height: 900 }),
    });
    const svgPage1 = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgPage1.setAttribute("id", "osmdSvgPage1");
    svgPage1.setAttribute("viewBox", "0 0 1000 400");
    Object.defineProperty(svgPage1, "getBoundingClientRect", {
      value: () => ({ left: 100, top: 50, right: 900, bottom: 370, width: 800, height: 320 }),
    });
    const svgPage2 = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgPage2.setAttribute("id", "osmdSvgPage2");
    svgPage2.setAttribute("viewBox", "0 0 1000 400");
    Object.defineProperty(svgPage2, "getBoundingClientRect", {
      value: () => ({ left: 100, top: 410, right: 900, bottom: 730, width: 800, height: 320 }),
    });
    container.appendChild(svgPage1);
    container.appendChild(svgPage2);

    // Deliberately omit getVFStave() to test fallback PositionAndShape with negative BorderTop=-5, Size.height=12
    const mockOsmd = {
      GraphicSheet: {
        MeasureList: [
          [
            {
              MeasureNumber: 0,
              ParentMusicSystem: { Parent: { PageNumber: 1 } },
              PositionAndShape: {
                AbsolutePosition: { x: 2, y: 4 },
                Size: { width: 15, height: 12 },
                BorderLeft: 0,
                BorderRight: 15,
                BorderTop: -5,
                BorderBottom: 7,
              },
            },
          ],
          [
            {
              MeasureNumber: 1,
              ParentMusicSystem: { Parent: { PageNumber: 1 } },
              PositionAndShape: {
                AbsolutePosition: { x: 2, y: 18 },
                Size: { width: 15, height: 12 },
                BorderLeft: 0,
                BorderRight: 15,
                BorderTop: -5,
                BorderBottom: 7,
              },
            },
          ],
          [
            {
              MeasureNumber: 2,
              ParentMusicSystem: { Parent: { PageNumber: 2 } },
              PositionAndShape: {
                AbsolutePosition: { x: 2, y: 4 },
                Size: { width: 15, height: 12 },
                BorderLeft: 0,
                BorderRight: 15,
                BorderTop: -5,
                BorderBottom: 7,
              },
            },
          ],
        ],
      },
    };

    const { measureRects } = computeOsmdMeasureRects(mockOsmd, container, pickupXml, 0.8);
    expect(measureRects).toHaveLength(3);
    const r0 = measureRects[0];
    const r1 = measureRects[1];
    const r2 = measureRects[2];

    expect(r0.measureNumber).toBe(0);
    expect(r0.measureIndex).toBe(0);
    // Page scale is 800/1000 = 0.8 (must NOT double-apply zoom=0.8 -> 0.64!)
    expect(r0.left).toBeCloseTo(16, 1);
    expect(r0.width).toBeCloseTo(120, 1);
    // r0 must NEVER overlap r1 vertically
    expect(r0.top + r0.height).toBeLessThanOrEqual(r1.top);
    // r2 on Page 2 must reflect svgPage2 offset (410 - 50 = 360px down)
    expect(r2.top).toBeGreaterThan(360);

    // Hit-testing strictly selects the containing measure
    expect(findMeasureRectAtPoint(measureRects, r1.left + 20, r1.top + 10)?.measureNumber).toBe(1);
    expect(findMeasureRectAtPoint(measureRects, r2.left + 20, r2.top + 10)?.measureNumber).toBe(2);
  });
});

describe("Transcribed Score Editor Unified with MIDI Playground (>=115 measures, Grand Staff)", () => {
  const longXml = buildLongGrandStaffTranscribedXml(118);

  beforeEach(() => {
    vi.restoreAllMocks();
    layoutState.measuresPerSystem = 4;
    layoutState.scrollTop = 0;
    layoutState.viewportWidth = 1000;
    layoutState.resizeCallbacks.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("selects Measure 111 accurately at 90% zoom while scrolled, aligns overlay to Grand Staff without overlapping Measure 115, and resists zoom/scroll/resize drift", async () => {
    render(
      <SheetMusicViewer
        musicxml={longXml}
        defaultEngine="osmd"
        defaultEditMode={true}
        onMusicXmlChange={vi.fn()}
        onSeek={vi.fn()}
      />,
    );

    // Wait for Measure 111 notehead to finish OSMD indexing at default 90% zoom
    await screen.findByTestId("mock-m111-s1-midi81");

    // Simulate deep vertical viewport scroll (down to system containing Measure 111: ~5000px)
    const m111Expected = layoutState.latestRenderedRects.get(111)!;
    const m115Expected = layoutState.latestRenderedRects.get(115)!;
    expect(m111Expected).toBeDefined();
    expect(m115Expected).toBeDefined();
    layoutState.scrollTop = Math.max(0, m111Expected.top - 120);

    // Click empty space inside Measure 111 (at 90% zoom, scrolled viewport)
    clickEmptyMeasureCenter(111);

    // Must select Measure 111 (never Measure 74!)
    const overlay111 = await screen.findByTestId("selected-measure-highlight");
    expect(overlay111.getAttribute("data-measure-number")).toBe("111");

    // Overlay must span full Grand Staff (Treble top to Bass bottom) and NOT overlap Measure 115 below
    const ovTop = Number.parseFloat(overlay111.style.top);
    const ovHeight = Number.parseFloat(overlay111.style.height);
    const ovLeft = Number.parseFloat(overlay111.style.left);
    expect(Math.abs(ovLeft - m111Expected.left)).toBeLessThanOrEqual(2);
    expect(Math.abs(ovTop - m111Expected.trebleTop)).toBeLessThanOrEqual(2);
    expect(Math.abs(ovTop + ovHeight - m111Expected.bassBottom)).toBeLessThanOrEqual(2);
    expect(ovTop + ovHeight).toBeLessThan(m115Expected.top);

    // Zoom in (90% -> 100%) and verify overlay re-indexes with zero drift
    fireEvent.keyDown(window, { key: "=", ctrlKey: true });
    await waitFor(() => {
      const m111Zoomed = layoutState.latestRenderedRects.get(111)!;
      const ov = screen.getByTestId("selected-measure-highlight");
      expect(Math.abs(Number.parseFloat(ov.style.top) - m111Zoomed.trebleTop)).toBeLessThanOrEqual(2);
    });

    // Trigger container width resize causing OSMD reflow from 4 -> 6 measures per system
    act(() => {
      triggerMockResize(1400, 6);
    });

    await waitFor(() => {
      const m111Reflowed = layoutState.latestRenderedRects.get(111)!;
      const ov = screen.getByTestId("selected-measure-highlight");
      expect(Math.abs(Number.parseFloat(ov.style.top) - m111Reflowed.trebleTop)).toBeLessThanOrEqual(2);
      expect(Math.abs(Number.parseFloat(ov.style.left) - m111Reflowed.left)).toBeLessThanOrEqual(2);
    });

    // Clicking empty space at the new Measure 112 location selects Measure 112 accurately
    clickEmptyMeasureCenter(112);
    await waitFor(() => {
      const ov112 = screen.getByTestId("selected-measure-highlight");
      expect(ov112.getAttribute("data-measure-number")).toBe("112");
    });
  }, 15000);

  it("prioritizes individual notehead selection and exact pitch auditioning over measure selection in Measure 111 stacked chords", async () => {
    const auditionSpy = vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => undefined);

    render(
      <SheetMusicViewer
        musicxml={longXml}
        defaultEngine="osmd"
        defaultEditMode={true}
        onMusicXmlChange={vi.fn()}
        onSeek={vi.fn()}
      />,
    );

    const a5Head = await screen.findByTestId("mock-m111-s1-midi81");
    const e4Head = await screen.findByTestId("mock-m111-s1-midi64");
    const c4Head = await screen.findByTestId("mock-m111-s1-midi60");

    // 1. Click ledger-line A5 (MIDI 81) inside Measure 111 chord -> highlights ONLY A5 & auditions [81]
    const a5Rect = a5Head.getBoundingClientRect();
    fireEvent.click(a5Head, {
      clientX: (a5Rect.left + a5Rect.right) / 2,
      clientY: (a5Rect.top + a5Rect.bottom) / 2,
    });

    await waitFor(() => {
      expect(a5Head.querySelector("path")?.getAttribute("fill")).toBe("#7c3aed");
      expect(a5Head.querySelector("path")?.getAttribute("data-selected-note")).toBe("true");
    });
    expect(e4Head.querySelector("path")?.getAttribute("data-selected-note")).toBeNull();
    expect(screen.queryByTestId("selected-measure-highlight")).toBeNull();
    expect(auditionSpy).toHaveBeenLastCalledWith([81]);

    // 2. Click interior chord tone E4 (MIDI 64) -> switches highlight exclusively to E4 & auditions [64]
    const e4Rect = e4Head.getBoundingClientRect();
    fireEvent.click(e4Head, {
      clientX: (e4Rect.left + e4Rect.right) / 2,
      clientY: (e4Rect.top + e4Rect.bottom) / 2,
    });
    await waitFor(() => {
      expect(e4Head.querySelector("path")?.getAttribute("data-selected-note")).toBe("true");
    });
    expect(a5Head.querySelector("path")?.getAttribute("data-selected-note")).toBeNull();
    expect(auditionSpy).toHaveBeenLastCalledWith([64]);

    // 3. Alt+ArrowDown cycles down to C4 (MIDI 60)
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true });
    await waitFor(() => {
      expect(c4Head.querySelector("path")?.getAttribute("data-selected-note")).toBe("true");
    });
    expect(auditionSpy).toHaveBeenLastCalledWith([60]);
  }, 15000);

  it(
    "unifies pitch editing, duration shortcuts, accidentals, rest replacement, single-note chord deletion, Piano Roll/Save sync, and Ctrl+Z in transcribed ProjectStudioPage",
    async () => {
      const { project, scoreResp } = makeTranscribedProjectAndScore(longXml);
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
        id: "score-transcribed-118",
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
      const auditionSpy = vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => undefined);

      renderTranscribedStudio();

      // 1. Transcribed project opens directly with OSMD notation editing toolbar active
      const e4Head = await screen.findByTestId("mock-m111-s1-midi64");
      expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();

      // 2. Scroll down to Measure 111 and click individual chord tone E4 -> selects E4 and auditions [64]
      layoutState.scrollTop = Math.max(0, (layoutState.latestRenderedRects.get(111)?.top ?? 0) - 100);
      const e4Rect = e4Head.getBoundingClientRect();
      fireEvent.click(e4Head, {
        clientX: (e4Rect.left + e4Rect.right) / 2,
        clientY: (e4Rect.top + e4Rect.bottom) / 2,
      });
      expect(auditionSpy).toHaveBeenCalledWith([64]);

      // 3. Pitch edit (ArrowUp -> F4, MIDI 65), duration shortcut ('4' -> eighth), accidental (Sharp -> F#4, MIDI 66),
      //    and single-note deletion preserves chord siblings (C4, G4, A5)
      fireEvent.keyDown(window, { key: "ArrowUp" });
      await screen.findByTestId("mock-m111-s1-midi65");

      fireEvent.keyDown(window, { key: "4" });
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Set duration eighth" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
      });

      fireEvent.click(screen.getByRole("button", { name: "Set accidental sharp" }));
      await screen.findByTestId("mock-m111-s1-midi66");

      fireEvent.keyDown(window, { key: "Backspace" });
      await waitFor(() => {
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi66"))).toBe(false);
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi60"))).toBe(true);
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi67"))).toBe(true);
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi81"))).toBe(true);
      });

      // 4. Rest-to-note replacement in Measure 112: select rest and press 'd' -> creates D pitch
      const rest112 = await screen.findByTestId("mock-m112-s1-rest");
      const restRect = rest112.getBoundingClientRect();
      fireEvent.click(rest112, {
        clientX: (restRect.left + restRect.right) / 2,
        clientY: (restRect.top + restRect.bottom) / 2,
      });
      fireEvent.keyDown(window, { key: "d" });
      let insertedM112Midi = -1;
      await waitFor(() => {
        const m112Pitched = document.querySelector('[data-testid^="mock-m112-s1-midi"]');
        expect(Boolean(m112Pitched)).toBe(true);
        const tid = m112Pitched?.getAttribute("data-testid") || "";
        insertedM112Midi = Number.parseInt(tid.replace("mock-m112-s1-midi", ""), 10);
        expect(insertedM112Midi % 12).toBe(2);
      });

      // 5. Save Score verifies canonical MusicXML & Piano Roll ScoreNote[] stayed synchronized
      fireEvent.click(screen.getByRole("button", { name: /save score/i }));
      await waitFor(() => expect(saveSpy).toHaveBeenCalled());
      const savedCall = saveSpy.mock.calls[saveSpy.mock.calls.length - 1];
      const savedData = savedCall[1];
      const savedXml = savedCall[3] || "";
      const savedMeasures = extractCanonicalXmlMeasures(savedXml);
      expect(savedMeasures).toHaveLength(118);
      expect(savedData.notes.some((n) => n.pitch_midi === 81)).toBe(true);
      expect(savedData.notes.some((n) => n.pitch_midi === 64 || n.pitch_midi === 66)).toBe(false);
      expect(savedData.notes.some((n) => n.pitch_midi === insertedM112Midi)).toBe(true);

      // 6. Ctrl+Z restores rest in Measure 112 (inserted D note removed)
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await waitFor(() => {
        expect(Boolean(document.querySelector('[data-testid^="mock-m112-s1-midi"]'))).toBe(false);
        expect(Boolean(screen.queryByTestId("mock-m112-s1-rest"))).toBe(true);
      });
    },
    60000,
  );

  it(
    "supports multi-measure selection, Shift+Click, Ctrl+Click, batch clear, batch removal, and Ctrl+Z Undo in transcribed ProjectStudioPage",
    async () => {
      const { project, scoreResp } = makeTranscribedProjectAndScore(longXml);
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
        id: "score-transcribed-118",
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

      renderTranscribedStudio();
      await screen.findByTestId("mock-m111-s1-midi81");

      // Scroll down to Measure 111
      layoutState.scrollTop = Math.max(0, (layoutState.latestRenderedRects.get(111)?.top ?? 0) - 100);

      // Measure selection, Shift+Click range, Ctrl+Click toggle
      clickEmptyMeasureCenter(111);
      await waitFor(() => {
        const highlights = screen.getAllByTestId("selected-measure-highlight");
        expect(highlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["111"]);
      });

      clickEmptyMeasureCenter(112, { shiftKey: true });
      await waitFor(() => {
        const highlights = screen.getAllByTestId("selected-measure-highlight");
        expect(highlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["111", "112"]);
      });

      clickEmptyMeasureCenter(112, { ctrlKey: true });
      await waitFor(() => {
        const highlights = screen.getAllByTestId("selected-measure-highlight");
        expect(highlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["111"]);
      });
      clickEmptyMeasureCenter(112, { ctrlKey: true });
      await waitFor(() => {
        const highlights = screen.getAllByTestId("selected-measure-highlight");
        expect(highlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["111", "112"]);
      });

      // Batch clear [111, 112] via Backspace -> turns Measure 111 into rests while keeping 118 bars
      fireEvent.keyDown(window, { key: "Backspace" });
      await waitFor(() => {
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi81"))).toBe(false);
        expect(Boolean(screen.queryByTestId("mock-m111-s1-rest"))).toBe(true);
      });

      // Ctrl+Z Undo restores Measure 111 chord notehead A5!
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await waitFor(() => {
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi81"))).toBe(true);
      });

      // Batch remove [111, 112] via Ctrl+Delete -> drops total measures from 118 to 116
      clickEmptyMeasureCenter(111);
      clickEmptyMeasureCenter(112, { shiftKey: true });
      await waitFor(() => {
        const highlights = screen.getAllByTestId("selected-measure-highlight");
        expect(highlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["111", "112"]);
      });
      fireEvent.keyDown(window, { key: "Delete", ctrlKey: true });
      await waitFor(() => {
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi81"))).toBe(false);
      });
      fireEvent.click(screen.getByRole("button", { name: /save score/i }));
      await waitFor(() => {
        const latestCall = saveSpy.mock.calls[saveSpy.mock.calls.length - 1];
        const postDeleteMeasures = extractCanonicalXmlMeasures(latestCall[3] || "");
        expect(postDeleteMeasures).toHaveLength(116);
      });

      // Ctrl+Z restores back to 118 measures & A5 notehead
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await waitFor(() => {
        expect(Boolean(screen.queryByTestId("mock-m111-s1-midi81"))).toBe(true);
      });
    },
    60000,
  );
});
