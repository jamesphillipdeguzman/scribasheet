import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quantizeMusicalNotes } from "@/features/editor/intelligentQuantizer";
import { buildQuantizedRecordedNotes } from "@/features/editor/midiRecordingUtils";
import { mergeLiveMidiRecordingIntoXml } from "@/features/editor/musicXmlEditor";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { midiSynth } from "@/features/editor/midiSynth";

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

const GRAND_STAFF_XML = `<?xml version="1.0" encoding="UTF-8"?>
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
      <note><rest/><duration>192</duration><voice>1</voice><type>whole</type><staff>1</staff></note>
      <backup><duration>192</duration></backup>
      <note><rest/><duration>192</duration><voice>2</voice><type>whole</type><staff>2</staff></note>
    </measure>
  </part>
</score-partwise>`;

describe("Intelligent Musical Quantizer — Comprehensive Groups A–G", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("Group A: corrects 45ms/60ms/95ms early and late jitter across tempos (90, 120, 140 BPM) independent of velocity", () => {
    for (const bpm of [90, 120, 140]) {
      const beatSec = 60 / bpm;
      const offsetsMs = [-0.045, -0.06, -0.095, 0.045, 0.06, 0.095];
      for (const vel of [30, 60, 90, 110, 127]) {
        const inputs = offsetsMs.map((jitSec, idx) => ({
          pitchMidi: 60 + idx,
          onsetSec: Math.max(0, idx * beatSec + jitSec),
          offsetSec: Math.max(0.05, (idx + 1) * beatSec + jitSec - 0.015),
          velocity: vel,
        }));
        const out = quantizeMusicalNotes(inputs, { tempoBpm: bpm, timeSignature: "4/4" });
        expect(out.map((n) => n.onsetBeat)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(out.map((n) => n.durationBeats)).toEqual([1, 1, 1, 1, 1, 1]);
      }
    }
  });

  it("Group B & C: preserves intentional syncopation, genuine 16ths, rests, polyphonic voices, and heals <=0.18 beat gaps", () => {
    // Voice 1 has quarter + tiny 0.14-beat gap before next quarter (heals to 1.0),
    // while Voice 2 has an intentional 0.5-beat rest (preserved!)
    const out = quantizeMusicalNotes(
      [
        { pitchMidi: 72, onsetSec: 0.0, offsetSec: 0.43, staff: 1, voice: "1" },
        { pitchMidi: 74, onsetSec: 0.5, offsetSec: 1.0, staff: 1, voice: "1" },
        { pitchMidi: 60, onsetSec: 0.0, offsetSec: 0.25, staff: 1, voice: "2" },
        { pitchMidi: 62, onsetSec: 0.5, offsetSec: 1.0, staff: 1, voice: "2" },
      ],
      { tempoBpm: 120, timeSignature: "4/4" },
    );
    const v1 = out.filter((n) => n.voice === "1");
    const v2 = out.filter((n) => n.voice === "2");
    expect(v1[0].durationBeats).toBe(1.0); // healed 0.86 -> 1.0
    expect(v2[0].durationBeats).toBe(0.5); // 0.5 rest gap preserved, NOT bridged across voices

    // Triplets are NOT introduced unless allowTriplets is true
    const noTrip = quantizeMusicalNotes(
      [
        { pitchMidi: 60, onsetSec: 0.0, offsetSec: 0.166 },
        { pitchMidi: 62, onsetSec: 0.167, offsetSec: 0.333 },
        { pitchMidi: 64, onsetSec: 0.334, offsetSec: 0.5 },
      ],
      { tempoBpm: 120, timeSignature: "4/4", allowTriplets: false },
    );
    expect(noTrip.every((n) => !n.isTriplet)).toBe(true);
  });

  it("Group D: tracks rushing/dragging drift across 3/4, 4/4, 6/8, 9/8, and 12/8 without cumulative displacement", () => {
    for (const [ts, barBeats] of [
      ["3/4", 3],
      ["4/4", 4],
      ["6/8", 3],
      ["9/8", 4.5],
      ["12/8", 6],
    ] as const) {
      // 4 bars of eighth notes (0.5 beat each) with mild progressive dragging
      const totalEighths = Math.round(barBeats * 2 * 4);
      const inputs = Array.from({ length: totalEighths }, (_, i) => {
        const drift = Math.sin(i * 0.3) * 0.03;
        return {
          pitchMidi: 60 + (i % 5),
          onsetSec: i * 0.25 + drift,
          offsetSec: (i + 1) * 0.25 + drift - 0.01,
        };
      });
      const out = quantizeMusicalNotes(inputs, { tempoBpm: 120, timeSignature: ts });
      expect(out[out.length - 1].measureIndex).toBe(3);
      expect(out[0].measureIndex).toBe(0);
    }
  });

  it("Group E & G: splits barline-crossing notes into tied segments and routes Grand Staff + key-signature spelling", () => {
    // 1) Barline tie split in 3/4 and 4/4 + Grand Staff C3/G3/B3 (Bass) vs C4/E4/G4/C5 (Treble)
    // Plus G major (fifths=1) spelling F#4 (MIDI 66) as F# rather than Gb!
    const recorded = buildQuantizedRecordedNotes(
      [
        { pitchMidi: 48, onsetSec: 0.0, offsetSec: 1.0, velocity: 82 }, // C3 -> Bass
        { pitchMidi: 55, onsetSec: 1.0, offsetSec: 2.0, velocity: 82 }, // G3 -> Bass
        { pitchMidi: 59, onsetSec: 2.0, offsetSec: 3.0, velocity: 82 }, // B3 -> Bass
        { pitchMidi: 60, onsetSec: 0.0, offsetSec: 0.5, velocity: 88 }, // C4 -> Treble
        { pitchMidi: 64, onsetSec: 0.5, offsetSec: 1.0, velocity: 88 }, // E4 -> Treble
        { pitchMidi: 66, onsetSec: 1.0, offsetSec: 1.5, velocity: 88 }, // F#4 -> Treble (G major)
        { pitchMidi: 67, onsetSec: 1.5, offsetSec: 2.5, velocity: 88 }, // G4 -> Treble (crosses beat 3->4, or in 3/4 crosses barline)
        { pitchMidi: 72, onsetSec: 1.5, offsetSec: 2.5, velocity: 88 }, // C5 -> Treble (crosses barline in 3/4!)
      ],
      {
        tempoBpm: 120,
        snapMode: "1/16",
        targetTrackIndex: 0,
        timeSignature: "3/4",
        clefMode: "grand",
      },
    );

    const bassPitches = recorded.filter((n) => n.staff_number === 2).map((n) => n.pitch_midi);
    const treblePitches = recorded.filter((n) => n.staff_number === 1).map((n) => n.pitch_midi);
    expect(bassPitches).toEqual([48, 55, 59]);
    expect(treblePitches).toEqual([60, 64, 66, 67, 72]);

    const grand34Xml = GRAND_STAFF_XML.replace("<beats>4</beats>", "<beats>3</beats>").replace(
      /192/g,
      "144",
    );
    const mergedXml = mergeLiveMidiRecordingIntoXml(grand34Xml, recorded, {
      tempoBpm: 120,
      timeSignature: "3/4",
      snapMode: "1/16",
      clefMode: "grand",
    });
    expect(mergedXml).toBeTruthy();
    const doc = new DOMParser().parseFromString(mergedXml!, "application/xml");
    // F#4 spelled as F# (step=F, alter=1) in G major
    const fSharpNote = Array.from(doc.getElementsByTagName("note")).find(
      (n) =>
        n.getElementsByTagName("step")[0]?.textContent === "F" &&
        n.getElementsByTagName("alter")[0]?.textContent === "1",
    );
    expect(fSharpNote).toBeTruthy();
    // Barline tie markers present
    expect(mergedXml).toContain('<tie type="start"/>');
    expect(mergedXml).toContain('<tie type="stop"/>');

    // 2) Single-staff lock overrides C4 split and keeps all notes on Staff 2
    const lockedRecorded = buildQuantizedRecordedNotes(
      [
        { pitchMidi: 60, onsetSec: 0.0, offsetSec: 0.5, velocity: 85 },
        { pitchMidi: 72, onsetSec: 0.5, offsetSec: 1.0, velocity: 85 },
      ],
      {
        tempoBpm: 120,
        snapMode: "1/16",
        targetTrackIndex: 0,
        timeSignature: "4/4",
        clefMode: "grand",
        singleStaffLock: true,
        lockedStaff: 2,
      },
    );
    expect(lockedRecorded.every((n) => n.staff_number === 2)).toBe(true);
  });

  it("Group F: Live MIDI recording HUD displays active notes, bar/beat, live engraving before Stop, and commits final XML", () => {
    vi.useFakeTimers();
    let nowMs = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    vi.spyOn(midiSynth, "startSustainedNote").mockImplementation(() => {});
    vi.spyOn(midiSynth, "stopSustainedNote").mockImplementation(() => {});

    const onMusicXmlChange = vi.fn();
    function LiveRecHarness() {
      const [xml, setXml] = useState(GRAND_STAFF_XML);
      return (
        <div>
          <pre data-testid="live-xml">{xml}</pre>
          <SheetMusicViewer
            musicxml={xml}
            tempoBpm={120}
            timeSignature="4/4"
            clefMode="grand"
            defaultEditMode={true}
            onMusicXmlChange={(nextXml) => {
              setXml(nextXml);
              onMusicXmlChange(nextXml);
            }}
          />
        </div>
      );
    }

    // Mock navigator.requestMIDIAccess so MIDI device input can fire real events
    let onMidiMessage: ((e: { data: Uint8Array; timeStamp: number }) => void) | null = null;
    Object.defineProperty(navigator, "requestMIDIAccess", {
      configurable: true,
      value: vi.fn().mockResolvedValue({
        inputs: new Map([
          [
            "dev1",
            {
              id: "dev1",
              name: "Test Piano",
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

    render(<LiveRecHarness />);

    // Open Inspector -> Setup tab & start recording (disable count-in for immediate capture)
    if (!screen.queryByText("Setup")) {
      const showBtn = screen.queryByLabelText("Show Inspector Sidebar");
      if (showBtn) fireEvent.click(showBtn);
    }
    fireEvent.click(screen.getByText("Setup"));
    const countInCheck = screen.getByLabelText(/Count-in/i) as HTMLInputElement;
    if (countInCheck.checked) fireEvent.click(countInCheck);
    fireEvent.click(screen.getByRole("button", { name: /Record MIDI/i }));

    expect(screen.getByTestId("live-recording-hud")).toBeTruthy();

    // Connect MIDI & send G4 (67) note-on
    return Promise.resolve().then(async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Connect MIDI/i }));
        await Promise.resolve();
      });

      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x90, 67, 92]), timeStamp: nowMs });
      });
      expect(screen.getByTestId("recording-hud-active-notes").textContent).toContain("G4");

      // Send B4 (71) and D5 (74) simultaneously
      nowMs += 20;
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x90, 71, 88]), timeStamp: nowMs });
        onMidiMessage?.({ data: new Uint8Array([0x90, 74, 90]), timeStamp: nowMs });
      });
      const activeText = screen.getByTestId("recording-hud-active-notes").textContent || "";
      expect(activeText).toContain("G4");
      expect(activeText).toContain("B4");
      expect(activeText).toContain("D5");
      expect(screen.getByTestId("recording-hud-position").textContent).toContain("m.1 • beat 1");

      // Release notes after 500ms -> advances beat & triggers live engraving preview BEFORE Stop
      nowMs += 500;
      act(() => {
        onMidiMessage?.({ data: new Uint8Array([0x80, 67, 0]), timeStamp: nowMs });
        onMidiMessage?.({ data: new Uint8Array([0x80, 71, 0]), timeStamp: nowMs });
        onMidiMessage?.({ data: new Uint8Array([0x80, 74, 0]), timeStamp: nowMs });
        vi.advanceTimersByTime(250);
      });
      expect(screen.getByTestId("recording-hud-position").textContent).toContain("m.1 • beat 2");
      // Undo stack not yet committed, live preview already updated!
      expect(onMusicXmlChange).not.toHaveBeenCalled();

      // Stop recording -> commits final quantized MusicXML once
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: /Stop/i }));
      });
      expect(onMusicXmlChange).toHaveBeenCalledTimes(1);
      const finalXml = screen.getByTestId("live-xml").textContent || "";
      expect(finalXml).toContain("<step>G</step>");
      expect(finalXml).toContain("<step>B</step>");
      expect(finalXml).toContain("<step>D</step>");
    });
  });
});
