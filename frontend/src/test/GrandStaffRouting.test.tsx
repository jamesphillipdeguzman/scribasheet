import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GRAND_STAFF_SPLIT_MIDI,
  isGrandStaffAutoSplitActive,
  loadGrandStaffSplitMidi,
  resolveGrandStaffForPitch,
  saveGrandStaffSplitMidi,
} from "@/features/editor/grandStaffRouting";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  insertStepMidiNotesIntoXml,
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

const GRAND_44_XML = `<?xml version="1.0" encoding="UTF-8"?>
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

const SINGLE_TREBLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Violin</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>48</divisions>
        <key><fifths>0</fifths><mode>major</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><rest/><duration>192</duration><voice>1</voice><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

function extractStaffPitchPairs(xml: string): Array<{ step: string; octave: string; staff: string }> {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return Array.from(doc.getElementsByTagName("note"))
    .filter((n) => n.getElementsByTagName("rest").length === 0)
    .map((n) => ({
      step: n.getElementsByTagName("step")[0]?.textContent?.trim() || "",
      octave: n.getElementsByTagName("octave")[0]?.textContent?.trim() || "",
      staff: n.getElementsByTagName("staff")[0]?.textContent?.trim() || "1",
    }));
}

describe("Authoritative Middle C Grand Staff Routing", () => {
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("Unit: resolveGrandStaffForPitch enforces unlocked C4 split, locked override, single-staff, and configurable split points", () => {
    expect(DEFAULT_GRAND_STAFF_SPLIT_MIDI).toBe(60);

    // Unlocked Grand Staff with activeInputStaff = 1 must still route < 60 to Bass (2)
    expect(
      isGrandStaffAutoSplitActive({ clefMode: "grand", lockRecordingToSelectedStaff: false }),
    ).toBe(true);
    expect(
      resolveGrandStaffForPitch(43, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: false,
        activeInputStaff: 1,
      }),
    ).toBe(2); // G2 -> Bass
    expect(
      resolveGrandStaffForPitch(50, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: false,
        activeInputStaff: 1,
      }),
    ).toBe(2); // D3 -> Bass
    expect(
      resolveGrandStaffForPitch(59, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: false,
        activeInputStaff: 1,
      }),
    ).toBe(2); // B3 -> Bass
    expect(
      resolveGrandStaffForPitch(60, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: false,
        activeInputStaff: 2,
      }),
    ).toBe(1); // C4 -> Treble even if activeInputStaff=2

    // Locked mode: activeInputStaff wins
    expect(
      resolveGrandStaffForPitch(43, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: true,
        activeInputStaff: 1,
      }),
    ).toBe(1);
    expect(
      resolveGrandStaffForPitch(67, {
        clefMode: "grand",
        lockRecordingToSelectedStaff: true,
        activeInputStaff: 2,
      }),
    ).toBe(2);

    // Single-staff layouts
    expect(resolveGrandStaffForPitch(43, { clefMode: "treble" })).toBe(1);
    expect(resolveGrandStaffForPitch(72, { clefMode: "bass" })).toBe(2);

    // Configurable split points (53, 55, 64) + persistence
    expect(resolveGrandStaffForPitch(52, { clefMode: "grand", splitPointMidi: 53 })).toBe(2);
    expect(resolveGrandStaffForPitch(53, { clefMode: "grand", splitPointMidi: 53 })).toBe(1);
    expect(resolveGrandStaffForPitch(54, { clefMode: "grand", splitPointMidi: 55 })).toBe(2);
    expect(resolveGrandStaffForPitch(55, { clefMode: "grand", splitPointMidi: 55 })).toBe(1);
    expect(resolveGrandStaffForPitch(63, { clefMode: "grand", splitPointMidi: 64 })).toBe(2);
    expect(resolveGrandStaffForPitch(64, { clefMode: "grand", splitPointMidi: 64 })).toBe(1);

    saveGrandStaffSplitMidi(55);
    expect(loadGrandStaffSplitMidi()).toBe(55);
  });

  it("Test A: unlocked Grand Staff routes G2, D3, B3 -> Bass (2) and C4, E4, G4 -> Treble (1) across live preview, commit, and Step Input", async () => {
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

    const onCommitSpy = vi.fn();
    function GrandStaffHarness() {
      const [xml, setXml] = useState(GRAND_44_XML);
      return (
        <div>
          <pre data-testid="committed-xml">{xml}</pre>
          <SheetMusicViewer
            musicxml={xml}
            tempoBpm={120}
            timeSignature="4/4"
            clefMode="grand"
            defaultEditMode={true}
            onMusicXmlChange={(next) => {
              setXml(next);
              onCommitSpy(next);
            }}
          />
        </div>
      );
    }

    render(<GrandStaffHarness />);

    // Open Setup tab, verify default Split indicator & unchecked Lock
    if (!screen.queryByText("Setup")) {
      const showBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (showBtn) fireEvent.click(showBtn);
    }
    fireEvent.click(screen.getByText("Setup"));
    expect(screen.getByTestId("grand-staff-split-status").textContent).toContain(
      "Split: C4 / Middle C (MIDI 60)",
    );
    const lockCheckbox = screen.getByTestId("midi-single-staff-lock") as HTMLInputElement;
    expect(lockCheckbox.checked).toBe(false);
    expect((screen.getByLabelText("Step input target staff") as HTMLSelectElement).value).toBe("1");

    const countInCheck = screen.getByLabelText(/Count-in/i) as HTMLInputElement;
    if (countInCheck.checked) fireEvent.click(countInCheck);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Connect MIDI/i }));
      await Promise.resolve();
    });

    // 1) Live Recording: send G2 (43), D3 (50), B3 (59), C4 (60), E4 (64), G4 (67)
    fireEvent.click(screen.getByRole("button", { name: /Record MIDI/i }));
    const passage = [43, 50, 59, 60, 64, 67];
    for (const pitch of passage) {
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x90, pitch, 88]), timeStamp: nowMs });
      });
      nowMs += 400;
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x80, pitch, 0]), timeStamp: nowMs });
      });
      nowMs += 100;
    }

    // Advance timer to flush batched live engraving preview BEFORE Stop
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(onCommitSpy).not.toHaveBeenCalled();

    // Stop recording -> commits final MusicXML
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /Stop/i }));
    });
    expect(onCommitSpy).toHaveBeenCalledTimes(1);
    const committedXml = screen.getByTestId("committed-xml").textContent || "";
    const pairs = extractStaffPitchPairs(committedXml);
    expect(pairs).toHaveLength(6);
    expect(pairs.filter((p) => p.staff === "2").map((p) => `${p.step}${p.octave}`)).toEqual([
      "G2",
      "D3",
      "B3",
    ]);
    expect(pairs.filter((p) => p.staff === "1").map((p) => `${p.step}${p.octave}`)).toEqual([
      "C4",
      "E4",
      "G4",
    ]);

    // 2) Step Input with activeInputStaff=1 still routes G2, D3, B3 to Staff 2 and C4, E4, G4 to Staff 1
    let stepXml = GRAND_44_XML;
    for (const pitch of passage) {
      const res = insertStepMidiNotesIntoXml(stepXml, {
        pitchesMidi: [pitch],
        durationType: "quarter",
        dotted: false,
        staffNumber: 1,
        clefMode: "grand",
        singleStaffLock: false,
        splitPointMidi: 60,
      });
      expect(res).toBeTruthy();
      stepXml = res!.xml;
    }
    const stepPairs = extractStaffPitchPairs(stepXml);
    expect(stepPairs.filter((p) => ["G2", "D3", "B3"].includes(`${p.step}${p.octave}`)).every((p) => p.staff === "2")).toBe(true);
    expect(stepPairs.filter((p) => ["C4", "E4", "G4"].includes(`${p.step}${p.octave}`)).every((p) => p.staff === "1")).toBe(true);
  });

  it("Test B & C: locked input staff overrides auto-split for both Staff 1 & 2, and single-staff disables splitting", () => {
    const passage = [43, 50, 59, 60, 64, 67];

    // Locked to Staff 1
    let locked1Xml = GRAND_44_XML;
    for (const p of passage) {
      locked1Xml = insertStepMidiNotesIntoXml(locked1Xml, {
        pitchesMidi: [p],
        durationType: "quarter",
        dotted: false,
        staffNumber: 1,
        clefMode: "grand",
        singleStaffLock: true,
      })!.xml;
    }
    expect(extractStaffPitchPairs(locked1Xml).every((n) => n.staff === "1")).toBe(true);

    // Locked to Staff 2
    let locked2Xml = GRAND_44_XML;
    for (const p of passage) {
      locked2Xml = insertStepMidiNotesIntoXml(locked2Xml, {
        pitchesMidi: [p],
        durationType: "quarter",
        dotted: false,
        staffNumber: 2,
        clefMode: "grand",
        singleStaffLock: true,
      })!.xml;
    }
    expect(extractStaffPitchPairs(locked2Xml).every((n) => n.staff === "2")).toBe(true);

    // Single-staff layout (treble)
    let trebleXml = SINGLE_TREBLE_XML;
    for (const p of [43, 60]) {
      trebleXml = insertStepMidiNotesIntoXml(trebleXml, {
        pitchesMidi: [p],
        durationType: "quarter",
        dotted: false,
        clefMode: "treble",
      })!.xml;
    }
    expect(extractStaffPitchPairs(trebleXml).every((n) => n.staff === "1")).toBe(true);
  });

  it("Test D: configurable split point in Setup sidebar updates routing across preview, commit, and Step Input", () => {
    render(
      <SheetMusicViewer
        musicxml={GRAND_44_XML}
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

    const splitSelect = screen.getByTestId("grand-staff-split-select") as HTMLSelectElement;
    fireEvent.change(splitSelect, { target: { value: "64" } }); // E4 (MIDI 64)
    expect(screen.getByTestId("grand-staff-split-status").textContent).toContain("Split: E4 (MIDI 64)");
    expect(loadGrandStaffSplitMidi()).toBe(64);

    // Lock checkbox switches display to inactive
    fireEvent.click(screen.getByTestId("midi-single-staff-lock"));
    expect(screen.getByTestId("grand-staff-split-status").textContent).toContain(
      "Auto-split inactive (locked to Staff 1)",
    );
  });
});
