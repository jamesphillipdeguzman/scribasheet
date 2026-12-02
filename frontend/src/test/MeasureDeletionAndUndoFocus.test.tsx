import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import {
  clampMeasureNumberToXml,
  deleteMeasureFromAllParts,
  revalidateSelectionForXml,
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
            right: 700,
            bottom: 300,
            width: 700,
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
          const mLeft = 1 + mIdx * 13;
          const measureStartWhole = runningWhole;
          let measureCursorWhole = 0;
          let maxEndWhole = measureStartWhole;

          const staffEntries: unknown[] = [];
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

            const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
            g.setAttribute("class", "vf-stavenote");
            const head = document.createElementNS("http://www.w3.org/2000/svg", "g");
            head.setAttribute("class", "vf-notehead");
            head.setAttribute("data-testid", `mock-note-m${mNum}-n${nIdx}`);
            const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
            p.setAttribute("d", "M0 0 L10 0");
            head.appendChild(p);
            g.appendChild(head);
            svg.appendChild(g);

            const midi = (octave + 1) * 12 + (STEP_TO_SEMI[step] ?? 0) + alter;
            staffEntries.push({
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
                        ParentStaffEntry: { ParentStaff: { idInMusicSheet: staff - 1 } },
                      },
                    },
                  ],
                },
              ],
            });
          });

          runningWhole = Math.max(measureStartWhole + 1, maxEndWhole);

          measureList.push([
            {
              MeasureNumber: mNum,
              parentSourceMeasure: {
                MeasureNumber: mNum,
                AbsoluteTimestamp: { RealValue: measureStartWhole },
              },
              PositionAndShape: {
                AbsolutePosition: { x: mLeft, y: 1 },
                Size: { width: 12, height: 10 },
              },
              staffEntries,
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

const GRAND_STAFF_TWO_MEASURES = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Measure Deletion Test</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>-2</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>108</per-minute></metronome></direction-type>
        <sound tempo="108"/>
      </direction>
      <harmony>
        <root><root-step>B</root-step><root-alter>-1</root-alter></root>
        <kind text="">major</kind>
      </harmony>
      <note>
        <pitch><step>B</step><alter>-1</alter><octave>4</octave></pitch>
        <duration>192</duration>
        <voice>1</voice>
        <type>whole</type>
        <staff>1</staff>
        <lyric number="1"><syllabic>single</syllabic><text>La</text></lyric>
      </note>
      <backup><duration>192</duration></backup>
      <note>
        <pitch><step>B</step><alter>-1</alter><octave>2</octave></pitch>
        <duration>192</duration>
        <voice>2</voice>
        <type>whole</type>
        <staff>2</staff>
      </note>
    </measure>
    <measure number="2">
      <note>
        <pitch><step>D</step><octave>5</octave></pitch>
        <duration>192</duration>
        <voice>1</voice>
        <type>whole</type>
        <staff>1</staff>
      </note>
      <backup><duration>192</duration></backup>
      <note>
        <rest/>
        <duration>192</duration>
        <voice>2</voice>
        <type>whole</type>
        <staff>2</staff>
      </note>
    </measure>
  </part>
</score-partwise>`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Measure 1 Deletion, Single-Measure Clearing, and Undo/Redo Focus & Selection", () => {
  it("1-3: deletes Measure 1 across multi-measure score, merges partial <attributes>, migrates tempo <direction>, and prevents duplicates", () => {
    // Measure 2 already defines a partial <attributes> (mid-score <key> change) AND a non-tempo dynamics <sound>
    const partialNextAttrsXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>-1</fifths><mode>major</mode></key>
        <time><beats>3</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>104</per-minute></metronome></direction-type>
        <sound tempo="104"/>
      </direction>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>144</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>144</duration></backup>
      <note><pitch><step>F</step><octave>2</octave></pitch><duration>144</duration><voice>2</voice><type>half</type><dot/><staff>2</staff></note>
    </measure>
    <measure number="2">
      <attributes>
        <key><fifths>1</fifths><mode>major</mode></key>
      </attributes>
      <direction placement="below">
        <direction-type><dynamics><mf/></dynamics></direction-type>
        <sound dynamics="80"/>
      </direction>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>144</duration><voice>1</voice><type>half</type><dot/><staff>1</staff></note>
      <backup><duration>144</duration></backup>
      <note><rest/><duration>144</duration><voice>2</voice><type>half</type><dot/><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

    const afterDelete = deleteMeasureFromAllParts(partialNextAttrsXml, 1);
    expect(afterDelete).not.toBeNull();
    const doc = new DOMParser().parseFromString(afterDelete!, "application/xml");
    const measures = Array.from(doc.querySelectorAll("part > measure"));
    expect(measures).toHaveLength(1);
    const m1 = measures[0];
    expect(m1.getAttribute("number")).toBe("1");

    // Migrated missing initial attributes while preserving Measure 2's <key> without duplicating it
    expect(m1.querySelectorAll("attributes")).toHaveLength(1);
    expect(m1.querySelector("attributes > divisions")?.textContent).toBe("48");
    expect(m1.querySelectorAll("attributes > key")).toHaveLength(1);
    expect(m1.querySelector("attributes > key > fifths")?.textContent).toBe("1");
    expect(m1.querySelector("attributes > time > beats")?.textContent).toBe("3");
    expect(m1.querySelector("attributes > time > beat-type")?.textContent).toBe("4");
    expect(m1.querySelector("attributes > staves")?.textContent).toBe("2");
    expect(m1.querySelector('attributes > clef[number="1"] > sign')?.textContent).toBe("G");
    expect(m1.querySelector('attributes > clef[number="2"] > sign')?.textContent).toBe("F");

    // Tempo direction migrated even though Measure 2 already had <sound dynamics="80"/>
    expect(m1.querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("104");
    expect(m1.querySelector("direction metronome > per-minute")?.textContent).toBe("104");
    // Remaining notes from Measure 2 preserved
    expect(m1.querySelector("note > pitch > step")?.textContent).toBe("G");

    // Duplicate guard: when Measure 2 already has full attributes & tempo, deleting Measure 1 creates NO duplicates
    const dupGuardXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>120</per-minute></metronome></direction-type><sound tempo="120"/></direction>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>192</duration><voice>1</voice><staff>1</staff></note>
    </measure>
    <measure number="2">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>2</fifths></key>
        <time><beats>3</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>92</per-minute></metronome></direction-type><sound tempo="92"/></direction>
      <note><pitch><step>D</step><octave>4</octave></pitch><duration>144</duration><voice>1</voice><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>`;

    const afterDupGuard = deleteMeasureFromAllParts(dupGuardXml, 1)!;
    const dupDoc = new DOMParser().parseFromString(afterDupGuard, "application/xml");
    const remM1 = dupDoc.querySelector("part > measure")!;
    expect(remM1.querySelectorAll("attributes > divisions")).toHaveLength(1);
    expect(remM1.querySelectorAll("attributes > key")).toHaveLength(1);
    expect(remM1.querySelectorAll("attributes > time")).toHaveLength(1);
    expect(remM1.querySelectorAll("attributes > staves")).toHaveLength(1);
    expect(remM1.querySelectorAll("attributes > clef")).toHaveLength(2);
    expect(remM1.querySelectorAll("direction sound[tempo]")).toHaveLength(1);
    expect(remM1.querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("92");
  });

  it("4-6: clears sole remaining Measure 1 into valid full-measure rests preserving metadata across varied meters", () => {
    const oneBarGrand = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>-3</fifths><mode>minor</mode></key>
        <time><beats>3</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome></direction-type>
        <sound tempo="96"/>
      </direction>
      <harmony><root><root-step>C</root-step></root><kind text="m">minor</kind></harmony>
      <note>
        <pitch><step>C</step><octave>5</octave></pitch>
        <duration>96</duration>
        <voice>1</voice>
        <type>half</type>
        <staff>1</staff>
        <lyric number="1"><syllabic>single</syllabic><text>Sing</text></lyric>
      </note>
      <note>
        <chord/>
        <pitch><step>E</step><alter>-1</alter><octave>5</octave></pitch>
        <duration>96</duration>
        <voice>1</voice>
        <type>half</type>
        <staff>1</staff>
      </note>
      <note>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>48</duration>
        <voice>1</voice>
        <type>quarter</type>
        <staff>1</staff>
      </note>
      <backup><duration>144</duration></backup>
      <note>
        <pitch><step>C</step><octave>3</octave></pitch>
        <duration>144</duration>
        <voice>2</voice>
        <type>half</type><dot/>
        <staff>2</staff>
      </note>
      <barline location="right"><bar-style>light-heavy</bar-style></barline>
    </measure>
  </part>
</score-partwise>`;

    const clearedXml = deleteMeasureFromAllParts(oneBarGrand, 1);
    expect(clearedXml).not.toBeNull();
    const doc = new DOMParser().parseFromString(clearedXml!, "application/xml");
    const measures = Array.from(doc.querySelectorAll("part > measure"));
    expect(measures).toHaveLength(1);
    const m1 = measures[0];

    // Structural metadata preserved
    expect(m1.querySelector("attributes > divisions")?.textContent).toBe("48");
    expect(m1.querySelector("attributes > key > fifths")?.textContent).toBe("-3");
    expect(m1.querySelector("attributes > time > beats")?.textContent).toBe("3");
    expect(m1.querySelector("attributes > time > beat-type")?.textContent).toBe("4");
    expect(m1.querySelector("attributes > staves")?.textContent).toBe("2");
    expect(m1.querySelectorAll("attributes > clef")).toHaveLength(2);
    expect(m1.querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("96");
    expect(m1.querySelector("direction metronome > per-minute")?.textContent).toBe("96");
    expect(m1.querySelector('barline[location="right"] > bar-style')?.textContent).toBe("light-heavy");

    // Notes, chords, lyrics, harmonies removed
    expect(m1.querySelectorAll("pitch")).toHaveLength(0);
    expect(m1.querySelectorAll("chord")).toHaveLength(0);
    expect(m1.querySelectorAll("harmony")).toHaveLength(0);
    expect(m1.querySelectorAll("lyric")).toHaveLength(0);

    // Valid Grand Staff measure rests (3/4 at divisions=48 -> duration=144 per staff, separated by <backup>)
    const notes = Array.from(m1.querySelectorAll("note"));
    expect(notes).toHaveLength(2);
    expect(notes[0].querySelector('rest[measure="yes"]')).not.toBeNull();
    expect(notes[0].querySelector("duration")?.textContent).toBe("144");
    expect(notes[0].querySelector("staff")?.textContent).toBe("1");
    expect(m1.querySelector("backup > duration")?.textContent).toBe("144");
    expect(notes[1].querySelector('rest[measure="yes"]')).not.toBeNull();
    expect(notes[1].querySelector("duration")?.textContent).toBe("144");
    expect(notes[1].querySelector("staff")?.textContent).toBe("2");

    // Verify exact measure-rest durations across multiple time signatures (never hardcoded 4/4)
    const meterCases: Array<{ divisions: number; beats: number; beatType: number; expectedDiv: number }> = [
      { divisions: 48, beats: 4, beatType: 4, expectedDiv: 192 },
      { divisions: 48, beats: 3, beatType: 4, expectedDiv: 144 },
      { divisions: 48, beats: 6, beatType: 8, expectedDiv: 144 },
      { divisions: 48, beats: 5, beatType: 4, expectedDiv: 240 },
      { divisions: 48, beats: 2, beatType: 2, expectedDiv: 192 },
      { divisions: 12, beats: 3, beatType: 8, expectedDiv: 18 },
    ];
    for (const tc of meterCases) {
      const singleXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>${tc.divisions}</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>${tc.beats}</beats><beat-type>${tc.beatType}</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>${tc.expectedDiv}</duration><voice>1</voice></note>
    </measure>
  </part>
</score-partwise>`;
      const cleared = deleteMeasureFromAllParts(singleXml, 1)!;
      const d = new DOMParser().parseFromString(cleared, "application/xml");
      const mNotes = Array.from(d.querySelectorAll("part > measure > note"));
      expect(mNotes).toHaveLength(1);
      expect(mNotes[0].querySelector('rest[measure="yes"]')).not.toBeNull();
      expect(mNotes[0].querySelector("duration")?.textContent).toBe(String(tc.expectedDiv));
    }
  });

  it("10 (unit): clamps out-of-range measure/note selections to valid restored score targets", () => {
    expect(clampMeasureNumberToXml(GRAND_STAFF_TWO_MEASURES, 3)).toBe(2);
    expect(clampMeasureNumberToXml(GRAND_STAFF_TWO_MEASURES, 0)).toBe(1);
    const rev = revalidateSelectionForXml(
      GRAND_STAFF_TWO_MEASURES,
      {
        partIndex: 0,
        measureNumber: 5,
        onsetWhole: 1,
        pitchMidi: 74,
        staffNumber: 1,
      },
      null,
    );
    expect(rev.target).not.toBeNull();
    expect(rev.target?.measureNumber).toBe(2);
    expect(rev.target?.pitchMidi).toBe(74);
  });

  it("7-10: Studio Undo/Redo restores focus to notation workspace, keeps selection synced, and allows immediate Delete/Backspace", async () => {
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
    vi.spyOn(api, "saveScore").mockImplementation(async (pid, score, ver, xml) => ({
      id: "s1",
      project_id: pid,
      version: (ver ?? 1) + 1,
      score_json: score,
      musicxml: xml ?? "",
      updated_at: new Date().toISOString(),
    }));
    vi.spyOn(api, "getProject").mockResolvedValue({
      id: "del-1",
      user_id: "u1",
      title: "Delete & Undo Focus Piece",
      description: "",
      status: "ready",
      instrument: "piano",
      transcription_mode: "midi_playground",
      duration_seconds: 4,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      media_assets: [],
    });
    vi.spyOn(api, "getScore").mockResolvedValue({
      id: "s1",
      project_id: "del-1",
      version: 1,
      score_json: {
        title: "Delete & Undo Focus Piece",
        tempo_bpm: 108,
        tempo_estimated: false,
        time_signature: "4/4",
        time_signature_estimated: false,
        key_signature: "Bb",
        key_signature_estimated: false,
        duration_seconds: 4,
        tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "grand", program: 0, muted: false }],
        notes: [
          { id: "n1", pitch_midi: 70, onset_sec: 0, offset_sec: 2, velocity: 84, track_index: 0 },
          { id: "n2", pitch_midi: 74, onset_sec: 2.222, offset_sec: 4, velocity: 84, track_index: 0 },
        ],
        chords: [{ id: "ch1", measure: 1, beat: 1, symbol: "Bb", root: "Bb", quality: "major", onset_sec: 0 }],
        analysis: { source_type: "midi_playground" },
      },
      musicxml: GRAND_STAFF_TWO_MEASURES,
      updated_at: new Date().toISOString(),
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/del-1"]}>
          <AuthProvider>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const scrollContainer = await screen.findByTestId("sheet-music-scroll-container");
    await waitFor(() => {
      expect(scrollContainer.querySelector("svg")).not.toBeNull();
    });

    const svgHost = scrollContainer.querySelector("svg")!.parentElement!;
    vi.spyOn(svgHost, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 700,
      bottom: 300,
      width: 700,
      height: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Click empty area of Measure 1 (zoom=0.9 -> scale=9; Measure 1 is x=[9..117], y=[9..99])
    fireEvent.click(scrollContainer, { clientX: 50, clientY: 50 });
    expect(await screen.findByTestId("selected-measure-highlight")).toHaveAttribute(
      "aria-label",
      "Selected Measure 1",
    );
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Measure 1");

    // 1. Delete Measure 1 (multi-measure -> migrates Measure 1 metadata into Measure 2 -> 1 measure left)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", cancelable: true }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(1);
      expect(doc.querySelector("part > measure note > pitch > step")?.textContent).toBe("D");
    });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Measure 1");

    // 2. Click Toolbar Undo button (simulating browser focus on button first) -> restores 2 measures & focuses workspace
    const undoBtn = screen.getByRole("button", { name: /^Undo$/i });
    undoBtn.focus();
    expect(document.activeElement).toBe(undoBtn);
    fireEvent.click(undoBtn);

    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(2);
      expect(doc.querySelector('part > measure[number="1"] note > pitch > step')?.textContent).toBe("B");
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(scrollContainer);
    });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Measure 1");

    // 3. Immediately press Backspace WITHOUT clicking score again -> deletes Measure 1 again!
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", cancelable: true }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(1);
    });

    // 4. Undo again then Redo -> Redo reapplies deletion and restores focus to scrollContainer
    const undoBtn2 = screen.getByRole("button", { name: /^Undo$/i });
    fireEvent.click(undoBtn2);
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(2);
    });
    const redoBtn = screen.getByRole("button", { name: /^Redo$/i });
    redoBtn.focus();
    fireEvent.click(redoBtn);
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(1);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(scrollContainer);
    });

    // 5. Now only Measure 1 remains! Pressing Delete clears Measure 1 into full-measure rests (both staves)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", cancelable: true }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      const measures = Array.from(doc.querySelectorAll("part > measure"));
      expect(measures).toHaveLength(1);
      expect(measures[0].querySelectorAll("pitch")).toHaveLength(0);
      expect(measures[0].querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
      expect(measures[0].querySelector("attributes > staves")?.textContent).toBe("2");
      expect(measures[0].querySelector("direction sound[tempo]")?.getAttribute("tempo")).toBe("108");
    });

    // Undo restores the D5 bar cleanly!
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(latestRenderedXml, "application/xml");
      expect(doc.querySelectorAll("part > measure")).toHaveLength(1);
      expect(doc.querySelector("part > measure note > pitch > step")?.textContent).toBe("D");
    });
  }, 15000);

  it("focus guard & - Bar button: clears single remaining measure via - Bar while not stealing focus from active text inputs", async () => {
    const onConfirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onMusicXmlChange = vi.fn();

    const singleBarXml = deleteMeasureFromAllParts(GRAND_STAFF_TWO_MEASURES, 1)!;
    render(
      <SheetMusicViewer
        musicxml={singleBarXml}
        defaultEngine="osmd"
        defaultEditMode={true}
        onMusicXmlChange={onMusicXmlChange}
      />,
    );

    const scrollContainer = await screen.findByTestId("sheet-music-scroll-container");
    await waitFor(() => {
      expect(scrollContainer.querySelector("svg")).not.toBeNull();
    });
    const svgHost = scrollContainer.querySelector("svg")!.parentElement!;
    vi.spyOn(svgHost, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 700,
      bottom: 300,
      width: 700,
      height: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Click Measure 1 and ensure text inputs ignore Delete
    fireEvent.click(scrollContainer, { clientX: 50, clientY: 50 });
    expect(await screen.findByTestId("selected-measure-highlight")).toHaveAttribute(
      "aria-label",
      "Selected Measure 1",
    );

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));
    expect(onMusicXmlChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    input.remove();

    // Click - Bar button -> clears sole Measure 1 cleanly
    const delBtn = screen.getByRole("button", { name: "Delete measure" });
    expect(delBtn).not.toBeDisabled();
    fireEvent.click(delBtn);

    expect(onConfirmSpy).toHaveBeenCalledTimes(1);
    expect(onMusicXmlChange).toHaveBeenCalledTimes(1);
    const clearedDoc = new DOMParser().parseFromString(
      onMusicXmlChange.mock.calls[0][0],
      "application/xml",
    );
    expect(clearedDoc.querySelectorAll("part > measure")).toHaveLength(1);
    expect(clearedDoc.querySelectorAll('rest[measure="yes"]')).toHaveLength(2);
    expect(clearedDoc.querySelectorAll("pitch")).toHaveLength(0);
  });
});
