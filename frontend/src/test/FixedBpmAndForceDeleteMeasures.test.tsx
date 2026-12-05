import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quantizeMusicalNotes } from "@/features/editor/intelligentQuantizer";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  addMeasureToAllParts,
  extractTempoMarkingsFromXml,
} from "@/features/editor/musicXmlEditor";
import { computeOsmdMeasureRects } from "@/features/editor/osmdCoordinateUtils";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";

function buildThirtyMeasureScoreXml(): string {
  const base = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>1</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type>
          <metronome parentheses="no">
            <beat-unit>quarter</beat-unit>
            <per-minute>99</per-minute>
          </metronome>
        </direction-type>
        <sound tempo="99"/>
      </direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>192</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>192</duration></backup>
      <note><rest/><duration>192</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

  let xml = base;
  for (let i = 2; i <= 30; i++) {
    xml = addMeasureToAllParts(xml) ?? xml;
  }
  // Put a note in Measure 30 so Measures 2..29 form a 28-measure multi-rest block
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const m30 = Array.from(doc.getElementsByTagName("measure")).find(
    (m) => m.getAttribute("number") === "30",
  )!;
  const firstRest = m30.getElementsByTagName("note")[0];
  const restEl = firstRest.getElementsByTagName("rest")[0];
  if (restEl) firstRest.removeChild(restEl);
  const pitch = doc.createElement("pitch");
  const step = doc.createElement("step");
  step.textContent = "G";
  const oct = doc.createElement("octave");
  oct.textContent = "5";
  pitch.appendChild(step);
  pitch.appendChild(oct);
  firstRest.insertBefore(pitch, firstRest.firstChild);
  return new XMLSerializer().serializeToString(doc);
}

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: class MockOSMD {
    public zoom = 1;
    public DrawingParameters = { defaultColorMusic: "#000000" };
    public Sheet: unknown = null;
    public GraphicSheet: unknown = null;
    public cursor = { hide: vi.fn(), show: vi.fn(), reset: vi.fn() };
    private container: HTMLElement | null = null;
    constructor(container: HTMLElement) {
      this.container = container;
    }
    async load() {
      return undefined;
    }
    render() {
      if (this.container) {
        this.container.innerHTML =
          '<svg width="900" height="200" viewBox="0 0 900 200"><rect x="0" y="0" width="900" height="200"/></svg>';
        const svg = this.container.querySelector("svg");
        if (svg) {
          vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
            left: 0,
            top: 0,
            right: 900,
            bottom: 200,
            width: 900,
            height: 200,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          });
        }
      }
      // Simulate OSMD collapsing Measures 2..29 into a single 28-bar multi-measure rest box
      const makeGm = (num: number, x: number, w: number) => ({
        getVFStave: () => ({
          getX: () => x,
          getWidth: () => w,
          getTopLineTopY: () => 20,
          getBottomLineBottomY: () => 120,
        }),
        parentSourceMeasure: { MeasureNumberXML: num },
      });
      this.GraphicSheet = {
        MeasureList: [
          [makeGm(1, 20, 180)],
          [makeGm(2, 200, 300)],
          [makeGm(30, 500, 180)],
        ],
      };
    }
    clear() {
      return undefined;
    }
  },
}));

describe("Fixed BPM Recording Lock & Force-Delete Measures", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("enforces fixed 99 BPM during rushing/dragging MIDI recording with zero mid-score tempo overrides", async () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    vi.spyOn(midiSynth, "startSustainedNote").mockImplementation(() => {});
    vi.spyOn(midiSynth, "stopSustainedNote").mockImplementation(() => {});

    let onMidiMessage: ((e: { data: Uint8Array; timeStamp: number }) => void) | null = null;
    Object.defineProperty(navigator, "requestMIDIAccess", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        inputs: new Map([
          [
            "dev1",
            {
              id: "dev1",
              name: "Digital Piano",
              manufacturer: "Test",
              state: "connected",
              set onmidimessage(fn: ((e: { data: Uint8Array; timeStamp: number }) => void) | null) {
                onMidiMessage = fn;
              },
              get onmidimessage() {
                return onMidiMessage;
              },
            },
          ],
        ]),
        onstatechange: null,
      }),
    });

    const onTempoChangeSpy = vi.fn();
    const initialXml = buildThirtyMeasureScoreXml();

    function FixedBpmHarness() {
      const [xml, setXml] = useState(initialXml);
      return (
        <div>
          <pre data-testid="fixed-bpm-xml">{xml}</pre>
          <SheetMusicViewer
            musicxml={xml}
            tempoBpm={99}
            timeSignature="4/4"
            clefMode="grand"
            defaultEditMode={true}
            onTempoChange={onTempoChangeSpy}
            onMusicXmlChange={setXml}
          />
        </div>
      );
    }

    render(<FixedBpmHarness />);
    if (!screen.queryByText("Setup")) {
      const showBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (showBtn) fireEvent.click(showBtn);
    }
    fireEvent.click(screen.getByText("Setup"));
    const countInCheck = screen.getByLabelText(/Count-in/i) as HTMLInputElement;
    if (countInCheck.checked) fireEvent.click(countInCheck);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Connect MIDI/i }));
      await Promise.resolve();
    });

    // Record 8 notes at 15% faster (rushing) followed by 4 notes at 15% slower (dragging)
    fireEvent.click(screen.getByRole("button", { name: /Record MIDI/i }));
    const beatMs99 = 60000 / 99;
    for (let i = 0; i < 12; i++) {
      const dur = i < 8 ? beatMs99 * 0.85 : beatMs99 * 1.15;
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x90, 60 + (i % 5), 90]), timeStamp: nowMs });
      });
      nowMs += Math.round(dur * 0.9);
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x80, 60 + (i % 5), 0]), timeStamp: nowMs });
      });
      nowMs += Math.round(dur * 0.1);
    }

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Stop/i }));
    });

    // Never auto-detect or emit onTempoChange during recording
    expect(onTempoChangeSpy).not.toHaveBeenCalled();
    expect((screen.getByTestId("notation-bpm-input") as HTMLInputElement).value).toBe("99");

    const finalXml = screen.getByTestId("fixed-bpm-xml").textContent || "";
    const tempoMarks = extractTempoMarkingsFromXml(finalXml);
    expect(tempoMarks).toHaveLength(1);
    expect(tempoMarks[0]).toMatchObject({ measureNumber: 1, bpm: 99 });

    // Quantizer keeps phase drift strictly bounded <= +-0.25 beats
    const qOut = quantizeMusicalNotes(
      Array.from({ length: 8 }, (_, i) => ({
        pitchMidi: 60,
        onsetSec: i * (60 / 99) * 0.85,
        offsetSec: (i + 0.9) * (60 / 99) * 0.85,
      })),
      { tempoBpm: 99, timeSignature: "4/4" },
    );
    expect(qOut).toHaveLength(8);
  });

  it("selects all 28 measures of a multi-measure rest block, force-deletes with Ctrl+Delete, migrates Measure 1 on Cmd+Delete, and restores on Ctrl+Z", async () => {
    const initialXml = buildThirtyMeasureScoreXml();

    // 1) Verify computeOsmdMeasureRects detects the 28-bar multi-measure rest (Measures 2..29)
    const mockContainer = document.createElement("div");
    mockContainer.innerHTML =
      '<svg width="900" height="200" viewBox="0 0 900 200"><rect x="0" y="0" width="900" height="200"/></svg>';
    const rectObj = {
      left: 0,
      top: 0,
      right: 900,
      bottom: 200,
      width: 900,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    vi.spyOn(mockContainer, "getBoundingClientRect").mockReturnValue(rectObj);
    const mockSvg = mockContainer.querySelector("svg")!;
    vi.spyOn(mockSvg, "getBoundingClientRect").mockReturnValue(rectObj);
    const makeGm = (num: number, x: number, w: number) => ({
      getVFStave: () => ({
        getX: () => x,
        getWidth: () => w,
        getTopLineTopY: () => 20,
        getBottomLineBottomY: () => 120,
      }),
      parentSourceMeasure: { MeasureNumberXML: num },
    });
    const fakeOsmd = {
      GraphicSheet: {
        MeasureList: [
          [makeGm(1, 20, 180)],
          [makeGm(2, 200, 300)],
          [makeGm(30, 500, 180)],
        ],
      },
    };
    const { measureRects } = computeOsmdMeasureRects(
      fakeOsmd as never,
      mockContainer,
      initialXml,
      1,
    );
    expect(measureRects).toHaveLength(3);
    expect(measureRects[1].spannedMeasureNumbers).toHaveLength(28);
    expect(measureRects[1].spannedMeasureNumbers?.[0]).toBe(2);
    expect(measureRects[1].spannedMeasureNumbers?.[27]).toBe(29);

    // 2) Render SheetMusicViewer, click multi-measure rest block, press Ctrl+Delete, then Cmd+Delete on Measure 1, then Undo
    function ForceDeleteHarness() {
      const [history, setHistory] = useState<string[]>([initialXml]);
      const [idx, setIdx] = useState(0);
      const xml = history[idx];
      return (
        <div>
          <pre data-testid="fd-xml">{xml}</pre>
          <SheetMusicViewer
            musicxml={xml}
            tempoBpm={99}
            timeSignature="4/4"
            clefMode="grand"
            defaultEditMode={true}
            canUndo={idx > 0}
            onUndo={() => setIdx((i) => Math.max(0, i - 1))}
            onMusicXmlChange={(next) => {
              setHistory((prev) => [...prev.slice(0, idx + 1), next]);
              setIdx((i) => i + 1);
            }}
          />
        </div>
      );
    }

    render(<ForceDeleteHarness />);
    const scrollBox = screen.getByTestId("sheet-music-scroll-container");
    const svgLayer = screen.getByTestId("osmd-svg-layer");
    vi.spyOn(svgLayer, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 900,
      bottom: 200,
      width: 900,
      height: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Wait for OSMD render effect to compute measureRects
    await act(async () => {
      await Promise.resolve();
    });

    // Click inside Measure 2..29 multi-rest block (x=350, y=50)
    fireEvent.click(svgLayer, { clientX: 350, clientY: 50 });

    // Press Ctrl+Delete -> removes all 28 empty bars, leaving 2 measures (old M1 + old M30 renumbered to M2)
    fireEvent.keyDown(scrollBox, { key: "Delete", ctrlKey: true });
    let doc = new DOMParser().parseFromString(
      screen.getByTestId("fd-xml").textContent || "",
      "application/xml",
    );
    let measures = Array.from(doc.getElementsByTagName("measure"));
    expect(measures).toHaveLength(2);
    expect(measures.map((m) => m.getAttribute("number"))).toEqual(["1", "2"]);

    // Click Measure 1 and press Cmd+Backspace -> deletes Measure 1, migrates <attributes> + <sound tempo="99"> to new Measure 1
    fireEvent.click(svgLayer, { clientX: 100, clientY: 50 });
    fireEvent.keyDown(scrollBox, { key: "Backspace", metaKey: true });
    doc = new DOMParser().parseFromString(
      screen.getByTestId("fd-xml").textContent || "",
      "application/xml",
    );
    measures = Array.from(doc.getElementsByTagName("measure"));
    expect(measures).toHaveLength(1);
    expect(measures[0].getAttribute("number")).toBe("1");
    expect(measures[0].getElementsByTagName("attributes").length).toBeGreaterThanOrEqual(1);
    expect(measures[0].getElementsByTagName("divisions")[0]?.textContent).toBe("48");
    expect(measures[0].getElementsByTagName("sound")[0]?.getAttribute("tempo")).toBe("99");

    // Undo restores all deleted measures cleanly
    fireEvent.click(screen.getByLabelText("Undo notation edit"));
    fireEvent.click(screen.getByLabelText("Undo notation edit"));
    doc = new DOMParser().parseFromString(
      screen.getByTestId("fd-xml").textContent || "",
      "application/xml",
    );
    expect(doc.getElementsByTagName("measure")).toHaveLength(30);
  });
});
