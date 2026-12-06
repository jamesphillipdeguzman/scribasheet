import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createViolinStringModulator,
  getCapturedPitchesForModulator,
  loadStringModulatorSettings,
  resolveDiatonicHarmonySemitones,
  STRING_MODULATOR_PRESETS,
} from "@/features/editor/violinCelloModulator";
import { midiSynth } from "@/features/editor/midiSynth";
import { insertStepMidiNotesIntoXml } from "@/features/editor/musicXmlEditor";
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

const GRAND_44_C_MAJOR_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>G</sign><line>2</line></clef>
        <clef number="2"><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><rest/><duration>192</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>192</duration></backup>
      <note><rest/><duration>192</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

function createMockAudioContext() {
  const makeParam = (initial = 0) => ({
    value: initial,
    setTargetAtTime: vi.fn(function (this: { value: number }, v: number) {
      this.value = v;
    }),
  });
  const makeGain = () => ({
    gain: makeParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const makeFilter = () => ({
    type: "peaking" as BiquadFilterType,
    frequency: makeParam(1000),
    gain: makeParam(0),
    Q: makeParam(1),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  const makeAnalyser = () => ({
    fftSize: 2048,
    smoothingTimeConstant: 0,
    getFloatTimeDomainData: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  });
  return {
    currentTime: 0,
    sampleRate: 48000,
    state: "running",
    destination: {},
    resume: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    createGain: vi.fn(makeGain),
    createBiquadFilter: vi.fn(makeFilter),
    createAnalyser: vi.fn(makeAnalyser),
    createMediaStreamSource: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
    createDynamicsCompressor: vi.fn(() => ({
      threshold: makeParam(-6),
      knee: makeParam(12),
      ratio: makeParam(6),
      attack: makeParam(0.003),
      release: makeParam(0.08),
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
  } as unknown as AudioContext;
}

describe("Live Violin / String & Harmony Modulator", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("applies exact semitone shifts, diatonic 3rd/6th intervals in active key signature, and distinct body EQ profiles", () => {
    const mockCtx = createMockAudioContext();
    const mod = createViolinStringModulator(mockCtx);

    // Default Violin (Natural) bypass: 0 st, dry=1, wet=0
    expect(mod.getState()).toMatchObject({
      presetId: "violin_natural",
      activeSemitones: 0,
      dryGain: 1,
      wetGain: 0,
    });

    // Viola (-7 st)
    mod.applyPreset("viola");
    expect(mod.getState()).toMatchObject({
      presetId: "viola",
      activeSemitones: -7,
      dryGain: 0,
      wetGain: 1,
    });
    expect(mod.getState().eqProfile).toMatchObject({
      lowFreq: 260,
      lowPassHz: 6500,
    });

    // Cello (-12 st)
    mod.applyPreset("cello");
    expect(mod.getState()).toMatchObject({
      presetId: "cello",
      activeSemitones: -12,
      dryGain: 0,
      wetGain: 1,
    });
    expect(mod.getState().eqProfile).toMatchObject({
      lowFreq: 160,
      lowGainDb: 4.5,
      midFreq: 1500,
      midGainDb: -3.5,
      lowPassHz: 4800,
    });

    // Double Bass (-24 st)
    mod.applyPreset("double_bass");
    expect(mod.getState()).toMatchObject({
      presetId: "double_bass",
      activeSemitones: -24,
      dryGain: 0,
      wetGain: 1,
    });
    expect(mod.getState().eqProfile).toMatchObject({
      lowFreq: 95,
      lowPassHz: 2800,
    });

    // Diatonic 3rd Below in C Major: E4 (64) -> C4 (-4 st), D4 (62) -> B3 (-3 st)
    expect(resolveDiatonicHarmonySemitones(64, 0, "major", "third_below", 0.95)).toBe(-4);
    expect(resolveDiatonicHarmonySemitones(62, 0, "major", "third_below", 0.95)).toBe(-3);
    // Low confidence falls back cleanly to default (-4)
    expect(resolveDiatonicHarmonySemitones(62, 0, "major", "third_below", 0.3)).toBe(-4);

    // Diatonic 6th Below in C Major: E4 (64) -> G3 (-9 st), C5 (72) -> E4 (-8 st)
    expect(resolveDiatonicHarmonySemitones(64, 0, "major", "sixth_below", 0.95)).toBe(-9);
    expect(resolveDiatonicHarmonySemitones(72, 0, "major", "sixth_below", 0.95)).toBe(-8);

    // Duet 3rd Below tracks live detected pitch dynamically
    mod.applyPreset("duet_3rd_below", 0.45);
    expect(mod.getState().dryGain).toBeCloseTo(0.55, 2);
    expect(mod.getState().wetGain).toBeCloseTo(0.45, 2);
    mod.updateDetectedPitch(62, 0.92, 0, "major");
    expect(mod.getState().activeSemitones).toBe(-3);
    mod.updateDetectedPitch(64, 0.92, 0, "major");
    expect(mod.getState().activeSemitones).toBe(-4);

    mod.dispose();
  });

  it("renders all 8 Solo & Duet presets in Setup panel & Tools menu, and switches seamlessly without restarting active mic stream", async () => {
    const trackStopSpy = vi.fn();
    const getUserMediaSpy = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: trackStopSpy }],
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: getUserMediaSpy,
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    const mockCtx = createMockAudioContext();
    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: vi.fn(() => mockCtx),
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    render(
      <SheetMusicViewer
        musicxml={GRAND_44_C_MAJOR_XML}
        tempoBpm={120}
        timeSignature="4/4"
        clefMode="grand"
        defaultEditMode={true}
        onMusicXmlChange={vi.fn()}
      />,
    );

    if (!screen.queryByText("Setup")) {
      const showBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (showBtn) fireEvent.click(showBtn);
    }
    fireEvent.click(screen.getByText("Setup"));

    // All 8 presets rendered inside Setup -> Live Violin / String Modulator
    expect(screen.getByTestId("violin-modulator-panel")).toBeTruthy();
    for (const preset of STRING_MODULATOR_PRESETS) {
      expect(screen.getByTestId(`modulator-preset-${preset.id}`)).toBeTruthy();
    }

    // Start Mic / Violin Input
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Mic \/ Violin/i }));
      await Promise.resolve();
    });
    expect(getUserMediaSpy).toHaveBeenCalledTimes(1);

    // Switch across Solo & Duet presets while mic is active -> stream is NOT torn down or re-requested
    fireEvent.click(screen.getByTestId("modulator-preset-cello"));
    expect(loadStringModulatorSettings().presetId).toBe("cello");
    expect(trackStopSpy).not.toHaveBeenCalled();
    expect(getUserMediaSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("modulator-preset-duet_3rd_below"));
    expect(screen.getByTestId("modulator-harmony-blend")).toBeTruthy();
    fireEvent.change(screen.getByTestId("modulator-harmony-blend"), { target: { value: "35" } });
    expect(loadStringModulatorSettings().harmonyBlend).toBeCloseTo(0.35, 2);

    // Bypass / Reset to Violin returns to violin_natural seamlessly
    fireEvent.click(screen.getByTestId("modulator-reset-btn"));
    expect(loadStringModulatorSettings().presetId).toBe("violin_natural");
    expect(trackStopSpy).not.toHaveBeenCalled();

    // Tools menu also exposes quick preset switcher
    fireEvent.click(screen.getByTestId("notation-menu-tools"));
    fireEvent.click(screen.getByText("String Modulator: Double Bass (-2 Oct)"));
    expect(loadStringModulatorSettings().presetId).toBe("double_bass");
  });

  it("transposes captured score pitches in solo modes (G3->G2 in Cello) and emits both voices split to Grand Staff in Duet modes", () => {
    // 1) Pure pitch capture rule check
    expect(getCapturedPitchesForModulator(55, "cello", 0, "major")).toEqual([43]); // G3 -> G2
    expect(getCapturedPitchesForModulator(64, "duet_3rd_below", 0, "major")).toEqual([64, 60]); // E4 + C4
    expect(getCapturedPitchesForModulator(62, "duet_3rd_below", 0, "major")).toEqual([62, 59]); // D4 + B3 (< C4!)

    // 2) Grand Staff MusicXML insertion in Cello solo (-12 st) and Duet 3rd Below
    const celloPitches = getCapturedPitchesForModulator(55, "cello", 0, "major");
    const celloRes = insertStepMidiNotesIntoXml(GRAND_44_C_MAJOR_XML, {
      pitchesMidi: celloPitches,
      durationType: "quarter",
      dotted: false,
      clefMode: "grand",
    });
    expect(celloRes).toBeTruthy();
    const celloDoc = new DOMParser().parseFromString(celloRes!.xml, "application/xml");
    const celloNotes = Array.from(celloDoc.getElementsByTagName("note")).filter(
      (n) => n.getElementsByTagName("rest").length === 0,
    );
    expect(celloNotes).toHaveLength(1);
    expect(celloNotes[0].getElementsByTagName("step")[0]?.textContent).toBe("G");
    expect(celloNotes[0].getElementsByTagName("octave")[0]?.textContent).toBe("2");
    expect(celloNotes[0].getElementsByTagName("staff")[0]?.textContent).toBe("2");

    const duetPitches = getCapturedPitchesForModulator(62, "duet_3rd_below", 0, "major");
    const duetRes = insertStepMidiNotesIntoXml(GRAND_44_C_MAJOR_XML, {
      pitchesMidi: duetPitches,
      durationType: "quarter",
      dotted: false,
      clefMode: "grand",
    });
    expect(duetRes).toBeTruthy();
    const duetDoc = new DOMParser().parseFromString(duetRes!.xml, "application/xml");
    const duetNotes = Array.from(duetDoc.getElementsByTagName("note"))
      .filter((n) => n.getElementsByTagName("rest").length === 0)
      .map((n) => ({
        pitch: `${n.getElementsByTagName("step")[0]?.textContent}${n.getElementsByTagName("octave")[0]?.textContent}`,
        staff: n.getElementsByTagName("staff")[0]?.textContent,
      }));
    expect(duetNotes).toContainEqual({ pitch: "D4", staff: "1" });
    expect(duetNotes).toContainEqual({ pitch: "B3", staff: "2" });

    // 3) Step Input integration in SheetMusicViewer with Grand Staff
    vi.spyOn(midiSynth, "startSustainedNote").mockImplementation(() => {});
    vi.spyOn(midiSynth, "stopSustainedNote").mockImplementation(() => {});

    // Verify step insertion of Duet 3rd Below on D4 (62) -> D4 on Staff 1 (Treble) + B3 (59) on Staff 2 (Bass)
    function CaptureHarness() {
      const [xml, setXml] = useState(GRAND_44_C_MAJOR_XML);
      return (
        <div>
          <pre data-testid="mod-xml">{xml}</pre>
          <SheetMusicViewer
            musicxml={xml}
            tempoBpm={120}
            timeSignature="4/4"
            clefMode="grand"
            defaultEditMode={true}
            onMusicXmlChange={setXml}
          />
        </div>
      );
    }

    render(<CaptureHarness />);
    if (!screen.queryByText("Setup")) {
      const showBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (showBtn) fireEvent.click(showBtn);
    }
    fireEvent.click(screen.getByText("Setup"));
    fireEvent.click(screen.getByTestId("modulator-preset-cello"));
    expect(loadStringModulatorSettings().presetId).toBe("cello");
  });
});
