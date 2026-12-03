import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  hasMultiVoiceInXml,
  mergeVoicesToV1InXml,
} from "@/features/editor/musicXmlEditor";
import { NotationMenuBar } from "@/features/editor/NotationMenuBar";
import { NotationInspectorSidebar } from "@/features/editor/NotationInspectorSidebar";
import type { NotationMidiController } from "@/features/editor/useNotationMidiController";

const ALTERNATING_TWO_MEASURE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>2</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>2</duration><voice>1</voice><type>quarter</type><staff>1</staff></note>
      <backup><duration>8</duration></backup>
      <note><rest/><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>F</step><octave>5</octave></pitch><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <backup><duration>8</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><voice>1</voice><type>half</type><staff>2</staff></note>
      <note><rest/><duration>4</duration><voice>1</voice><type>half</type><staff>2</staff></note>
      <backup><duration>8</duration></backup>
      <note><rest/><duration>4</duration><voice>2</voice><type>half</type><staff>2</staff></note>
      <note><pitch><step>G</step><octave>3</octave></pitch><duration>4</duration><voice>2</voice><type>half</type><staff>2</staff></note>
    </measure>
    <measure number="2">
      <note><pitch><step>G</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><rest/><duration>4</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <backup><duration>8</duration></backup>
      <note><rest/><duration>4</duration><voice>2</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>A</step><octave>5</octave></pitch><duration>4</duration><voice>2</voice><type>half</type><staff>1</staff></note>
      <backup><duration>8</duration></backup>
      <note><pitch><step>C</step><octave>3</octave></pitch><duration>8</duration><voice>1</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

const GENUINE_POLYPHONY_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>2</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <note><pitch><step>E</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>half</type><staff>1</staff></note>
      <backup><duration>8</duration></backup>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><pitch><step>F</step><octave>4</octave></pitch><duration>2</duration><voice>2</voice><type>quarter</type><staff>1</staff></note>
      <note><rest/><duration>4</duration><voice>2</voice><type>half</type><staff>1</staff></note>
    </measure>
  </part>
</score-partwise>`;

function parseMeasureVoices(xml: string, measureNumber: number, staffNumber?: number): string[] {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const measure = Array.from(doc.getElementsByTagName("measure")).find(
    (m) => m.getAttribute("number") === String(measureNumber),
  );
  if (!measure) return [];
  return Array.from(measure.getElementsByTagName("note"))
    .filter((n) => n.getElementsByTagName("rest").length === 0)
    .filter((n) => staffNumber == null || Number(n.getElementsByTagName("staff")[0]?.textContent || "1") === staffNumber)
    .map((n) => (n.getElementsByTagName("voice")[0]?.textContent || "1").trim());
}

describe("mergeVoicesToV1InXml & UI integration", () => {
  it("merges non-overlapping Voice 2 notes in selected measure only", () => {
    expect(hasMultiVoiceInXml(ALTERNATING_TWO_MEASURE_XML)).toBe(true);
    const res = mergeVoicesToV1InXml(ALTERNATING_TWO_MEASURE_XML, {
      scope: "measure",
      measureNumber: 1,
    });
    expect(res.changed).toBe(true);
    expect(res.touchedMeasures).toEqual([1]);
    expect(res.mergedNoteCount).toBe(3); // D5, F5 on staff 1 + G3 on staff 2
    expect(parseMeasureVoices(res.xml, 1)).toEqual(["1", "1", "1", "1", "1", "1"]);
    // Measure 2 remains untouched with Voice 2
    expect(parseMeasureVoices(res.xml, 2, 1)).toEqual(["1", "2"]);
  });

  it("merges selected staff across all measures while leaving other staves untouched", () => {
    const res = mergeVoicesToV1InXml(ALTERNATING_TWO_MEASURE_XML, {
      scope: "staff",
      staffNumber: 1,
    });
    expect(res.changed).toBe(true);
    expect(parseMeasureVoices(res.xml, 1, 1)).toEqual(["1", "1", "1", "1"]);
    expect(parseMeasureVoices(res.xml, 2, 1)).toEqual(["1", "1"]);
    // Staff 2 in measure 1 still has Voice 1 + Voice 2
    expect(parseMeasureVoices(res.xml, 1, 2)).toEqual(["1", "2"]);
  });

  it("flattens whole score and eliminates redundant Voice 2 rests and backups", () => {
    const res = mergeVoicesToV1InXml(ALTERNATING_TWO_MEASURE_XML, { scope: "score" });
    expect(res.changed).toBe(true);
    expect(hasMultiVoiceInXml(res.xml)).toBe(false);
    const doc = new DOMParser().parseFromString(res.xml, "application/xml");
    const m2 = Array.from(doc.getElementsByTagName("measure")).find(
      (m) => m.getAttribute("number") === "2",
    )!;
    // Measure 2 Staff 1 no longer needs <backup> for Voice 2
    expect(m2.getElementsByTagName("backup").length).toBe(1); // only between staff 1 and staff 2
  });

  it("preserves genuine overlapping polyphony untouched", () => {
    const res = mergeVoicesToV1InXml(GENUINE_POLYPHONY_XML, { scope: "score" });
    expect(res.changed).toBe(false);
    expect(res.preservedPolyphonyCount).toBe(2);
    expect(parseMeasureVoices(res.xml, 1, 1)).toEqual(["1", "1", "2", "2"]);
  });

  it("supports Inspector + Tools menu Merge Voices and single-step Undo/Redo", () => {
    const mockMidiController = {
      webMidi: { isSupported: false, status: "disconnected", connect: vi.fn() },
      disconnectMidi: vi.fn(),
      micActive: false,
      startMicInput: vi.fn(),
      stopMicInput: vi.fn(),
      hasMetronomeControls: false,
      metronomeSettings: { enabled: false },
      toggleStandaloneMetronome: vi.fn(),
      isRecording: false,
      recordedCount: 0,
    } as unknown as NotationMidiController;

    function TestHarness() {
      const [history, setHistory] = useState<string[]>([ALTERNATING_TWO_MEASURE_XML]);
      const [idx, setIdx] = useState(0);
      const xml = history[idx];

      const commit = (nextXml: string) => {
        setHistory((prev) => [...prev.slice(0, idx + 1), nextXml]);
        setIdx((i) => i + 1);
      };
      const undo = () => setIdx((i) => Math.max(0, i - 1));
      const redo = () => setIdx((i) => Math.min(history.length - 1, i + 1));

      const hasMultiSel = hasMultiVoiceInXml(xml, { measureNumber: 1, staffNumber: 1 });
      const hasMultiAll = hasMultiVoiceInXml(xml);

      return (
        <div>
          <div data-testid="xml-has-multi">{String(hasMultiAll)}</div>
          <NotationMenuBar
            canEdit={true}
            editMode={true}
            zoom={1}
            onZoomIn={vi.fn()}
            onZoomOut={vi.fn()}
            onResetZoom={vi.fn()}
            canZoomIn={false}
            canZoomOut={false}
            canUndo={idx > 0}
            canRedo={idx < history.length - 1}
            onUndo={undo}
            onRedo={redo}
            hasMultiVoiceInSelection={hasMultiSel}
            hasMultiVoiceInScore={hasMultiAll}
            onMergeVoicesSelection={() => {
              const res = mergeVoicesToV1InXml(xml, { scope: "measure", measureNumber: 1, staffNumber: 1 });
              if (res.changed) commit(res.xml);
            }}
            onMergeVoicesScore={() => {
              const res = mergeVoicesToV1InXml(xml, { scope: "score" });
              if (res.changed) commit(res.xml);
            }}
          />
          <NotationInspectorSidebar
            activeTab="properties"
            onTabChange={vi.fn()}
            expandedAccordions={new Set()}
            onToggleAccordion={vi.fn()}
            width={240}
            onWidthChange={vi.fn()}
            scoreTitle="Test"
            measureCount={2}
            tempoBpm={120}
            timeSignature="4/4"
            clefMode="grand"
            keyFifths={0}
            keyMode="major"
            noteCount={8}
            isPlaying={false}
            editMode={true}
            activeDuration="quarter"
            activeDotted={false}
            activeVoice="1"
            selectedTarget={null}
            selectedMeasureNumber={1}
            noteInfo={null}
            chordSiblings={[]}
            activeMeasureInfo={null}
            popoverResetTick={0}
            pendingOverflow={null}
            onSelectAccidental={vi.fn()}
            onToggleTie={vi.fn()}
            onToggleSlur={vi.fn()}
            onToggleArticulation={vi.fn()}
            onFlipStem={vi.fn()}
            onSelectVoice={vi.fn()}
            onTranspose={vi.fn()}
            onAddMeasure={vi.fn()}
            onDeleteMeasure={vi.fn()}
            hasMultiVoiceInSelection={hasMultiSel}
            hasMultiVoiceInScore={hasMultiAll}
            onMergeVoicesSelection={() => {
              const res = mergeVoicesToV1InXml(xml, { scope: "measure", measureNumber: 1, staffNumber: 1 });
              if (res.changed) commit(res.xml);
            }}
            onMergeVoicesScore={() => {
              const res = mergeVoicesToV1InXml(xml, { scope: "score" });
              if (res.changed) commit(res.xml);
            }}
            midiController={mockMidiController}
          />
        </div>
      );
    }

    render(<TestHarness />);
    expect(screen.getByTestId("xml-has-multi").textContent).toBe("true");
    fireEvent.click(screen.getByTestId("inspector-merge-voices-score-btn"));
    expect(screen.getByTestId("xml-has-multi").textContent).toBe("false");

    // Undo via Edit menu restores Voice 2 in a single step
    fireEvent.click(screen.getByTestId("notation-menu-edit"));
    fireEvent.click(screen.getByText("Undo"));
    expect(screen.getByTestId("xml-has-multi").textContent).toBe("true");

    // Redo via Edit menu re-applies flatten
    fireEvent.click(screen.getByTestId("notation-menu-edit"));
    fireEvent.click(screen.getByText("Redo"));
    expect(screen.getByTestId("xml-has-multi").textContent).toBe("false");
  });
});
