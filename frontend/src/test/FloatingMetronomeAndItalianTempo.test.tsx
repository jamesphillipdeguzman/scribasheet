import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_METRONOME_SETTINGS,
  getMetronomeBeatAccentRole,
  metronomeEngine,
  type MetronomeSettings,
} from "@/features/editor/metronome";
import {
  extractTempoMarkingsFromXml,
  updateXmlTempoMarking,
} from "@/features/editor/musicXmlEditor";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: class MockOSMD {
    public zoom = 1;
    public DrawingParameters = { defaultColorMusic: "#000000" };
    public Sheet = null;
    public GraphicSheet = null;
    public cursor = { hide: vi.fn(), show: vi.fn(), reset: vi.fn() };
    async load() {
      return undefined;
    }
    render() {
      return undefined;
    }
    clear() {
      return undefined;
    }
  },
}));

const BASE_TWO_MEASURE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <direction placement="above">
        <direction-type>
          <metronome parentheses="no">
            <beat-unit>quarter</beat-unit>
            <per-minute>100</per-minute>
          </metronome>
        </direction-type>
        <sound tempo="100"/>
      </direction>
      <note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>D</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

function ViewerTempoHarness({ initialXml = BASE_TWO_MEASURE_XML }: { initialXml?: string }) {
  const [xml, setXml] = useState(initialXml);
  const [tempo, setTempo] = useState(100);
  const [metSettings, setMetSettings] = useState<MetronomeSettings>({
    ...DEFAULT_METRONOME_SETTINGS,
    enabled: false,
    countInBars: 0,
    volume: 0.75,
  });

  return (
    <div>
      <div data-testid="harness-tempo">{tempo}</div>
      <div data-testid="harness-countin">{metSettings.countInBars}</div>
      <div data-testid="harness-volume">{metSettings.volume}</div>
      <pre data-testid="harness-xml">{xml}</pre>
      <SheetMusicViewer
        musicxml={xml}
        scoreTitle="Tempo Test Score"
        tempoBpm={tempo}
        timeSignature="4/4"
        defaultEditMode={true}
        metronomeSettings={metSettings}
        onMetronomeSettingsChange={setMetSettings}
        onTempoChange={(nextBpm, measureNumber, options) => {
          setTempo(nextBpm);
          const updated = updateXmlTempoMarking(xml, nextBpm, {
            measureNumber,
            expression: options?.expression,
          });
          if (updated) setXml(updated);
        }}
        onMusicXmlChange={(nextXml) => setXml(nextXml)}
      />
    </div>
  );
}

describe("Floating Metronome, Tap Tempo & Italian Tempo Markings", () => {
  beforeEach(() => {
    metronomeEngine.stop();
  });

  afterEach(() => {
    metronomeEngine.stop();
    vi.restoreAllMocks();
  });

  it("Test A: opens Metronome popover, computes 120 BPM from 4 taps 500ms apart, and updates toolbar + MusicXML", () => {
    let nowMs = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);

    render(<ViewerTempoHarness />);

    // Open popover via toolbar Metronome button
    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    expect(screen.getByTestId("floating-metronome-popover")).toBeTruthy();

    const tapBtn = screen.getByTestId("metronome-tap-tempo-btn");
    fireEvent.click(tapBtn);
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("Tap 3 more times...");

    nowMs += 500;
    fireEvent.click(tapBtn);
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("Tap 2 more times...");

    nowMs += 500;
    fireEvent.click(tapBtn);
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("Tap 1 more time...");

    nowMs += 500;
    fireEvent.click(tapBtn);
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("120 BPM");

    expect(screen.getByTestId("harness-tempo").textContent).toBe("120");
    expect((screen.getByTestId("notation-bpm-input") as HTMLInputElement).value).toBe("120");
    expect(screen.getByTestId("harness-xml").textContent).toContain('<sound tempo="120"/>');
    expect(screen.getByTestId("harness-xml").textContent).toContain("<per-minute>120</per-minute>");
  });

  it("supports keyboard T for Tap Tempo while ignoring T inside numeric inputs, and Tools -> Metronome shares the same popover", () => {
    let nowMs = 2000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);

    render(<ViewerTempoHarness />);

    // Open via Tools -> Metronome menu item
    fireEvent.click(screen.getByTestId("notation-menu-tools"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Metronome" }));
    expect(screen.getByTestId("floating-metronome-popover")).toBeTruthy();

    // T inside BPM input must be ignored
    const bpmInput = screen.getByTestId("metronome-bpm-input");
    fireEvent.keyDown(bpmInput, { key: "T" });
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("Tap 4 times or press T");

    // 4 keyboard T presses at 600ms -> 100 BPM
    fireEvent.keyDown(window, { key: "t" });
    nowMs += 600;
    fireEvent.keyDown(window, { key: "T" });
    nowMs += 600;
    fireEvent.keyDown(window, { key: "t" });
    nowMs += 600;
    fireEvent.keyDown(window, { key: "t" });
    expect(screen.getByTestId("metronome-tap-feedback").textContent).toBe("100 BPM");

    // Clicking toolbar Metronome button again closes the same popover instance
    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    expect(screen.queryByTestId("floating-metronome-popover")).toBeNull();
  });

  it("Test B: selecting Allegro from floating popover sets 132 BPM, writes <words>Allegro</words>, and preserves label on manual BPM tweak", () => {
    render(<ViewerTempoHarness />);

    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    const select = screen.getByTestId("metronome-italian-select") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "Allegro" } });

    expect(screen.getByTestId("harness-tempo").textContent).toBe("132");
    expect((screen.getByTestId("notation-bpm-input") as HTMLInputElement).value).toBe("132");
    const xmlAfterAllegro = screen.getByTestId("harness-xml").textContent || "";
    expect(xmlAfterAllegro).toContain("<words>Allegro</words>");
    expect(xmlAfterAllegro).toContain("<per-minute>132</per-minute>");
    expect(xmlAfterAllegro).toContain('<sound tempo="132"/>');
    expect(extractTempoMarkingsFromXml(xmlAfterAllegro)[0]).toMatchObject({
      measureNumber: 1,
      bpm: 132,
      expression: "Allegro",
    });

    // Manual BPM stepper (+1 -> 133) preserves the Allegro expression label
    fireEvent.click(screen.getByTestId("metronome-bpm-inc"));
    expect(screen.getByTestId("harness-tempo").textContent).toBe("133");
    const xmlAfterStep = screen.getByTestId("harness-xml").textContent || "";
    expect(xmlAfterStep).toContain("<words>Allegro</words>");
    expect(xmlAfterStep).toContain('<sound tempo="133"/>');
  });

  it("updates tempo from Left Palettes Sidebar (Italian & numeric shortcuts) without inventing labels", () => {
    render(<ViewerTempoHarness />);

    // Open Inspector sidebar -> Palettes -> Tempo Markings accordion
    if (!screen.queryByTestId("sidebar-tempo-bpm-120")) {
      const toggleBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (toggleBtn) fireEvent.click(toggleBtn);
      const palettesTab = screen.queryByRole("tab", { name: /Palettes/i }) ?? screen.queryByText("Palettes");
      if (palettesTab) fireEvent.click(palettesTab);
      if (!screen.queryByTestId("sidebar-tempo-bpm-120")) {
        const tempoHeader = screen.queryByText("Tempo Markings");
        if (tempoHeader) fireEvent.click(tempoHeader);
      }
    }
    fireEvent.click(screen.getByTestId("sidebar-tempo-bpm-120"));
    expect(screen.getByTestId("harness-tempo").textContent).toBe("120");
    let xml = screen.getByTestId("harness-xml").textContent || "";
    expect(xml).toContain('<sound tempo="120"/>');
    expect(xml).not.toContain("<words>");

    // Select Italian marking Adagio (70 BPM)
    fireEvent.click(screen.getByTestId("sidebar-tempo-adagio"));
    expect(screen.getByTestId("harness-tempo").textContent).toBe("70");
    xml = screen.getByTestId("harness-xml").textContent || "";
    expect(xml).toContain("<words>Adagio</words>");
    expect(xml).toContain('<sound tempo="70"/>');

    // Numeric shortcut ♩ = 80 preserves existing Adagio expression label
    fireEvent.click(screen.getByTestId("sidebar-tempo-bpm-80"));
    expect(screen.getByTestId("harness-tempo").textContent).toBe("80");
    xml = screen.getByTestId("harness-xml").textContent || "";
    expect(xml).toContain("<words>Adagio</words>");
    expect(xml).toContain('<sound tempo="80"/>');
  });

  it("controls audible metronome ON/OFF, Count-in (1 bar), and click volume independently of popover open state", () => {
    const startSpy = vi.spyOn(metronomeEngine, "startStandalone").mockImplementation(() => {});
    const stopSpy = vi.spyOn(metronomeEngine, "stop").mockImplementation(() => {});

    render(<ViewerTempoHarness />);

    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    fireEvent.click(screen.getByTestId("metronome-power-switch"));
    expect(startSpy).toHaveBeenCalledTimes(1);

    // Closing popover must NOT stop the metronome
    fireEvent.click(screen.getByLabelText("Close metronome"));
    expect(screen.queryByTestId("floating-metronome-popover")).toBeNull();
    expect(stopSpy).not.toHaveBeenCalled();

    // Re-open popover, enable Count-in (1 bar), adjust click volume to 45%
    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    fireEvent.click(screen.getByTestId("metronome-countin-toggle"));
    expect(screen.getByTestId("harness-countin").textContent).toBe("1");

    fireEvent.change(screen.getByTestId("metronome-volume-slider"), { target: { value: "45" } });
    expect(Number(screen.getByTestId("harness-volume").textContent)).toBeCloseTo(0.45, 2);

    // Switch metronome OFF stops engine
    fireEvent.click(screen.getByTestId("metronome-power-switch"));
    expect(stopSpy).toHaveBeenCalled();
  });

  it("validates BPM input/slider bounds (20-300) and updates targeted measure without duplicating directions", () => {
    render(<ViewerTempoHarness />);
    fireEvent.click(screen.getByTestId("notation-metronome-btn"));

    const numInput = screen.getByTestId("metronome-bpm-input") as HTMLInputElement;
    fireEvent.change(numInput, { target: { value: "999" } });
    fireEvent.blur(numInput);
    expect(screen.getByTestId("harness-tempo").textContent).toBe("300");

    fireEvent.change(numInput, { target: { value: "5" } });
    fireEvent.keyDown(numInput, { key: "Enter" });
    expect(screen.getByTestId("harness-tempo").textContent).toBe("20");

    // Measure-specific MusicXML update avoids duplicate <direction> entries
    const m2First = updateXmlTempoMarking(BASE_TWO_MEASURE_XML, 132, {
      measureNumber: 2,
      expression: "Allegro",
    })!;
    const m2Second = updateXmlTempoMarking(m2First, 140, {
      measureNumber: 2,
      expression: "Vivace",
    })!;
    const doc = new DOMParser().parseFromString(m2Second, "application/xml");
    const m2 = Array.from(doc.getElementsByTagName("measure")).find(
      (m) => m.getAttribute("number") === "2",
    )!;
    expect(m2.getElementsByTagName("direction").length).toBe(1);
    expect(m2.getElementsByTagName("words")[0]?.textContent).toBe("Vivace");
    expect(m2.getElementsByTagName("sound")[0]?.getAttribute("tempo")).toBe("140");
  });

  it("renders Time Signature selector in Metronome & Tempo popover, syncs MusicXML <time>, and updates metronome accent cycle", () => {
    vi.useFakeTimers();
    const startSpy = vi.spyOn(metronomeEngine, "startStandalone");
    const updateSpy = vi.spyOn(metronomeEngine, "updateStandalone");

    render(<ViewerTempoHarness />);

    fireEvent.click(screen.getByTestId("notation-metronome-btn"));
    const tsSelect = screen.getByTestId("metronome-time-signature-select") as HTMLSelectElement;
    expect(tsSelect.value).toBe("4/4");

    // Enable metronome first -> starts in 4/4
    fireEvent.click(screen.getByTestId("metronome-power-switch"));
    expect(startSpy).toHaveBeenCalledWith(
      expect.objectContaining({ scoreTimeSignature: "4/4" }),
    );

    // Change Time Signature to 3/4 -> updates canonical MusicXML <time> & metronomeEngine
    fireEvent.change(tsSelect, { target: { value: "3/4" } });
    expect(tsSelect.value).toBe("3/4");
    const xml34 = screen.getByTestId("harness-xml").textContent || "";
    expect(xml34).toContain("<beats>3</beats>");
    expect(xml34).toContain("<beat-type>4</beat-type>");
    expect(updateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ scoreTimeSignature: "3/4" }),
    );

    // Verify 3/4 beat accent cycle (beat 1 accented, beats 2 & 3 unaccented)
    expect(getMetronomeBeatAccentRole(1, 3, 4, true)).toEqual({
      isDownbeat: true,
      isCompoundSubdivision: false,
    });
    expect(getMetronomeBeatAccentRole(2, 3, 4, true)).toEqual({
      isDownbeat: false,
      isCompoundSubdivision: false,
    });

    // Change Time Signature to 6/8 -> updates MusicXML <time> and compound 3-beat grouping
    fireEvent.change(tsSelect, { target: { value: "6/8" } });
    expect(tsSelect.value).toBe("6/8");
    expect(screen.getByText("Compound (3-beat)")).toBeTruthy();
    const xml68 = screen.getByTestId("harness-xml").textContent || "";
    expect(xml68).toContain("<beats>6</beats>");
    expect(xml68).toContain("<beat-type>8</beat-type>");
    expect(getMetronomeBeatAccentRole(1, 6, 8, true)).toEqual({
      isDownbeat: true,
      isCompoundSubdivision: false,
    });
    expect(getMetronomeBeatAccentRole(2, 6, 8, true)).toEqual({
      isDownbeat: false,
      isCompoundSubdivision: true,
    });
    expect(getMetronomeBeatAccentRole(4, 6, 8, true)).toEqual({
      isDownbeat: false,
      isCompoundSubdivision: false,
    });

    // Custom meter (e.g. 5/8)
    fireEvent.change(tsSelect, { target: { value: "custom" } });
    fireEvent.change(screen.getByTestId("metronome-custom-beats"), { target: { value: "5" } });
    fireEvent.change(screen.getByTestId("metronome-custom-beattype"), { target: { value: "8" } });
    fireEvent.click(screen.getByTestId("metronome-custom-ts-apply"));
    const xml58 = screen.getByTestId("harness-xml").textContent || "";
    expect(xml58).toContain("<beats>5</beats>");
    expect(xml58).toContain("<beat-type>8</beat-type>");

    vi.useRealTimers();
  });
});
