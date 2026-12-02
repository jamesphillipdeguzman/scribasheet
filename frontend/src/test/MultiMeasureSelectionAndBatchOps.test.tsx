import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import {
  computeContiguousMeasureRange,
  formatMeasureRanges,
  toggleMeasureInSelection,
} from "@/features/editor/measureSelectionUtils";
import {
  clearMeasuresInAllParts,
  deleteMeasuresFromAllParts,
} from "@/features/editor/musicXmlEditor";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api } from "@/services/api";

let latestRenderedXml = "";

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockOSMD(container: HTMLElement) {
    let loadedXml = "";
    const instance = {
      Zoom: 1,
      EngravingRules: { RenderChordSymbols: true },
      GraphicSheet: null as unknown,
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
        latestRenderedXml = xml;
      },
      render: () => {
        container.innerHTML = "";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("data-testid", "mock-osmd-svg");
        Object.defineProperty(svg, "getBoundingClientRect", {
          value: () => ({
            left: 0,
            top: 0,
            right: 800,
            bottom: 300,
            width: 800,
            height: 300,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }),
        });

        const doc = new DOMParser().parseFromString(loadedXml, "application/xml");
        const measures = Array.from(doc.querySelectorAll("part > measure"));

        const STEP_TO_SEMI: Record<string, number> = {
          C: 0,
          D: 2,
          E: 4,
          F: 5,
          G: 7,
          A: 9,
          B: 11,
        };

        let divisions = 48;
        let runningWhole = 0;

        const measureList: unknown[][] = [];

        measures.forEach((mEl, mIdx) => {
          const divEl = mEl.querySelector("attributes > divisions");
          if (divEl?.textContent) {
            const d = Number(divEl.textContent.trim());
            if (d > 0) divisions = d;
          }
          const mNum = Number(mEl.getAttribute("number") || String(mIdx + 1));
          // Each measure spans x=[1 + mIdx*13 .. +12], staff 1 y=[1..7], staff 2 y=[12..18] (Grand Staff!)
          const mLeft = 1 + mIdx * 13;
          const measureStartWhole = runningWhole;
          let measureCursorWhole = 0;
          let maxEndWhole = measureStartWhole;

          const staffEntries1: unknown[] = [];
          const notes = Array.from(mEl.children).filter((c) => c.tagName === "note");
          notes.forEach((nEl, nIdx) => {
            const isChord = Boolean(nEl.querySelector(":scope > chord"));
            if (isChord) return;
            const isRest = Boolean(nEl.querySelector(":scope > rest"));
            const step = nEl.querySelector("pitch > step")?.textContent?.trim() || "C";
            const octave = Number(nEl.querySelector("pitch > octave")?.textContent || "4");
            const alter = Number(nEl.querySelector("pitch > alter")?.textContent || "0");
            const staff = Number(nEl.querySelector("staff")?.textContent || "1");
            const durDivs = Number(nEl.querySelector("duration")?.textContent || String(divisions));
            const durWhole = durDivs / (4 * divisions);

            const absWhole = measureStartWhole + measureCursorWhole;
            if (staff === 1) {
              measureCursorWhole += durWhole;
            }
            if (absWhole + durWhole > maxEndWhole) maxEndWhole = absWhole + durWhole;

            if (staff === 1) {
              const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
              g.setAttribute("class", "vf-stavenote");
              const head = document.createElementNS("http://www.w3.org/2000/svg", "g");
              head.setAttribute("class", "vf-notehead");
              head.setAttribute("data-testid", `mock-note-m${mNum}-n${nIdx}`);
              const headX = (mLeft + 2) * 9;
              const headY = 25;
              Object.defineProperty(head, "getBoundingClientRect", {
                value: () => ({
                  left: headX,
                  right: headX + 10,
                  top: headY,
                  bottom: headY + 10,
                  width: 10,
                  height: 10,
                }),
              });
              const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
              p.setAttribute("d", "M0 0 L10 0");
              head.appendChild(p);
              g.appendChild(head);
              svg.appendChild(g);

              const midi = (octave + 1) * 12 + (STEP_TO_SEMI[step] ?? 0) + alter;
              staffEntries1.push({
                getAbsoluteTimestamp: () => ({ RealValue: absWhole }),
                graphicalVoiceEntries: [
                  {
                    notes: [
                      {
                        vfnoteIndex: 0,
                        getSVGGElement: () => g,
                        getNoteheadSVGs: () => [head],
                        sourceNote: {
                          isRest: () => isRest,
                          Pitch: isRest ? undefined : { halfTone: midi - 12 },
                          ParentStaffEntry: { ParentStaff: { idInMusicSheet: 0 } },
                        },
                      },
                    ],
                  },
                ],
              });
            }
          });

          runningWhole = Math.max(measureStartWhole + 1, maxEndWhole);

          // Grand Staff: index 0 is Top Treble (y=1..7), index 1 is Bottom Bass (y=12..18)
          measureList.push([
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                AbsoluteTimestamp: { RealValue: measureStartWhole },
              },
              PositionAndShape: {
                AbsolutePosition: { x: mLeft, y: 1 },
                Size: { width: 12, height: 6 },
              },
              staffEntries: staffEntries1,
            },
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                AbsoluteTimestamp: { RealValue: measureStartWhole },
              },
              PositionAndShape: {
                AbsolutePosition: { x: mLeft, y: 12 },
                Size: { width: 12, height: 6 },
              },
              staffEntries: [],
            },
          ]);
        });

        instance.GraphicSheet = { MeasureList: measureList, MusicPages: [] };
        container.appendChild(svg);
      },
      Dispose: () => undefined,
    };
    return instance;
  },
}));

const GRAND_STAFF_FOUR_MEASURES = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Batch Ops Piece</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <key><fifths>-1</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>112</per-minute></metronome></direction-type>
        <sound tempo="112"/>
      </direction>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>F</step><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="3">
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>A</step><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
    <measure number="4">
      <note><pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch><duration>16</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>16</duration></backup>
      <note><pitch><step>B</step><alter>-1</alter><octave>3</octave></pitch><duration>16</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
</score-partwise>`;

function setupStudioMocks(xml: string) {
  latestRenderedXml = "";
  vi.spyOn(api, "getMe").mockResolvedValue({
    id: "u1",
    email: "user@example.com",
    display_name: "Musician",
    email_verified: true,
    plan_tier: "pro",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });
  vi.spyOn(api, "listTranscriptions").mockResolvedValue([]);
  vi.spyOn(api, "saveScore").mockImplementation(async (pid, score, ver, x) => ({
    id: "s1",
    project_id: pid,
    version: (ver ?? 1) + 1,
    score_json: score,
    musicxml: x ?? "",
    updated_at: new Date().toISOString(),
  }));
  vi.spyOn(api, "getProject").mockResolvedValue({
    id: "batch-1",
    user_id: "u1",
    title: "Batch Ops Piece",
    description: "",
    status: "ready",
    instrument: "piano",
    transcription_mode: "midi_playground",
    duration_seconds: 8,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    media_assets: [],
  });
  vi.spyOn(api, "getScore").mockResolvedValue({
    id: "s1",
    project_id: "batch-1",
    version: 1,
    score_json: {
      title: "Batch Ops Piece",
      tempo_bpm: 112,
      tempo_estimated: false,
      time_signature: "4/4",
      time_signature_estimated: false,
      key_signature: "F",
      key_signature_estimated: false,
      duration_seconds: 8,
      tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "grand", program: 0, muted: false }],
      notes: [
        { id: "n1", pitch_midi: 65, onset_sec: 0, offset_sec: 2, velocity: 84, track_index: 0 },
      ],
      chords: [],
      analysis: { source_type: "midi_playground" },
    },
    musicxml: xml,
    updated_at: new Date().toISOString(),
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/projects/batch-1"]}>
        <AuthProvider>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Multi-Measure Selection & Atomic Batch Clear/Remove", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("selection helpers compute ranges, toggles, and compact labels", () => {
    expect(computeContiguousMeasureRange([1, 2, 3, 4], 4, 2)).toEqual([2, 3, 4]);
    expect(toggleMeasureInSelection([1, 2, 3, 4], [1, 3], 4)).toEqual([1, 3, 4]);
    expect(toggleMeasureInSelection([1, 2, 3, 4], [1, 3, 4], 3)).toEqual([1, 4]);
    expect(formatMeasureRanges([2, 3, 4])).toBe("2–4");
    expect(formatMeasureRanges([1, 3, 4, 6])).toBe("1, 3–4, 6");
  });

  it("clearMeasuresInAllParts and deleteMeasuresFromAllParts preserve attributes, migrate Measure 1 metadata, renumber 1..N, and protect sole Measure 1", () => {
    // 1. Batch clear [2, 3] keeps all 4 measures, fills m2 & m3 with 2-staff rests, preserves M1 & M4 pitches
    const clearedXml = clearMeasuresInAllParts(GRAND_STAFF_FOUR_MEASURES, [2, 3])!;
    const clearedDoc = new DOMParser().parseFromString(clearedXml, "application/xml");
    const clearedMeasures = Array.from(clearedDoc.querySelectorAll("part > measure"));
    expect(clearedMeasures).toHaveLength(4);
    expect(clearedMeasures[0].querySelectorAll("pitch")).toHaveLength(2);
    expect(clearedMeasures[1].querySelectorAll("pitch")).toHaveLength(0);
    expect(clearedMeasures[1].querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
    expect(clearedMeasures[2].querySelectorAll("pitch")).toHaveLength(0);
    expect(clearedMeasures[2].querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
    expect(clearedMeasures[3].querySelectorAll("pitch")).toHaveLength(2);

    // 2. Batch remove leading range [1, 2] -> migrates M1 attributes + tempo into new Measure 1, renumbers 1..2
    const removedLeading = deleteMeasuresFromAllParts(GRAND_STAFF_FOUR_MEASURES, [1, 2])!;
    const remDoc = new DOMParser().parseFromString(removedLeading, "application/xml");
    const remMeasures = Array.from(remDoc.querySelectorAll("part > measure"));
    expect(remMeasures).toHaveLength(2);
    expect(remMeasures.map((m) => m.getAttribute("number"))).toEqual(["1", "2"]);
    expect(remMeasures[0].querySelector("attributes > divisions")?.textContent).toBe("4");
    expect(remMeasures[0].querySelector("attributes > staves")?.textContent).toBe("2");
    expect(remMeasures[0].querySelector("attributes > key > fifths")?.textContent).toBe("-1");
    expect(remMeasures[0].querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("112");
    expect(remMeasures[0].querySelector("note > pitch > step")?.textContent).toBe("A");
    expect(remMeasures[1].querySelector("note > pitch > step")?.textContent).toBe("B");

    // 3. Remove all measures [1, 2, 3, 4] -> retains one valid empty Measure 1 with Grand Staff rests & metadata
    const removedAll = deleteMeasuresFromAllParts(GRAND_STAFF_FOUR_MEASURES, [1, 2, 3, 4])!;
    const allDoc = new DOMParser().parseFromString(removedAll, "application/xml");
    const allMeasures = Array.from(allDoc.querySelectorAll("part > measure"));
    expect(allMeasures).toHaveLength(1);
    expect(allMeasures[0].getAttribute("number")).toBe("1");
    expect(allMeasures[0].querySelectorAll("pitch")).toHaveLength(0);
    expect(allMeasures[0].querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
    expect(allMeasures[0].querySelector("attributes > staves")?.textContent).toBe("2");
    expect(allMeasures[0].querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("112");
    expect(allMeasures[0].querySelector('barline[location="right"] > bar-style')?.textContent).toBe("light-heavy");
  });

  it("supports Shift+Click, Ctrl+Click, Click+Drag marquee, Shift+Arrows, Ctrl+A, individual notehead preservation, and single-Undo batch clear & remove in Studio", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    setupStudioMocks(GRAND_STAFF_FOUR_MEASURES);

    const scrollContainer = await screen.findByTestId("sheet-music-scroll-container");
    await waitFor(() => {
      expect(scrollContainer.querySelector("svg")).not.toBeNull();
    });
    const svgHost = scrollContainer.querySelector("svg")!.parentElement!;
    vi.spyOn(svgHost, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 800,
      bottom: 300,
      width: 800,
      height: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // zoom=0.9 -> scale=9:
    // Measure 1 x=[9..117], Measure 2 x=[126..234], Measure 3 x=[243..351], Measure 4 x=[360..468]
    // Grand Staff height y=[9..162] -> height = 153px!

    // 0. Individual notehead selection works normally without triggering measure selection
    const m2Note = await screen.findByTestId("mock-note-m2-n0");
    fireEvent.click(m2Note, { clientX: (1 + 13 + 2) * 9 + 4, clientY: 28 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: G4");
    expect(screen.queryAllByTestId("selected-measure-highlight")).toHaveLength(0);

    // 1. Click Measure 2 empty space (below treble notehead, inside bass space y=120), then Shift+Click Measure 4
    fireEvent.click(scrollContainer, { clientX: 160, clientY: 120 });
    expect(await screen.findAllByTestId("selected-measure-highlight")).toHaveLength(1);
    fireEvent.click(scrollContainer, { clientX: 400, clientY: 120, shiftKey: true });

    const rangeHighlights = screen.getAllByTestId("selected-measure-highlight");
    expect(rangeHighlights.map((h) => h.getAttribute("data-measure-number"))).toEqual(["2", "3", "4"]);
    // Spans full Grand Staff height (top=9px, bottom=162px => height=153px)
    expect(rangeHighlights[0].style.height).toBe("153px");
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 2–4 (3 bars)",
    );

    // Properties tab shows multi-measure card & batch clear/remove buttons
    fireEvent.click(screen.getByTestId("inspector-tab-properties"));
    expect(screen.getByTestId("inspector-multi-measure-card")).toHaveTextContent(
      "Measures 2–4 (3 bars)",
    );

    // 2. Shift+ArrowLeft contracts range to [2, 3], Shift+ArrowRight expands back to [2, 3, 4]
    fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 2–3 (2 bars)",
    );
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 2–4 (3 bars)",
    );

    // 3. Ctrl+Click toggles Measure 3 out -> non-contiguous "2, 4 (2 bars)"
    fireEvent.click(scrollContainer, { clientX: 280, clientY: 120, ctrlKey: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 2, 4 (2 bars)",
    );

    // 4. Click + Drag marquee sweep from empty staff in Measure 1 to Measure 3 -> selects [1, 2, 3]
    const OrigPointerEvent = globalThis.PointerEvent;
    if (
      !OrigPointerEvent ||
      typeof new OrigPointerEvent("pointerdown", { clientX: 100 }).clientX !== "number"
    ) {
      class PolyfillPointerEvent extends MouseEvent {
        pointerId: number;
        constructor(type: string, params: PointerEventInit = {}) {
          super(type, params);
          this.pointerId = params.pointerId ?? 1;
        }
      }
      globalThis.PointerEvent = PolyfillPointerEvent as unknown as typeof PointerEvent;
    }
    try {
      fireEvent.pointerDown(scrollContainer, { pointerId: 1, button: 0, clientX: 60, clientY: 120 });
      fireEvent.pointerMove(scrollContainer, { pointerId: 1, clientX: 290, clientY: 135 });
      expect(screen.getByTestId("measure-marquee-box")).toBeInTheDocument();
      expect(
        screen.getAllByTestId("selected-measure-highlight").map((h) => h.getAttribute("data-measure-number")),
      ).toEqual(["1", "2", "3"]);
      fireEvent.pointerUp(scrollContainer, { pointerId: 1, clientX: 290, clientY: 135 });
      expect(screen.queryByTestId("measure-marquee-box")).toBeNull();
    } finally {
      globalThis.PointerEvent = OrigPointerEvent;
    }

    // 5. Batch clear selected [1, 2, 3] with Backspace -> replaces contents with whole-measure rests, single Undo restores all!
    fireEvent.keyDown(window, { key: "Backspace" });
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      const bars = Array.from(doc.querySelectorAll("part > measure"));
      expect(bars).toHaveLength(4);
      expect(bars[0].querySelectorAll("pitch")).toHaveLength(0);
      expect(bars[1].querySelectorAll("pitch")).toHaveLength(0);
      expect(bars[2].querySelectorAll("pitch")).toHaveLength(0);
      expect(bars[3].querySelectorAll("pitch")).toHaveLength(2); // m4 untouched
    });

    // Single Ctrl+Z restores F4/F3, G4/G3, A4/A3 in one atomic step
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      const bars = Array.from(doc.querySelectorAll("part > measure"));
      expect(bars).toHaveLength(4);
      expect(bars[0].querySelector("pitch > step")?.textContent).toBe("F");
      expect(bars[2].querySelector("pitch > step")?.textContent).toBe("A");
    });

    // 6. Select [1, 2] and batch remove via Ctrl+Delete -> migrates M1 attributes/tempo & renumbers 1..2, single Undo restores all 4!
    fireEvent.click(scrollContainer, { clientX: 60, clientY: 120 });
    fireEvent.click(scrollContainer, { clientX: 160, clientY: 120, shiftKey: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 1–2 (2 bars)",
    );

    fireEvent.keyDown(window, { key: "Delete", ctrlKey: true });
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      const bars = Array.from(doc.querySelectorAll("part > measure"));
      expect(bars).toHaveLength(2);
      expect(bars.map((b) => b.getAttribute("number"))).toEqual(["1", "2"]);
      expect(bars[0].querySelector("pitch > step")?.textContent).toBe("A");
      expect(bars[0].querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("112");
    });

    // Single Undo restores all 4 measures, then test Edit -> Remove Selected Measures menu item!
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(4);
    });

    fireEvent.click(scrollContainer, { clientX: 280, clientY: 120 });
    fireEvent.click(scrollContainer, { clientX: 400, clientY: 120, shiftKey: true });
    fireEvent.click(screen.getByTestId("notation-menu-edit"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Remove Selected Measures \(2\)/i }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(2);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(4);
    });

    // 7. Ctrl+A selects all 4 measures (while ignoring inputs), and `- Bar` removes all -> retains sole valid Measure 1!
    const ignoredInput = document.createElement("input");
    document.body.appendChild(ignoredInput);
    ignoredInput.focus();
    fireEvent.keyDown(ignoredInput, { key: "a", ctrlKey: true, bubbles: true });
    expect(screen.getByTestId("notation-edit-readout")).not.toHaveTextContent("4 bars");
    ignoredInput.remove();

    scrollContainer.focus();
    fireEvent.keyDown(scrollContainer, { key: "a", ctrlKey: true, bubbles: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent(
      "Selected: Measures 1–4 (4 bars)",
    );

    fireEvent.click(within(screen.getByTestId("notation-inspector-sidebar")).getByRole("button", { name: "Delete measure" }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      const bars = Array.from(doc.querySelectorAll("part > measure"));
      expect(bars).toHaveLength(1);
      expect(bars[0].getAttribute("number")).toBe("1");
      expect(bars[0].querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
    });
  }, 15000);
});
