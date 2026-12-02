import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { midiSynth } from "@/features/editor/midiSynth";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";

/**
 * Realistic OSMD / VexFlow SVG mock matching real OSMD's `VexFlowGraphicalNote.getNoteheadSVGs()`:
 * every GraphicalNote in a stacked chord returns ALL `<g class="vf-notehead">` elements in
 * `vfnoteIndex` order (0 = lowest pitch ... N-1 = highest pitch), plus accidental, ledger line,
 * and stem elements inside one shared `<g class="vf-stavenote">`.
 */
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
          const measureStartWhole = runningWhole;
          let measureCursorWhole = 0;
          let lastNonChordWhole = measureStartWhole;
          let maxEndWhole = measureStartWhole;

          const rawNotes = Array.from(mEl.children).filter((c) => c.tagName === "note");
          type ParsedNote = {
            isRest: boolean;
            midi: number | undefined;
            label: string;
            staff: number;
            absWhole: number;
            hasAccidental: boolean;
          };
          const voiceBuckets: ParsedNote[][] = [];

          rawNotes.forEach((nEl) => {
            const isChord = Boolean(nEl.querySelector(":scope > chord"));
            const isRest = Boolean(nEl.querySelector(":scope > rest"));
            const step = nEl.querySelector("pitch > step")?.textContent?.trim() || "C";
            const octave = Number(nEl.querySelector("pitch > octave")?.textContent || "4");
            const alter = Number(nEl.querySelector("pitch > alter")?.textContent || "0");
            const staff = Number(nEl.querySelector("staff")?.textContent || "1");
            const durDivs = Number(nEl.querySelector("duration")?.textContent || String(divisions));
            const durWhole = durDivs / (4 * divisions);
            const midi = isRest ? undefined : (octave + 1) * 12 + (STEP_TO_SEMI[step] ?? 0) + alter;
            const label = isRest
              ? "rest"
              : `${step}${alter === 1 ? "#" : alter === -1 ? "b" : ""}${octave}`;

            const absWhole = isChord ? lastNonChordWhole : measureStartWhole + measureCursorWhole;
            if (!isChord) {
              lastNonChordWhole = absWhole;
              measureCursorWhole += durWhole;
              if (absWhole + durWhole > maxEndWhole) maxEndWhole = absWhole + durWhole;
              voiceBuckets.push([]);
            }
            voiceBuckets[voiceBuckets.length - 1].push({
              isRest,
              midi,
              label,
              staff,
              absWhole,
              hasAccidental: alter !== 0 || Boolean(nEl.querySelector(":scope > accidental")),
            });
          });

          const staffEntries: unknown[] = [];

          voiceBuckets.forEach((bucket, bucketIdx) => {
            // Sort lowest to highest pitch, matching VexFlow/OSMD chord head order (vfnoteIndex 0 = lowest)
            const sorted = [...bucket].sort((a, b) => (a.midi ?? 0) - (b.midi ?? 0));
            const baseX = 120 + mIdx * 240 + bucketIdx * 90;

            const staveNoteG = document.createElementNS("http://www.w3.org/2000/svg", "g");
            staveNoteG.setAttribute("class", "vf-stavenote");
            staveNoteG.setAttribute("data-testid", `stavenote-m${mNum}-b${bucketIdx}`);

            const noteG = document.createElementNS("http://www.w3.org/2000/svg", "g");
            noteG.setAttribute("class", "vf-note");

            const stemG = document.createElementNS("http://www.w3.org/2000/svg", "g");
            stemG.setAttribute("class", "vf-stem");
            stemG.setAttribute("data-testid", `stem-m${mNum}-b${bucketIdx}`);
            const stemPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
            stemPath.setAttribute("d", `M${baseX + 7} 40 L${baseX + 7} 160`);
            Object.defineProperty(stemG, "getBoundingClientRect", {
              value: () => ({
                left: baseX + 5,
                top: 35,
                right: baseX + 9,
                bottom: 80,
                width: 4,
                height: 45,
                x: baseX + 5,
                y: 35,
                toJSON: () => ({}),
              }),
            });
            stemG.appendChild(stemPath);
            noteG.appendChild(stemG);

            const allHeadEls: SVGGElement[] = [];
            sorted.forEach((nInfo, headIdx) => {
              // Give F#4 (center ~108) and G4 (center ~100) vertically overlapping bounding boxes!
              // And give D#3 (bottom ledger note) center ~156.
              const centerY =
                nInfo.midi !== undefined
                  ? nInfo.midi <= 54
                    ? 156
                    : nInfo.midi <= 66
                      ? 108
                      : 100
                  : 120;
              // Displace minor-2nd upper note slightly right as VexFlow does, while keeping y overlap
              const centerX = sorted.length > 1 && headIdx === 2 ? baseX + 12 : baseX;

              const headG = document.createElementNS("http://www.w3.org/2000/svg", "g");
              headG.setAttribute("class", "vf-notehead");
              headG.setAttribute(
                "data-testid",
                `notehead-m${mNum}-b${bucketIdx}-${nInfo.midi ?? "rest"}`,
              );
              const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
              path.setAttribute("d", "M0 0 L12 0");
              path.setAttribute("fill", "#000000");
              headG.appendChild(path);

              Object.defineProperty(headG, "getBoundingClientRect", {
                value: () => ({
                  left: centerX - 8,
                  top: centerY - 7,
                  right: centerX + 8,
                  bottom: centerY + 7,
                  width: 16,
                  height: 14,
                  x: centerX - 8,
                  y: centerY - 7,
                  toJSON: () => ({}),
                }),
              });

              noteG.appendChild(headG);
              allHeadEls.push(headG);

              if (nInfo.hasAccidental) {
                const modG = document.createElementNS("http://www.w3.org/2000/svg", "g");
                modG.setAttribute("class", "vf-modifiers vf-accidental");
                modG.setAttribute(
                  "data-testid",
                  `accidental-m${mNum}-b${bucketIdx}-${nInfo.midi ?? "rest"}`,
                );
                const accPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
                accPath.setAttribute("d", "M0 0 L6 0");
                modG.appendChild(accPath);
                staveNoteG.appendChild(modG);
              }
            });

            staveNoteG.appendChild(noteG);
            svg.appendChild(staveNoteG);

            // Real OSMD behavior: EVERY GraphicalNote in the chord returns ALL notehead SVGs
            // from getNoteheadSVGs() and differentiates itself via `vfnoteIndex`!
            const gNotes = sorted.map((nInfo, vfIdx) => ({
              vfnoteIndex: vfIdx,
              getSVGGElement: () => staveNoteG,
              getNoteheadSVGs: () => allHeadEls,
              sourceNote: {
                isRest: () => nInfo.isRest,
                Pitch: nInfo.isRest ? undefined : { halfTone: (nInfo.midi ?? 60) - 12 },
                ParentStaffEntry: { ParentStaff: { idInMusicSheet: nInfo.staff - 1 } },
              },
            }));

            staffEntries.push({
              getAbsoluteTimestamp: () => ({ RealValue: sorted[0].absWhole }),
              graphicalVoiceEntries: [{ notes: gNotes }],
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
                AbsolutePosition: { x: 2 + mIdx * 24, y: 2 },
                Size: { width: 22, height: 18 },
              },
              staffEntries,
            },
          ]);
        });

        instance.GraphicSheet = {
          MeasureList: measureList,
          MusicPages: [],
        };
        container.appendChild(svg);
      },
      Dispose: () => undefined,
    };
    return instance;
  },
}));

// Eighth-note stacked chord: D#3 (51) + F#4 (66) + G4 (67) followed by A4 (69) and an eighth rest
const STACKED_CHORD_XML = `<?xml version="1.0" encoding="UTF-8"?>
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
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note>
        <pitch><step>D</step><alter>1</alter><octave>3</octave></pitch>
        <duration>24</duration>
        <voice>1</voice>
        <type>eighth</type>
        <accidental>sharp</accidental>
        <staff>1</staff>
      </note>
      <note>
        <chord/>
        <pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>
        <duration>24</duration>
        <voice>1</voice>
        <type>eighth</type>
        <accidental>sharp</accidental>
        <staff>1</staff>
      </note>
      <note>
        <chord/>
        <pitch><step>G</step><octave>4</octave></pitch>
        <duration>24</duration>
        <voice>1</voice>
        <type>eighth</type>
        <staff>1</staff>
      </note>
      <note>
        <pitch><step>A</step><octave>4</octave></pitch>
        <duration>24</duration>
        <voice>1</voice>
        <type>eighth</type>
        <staff>1</staff>
      </note>
      <note>
        <rest/>
        <duration>144</duration>
        <voice>1</voice>
        <type>half</type>
        <dot/>
        <staff>1</staff>
      </note>
    </measure>
  </part>
</score-partwise>`;

function ControlledChordViewer({ initialXml = STACKED_CHORD_XML }: { initialXml?: string }) {
  const [xml, setXml] = React.useState(initialXml);
  const [history, setHistory] = React.useState<string[]>([initialXml]);
  const [histIdx, setHistIdx] = React.useState(0);
  const [historyTick, setHistoryTick] = React.useState(0);

  const handleXmlChange = (nextXml: string) => {
    setXml(nextXml);
    const sliced = history.slice(0, histIdx + 1);
    setHistory([...sliced, nextXml]);
    setHistIdx(sliced.length);
  };

  const handleUndo = React.useCallback(() => {
    setHistIdx((idx) => {
      if (idx > 0) {
        setXml(history[idx - 1]);
        setHistoryTick((n) => n + 1);
        return idx - 1;
      }
      return idx;
    });
  }, [history]);

  const handleRedo = React.useCallback(() => {
    setHistIdx((idx) => {
      if (idx < history.length - 1) {
        setXml(history[idx + 1]);
        setHistoryTick((n) => n + 1);
        return idx + 1;
      }
      return idx;
    });
  }, [history]);

  return (
    <div>
      <div data-testid="chord-xml-snapshot">{xml}</div>
      <SheetMusicViewer
        musicxml={xml}
        defaultEngine="osmd"
        defaultEditMode={true}
        onMusicXmlChange={handleXmlChange}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={histIdx > 0}
        canRedo={histIdx < history.length - 1}
        historyActionTick={historyTick}
      />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Stacked Chord Individual Notehead Selection, Auditioning, and Chord Cycling", () => {
  it("1-4: clicking bottom (D#3), middle (F#4), or top (G4) notehead selects, highlights ONLY that notehead, and auditions ONLY its exact pitch", async () => {
    const auditionSpy = vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => {});
    render(<ControlledChordViewer />);

    const headDSharp3 = await screen.findByTestId("notehead-m1-b0-51");
    const headFSharp4 = screen.getByTestId("notehead-m1-b0-66");
    const headG4 = screen.getByTestId("notehead-m1-b0-67");

    // Verify stable metadata attributes on each rendered chord notehead
    expect(headDSharp3.getAttribute("data-mxml-pitch")).toBe("51");
    expect(headFSharp4.getAttribute("data-mxml-pitch")).toBe("66");
    expect(headG4.getAttribute("data-mxml-pitch")).toBe("67");
    expect(headFSharp4.getAttribute("data-mxml-voice-entry")).toBe(
      headDSharp3.getAttribute("data-mxml-voice-entry"),
    );

    // 1. Click bottom notehead D#3 (MIDI 51, formatted in C major readout as Eb3)
    fireEvent.click(headDSharp3, { clientX: 120, clientY: 156 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Eb3 (Eighth)");
    expect(auditionSpy).toHaveBeenLastCalledWith([51]);
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBe("true");
    expect(headFSharp4.getAttribute("data-selected-notehead")).toBeNull();
    expect(headG4.getAttribute("data-selected-notehead")).toBeNull();

    // 2. Click middle notehead F#4 (66) — inside overlapping bbox region (y=106 is inside both G4[93..107] & F#4[101..115], closer to F#4 center y=108!)
    fireEvent.click(headFSharp4, { clientX: 120, clientY: 106 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F#4");
    expect(auditionSpy).toHaveBeenLastCalledWith([66]);
    expect(headFSharp4.getAttribute("data-selected-notehead")).toBe("true");
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBeNull();
    expect(headG4.getAttribute("data-selected-notehead")).toBeNull();

    // 3. Click top notehead G4 (67)
    fireEvent.click(headG4, { clientX: 132, clientY: 98 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: G4");
    expect(auditionSpy).toHaveBeenLastCalledWith([67]);
    expect(headG4.getAttribute("data-selected-notehead")).toBe("true");
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBeNull();
    expect(headFSharp4.getAttribute("data-selected-notehead")).toBeNull();

    // 4a. Clicking sharp accidental aligned with F#4 selects F#4 (66), not D#3
    const accFSharp4 = screen.getByTestId("accidental-m1-b0-66");
    fireEvent.click(accFSharp4, { clientX: 105, clientY: 108 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F#4");
    expect(auditionSpy).toHaveBeenLastCalledWith([66]);

    // 4b. Shift+Click auditions the full chord cleanly without breaking normal single-head selection
    fireEvent.click(headFSharp4, { clientX: 120, clientY: 108, shiftKey: true });
    expect(auditionSpy).toHaveBeenLastCalledWith([51, 66, 67]);
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBe("true");
    expect(headFSharp4.getAttribute("data-selected-notehead")).toBe("true");
    expect(headG4.getAttribute("data-selected-notehead")).toBe("true");

    // Clicking single notehead A4 (69) and Rest skips rest auditioning and selects A4
    const headA4 = screen.getByTestId("notehead-m1-b1-69");
    fireEvent.click(headA4, { clientX: 210, clientY: 100 });
    expect(auditionSpy).toHaveBeenLastCalledWith([69]);
    const callsBeforeRest = auditionSpy.mock.calls.length;
    fireEvent.click(screen.getByTestId("notehead-m1-b2-rest"), { clientX: 300, clientY: 120 });
    expect(auditionSpy).toHaveBeenCalledTimes(callsBeforeRest);
  });

  it("5: Alt+ArrowUp / Alt+ArrowDown cycles strictly within the stacked chord and auditions each pitch, without jumping beats", async () => {
    const auditionSpy = vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => {});
    render(<ControlledChordViewer />);

    const headDSharp3 = await screen.findByTestId("notehead-m1-b0-51");
    const headFSharp4 = screen.getByTestId("notehead-m1-b0-66");
    const headG4 = screen.getByTestId("notehead-m1-b0-67");

    // Start at bottom D#3 (51)
    fireEvent.click(headDSharp3, { clientX: 120, clientY: 156 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Eb3 (Eighth)");

    // Alt+Up -> F#4 (66)
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true, cancelable: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F#4");
    expect(auditionSpy).toHaveBeenLastCalledWith([66]);
    expect(headFSharp4.getAttribute("data-selected-notehead")).toBe("true");
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBeNull();

    // Alt+Up -> G4 (67)
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true, cancelable: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: G4");
    expect(auditionSpy).toHaveBeenLastCalledWith([67]);
    expect(headG4.getAttribute("data-selected-notehead")).toBe("true");

    // Alt+Up wraps inside chord -> D#3 (51) — never jumps to beat 2 (A4)
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true, cancelable: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: Eb3 (Eighth)");
    expect(auditionSpy).toHaveBeenLastCalledWith([51]);
    expect(headDSharp3.getAttribute("data-selected-notehead")).toBe("true");

    // Alt+Down wraps downward -> G4 (67)
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true, cancelable: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: G4");
    expect(auditionSpy).toHaveBeenLastCalledWith([67]);

    // Cycling on a standalone single note (A4) does not move to another beat/measure
    const headA4 = screen.getByTestId("notehead-m1-b1-69");
    fireEvent.click(headA4, { clientX: 210, clientY: 100 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: A4");
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true, cancelable: true });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: A4");
  });

  it("6-8: Delete, accidental toggle, and Up/Down edit ONLY the selected chord note while preserving siblings and reconciling Undo/Redo", async () => {
    vi.spyOn(midiSynth, "auditionNotes").mockImplementation(() => {});
    render(<ControlledChordViewer />);

    const headFSharp4 = await screen.findByTestId("notehead-m1-b0-66");
    fireEvent.click(headFSharp4, { clientX: 120, clientY: 108 });
    expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F#4");

    // 1. Change ONLY middle note F#4 -> F4 via Accidental Natural
    fireEvent.click(screen.getByRole("button", { name: "Set accidental natural" }));
    await waitFor(() => {
      expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F4");
      expect(screen.getByTestId("notehead-m1-b0-65").getAttribute("data-selected-notehead")).toBe("true");
    });
    // Verify sibling D#3 (51) and G4 (67) untouched
    expect(screen.getByTestId("notehead-m1-b0-51")).toBeInTheDocument();
    expect(screen.getByTestId("notehead-m1-b0-67")).toBeInTheDocument();

    // 2. Press ArrowUp (without Alt) -> transposes ONLY selected note F4 -> F#4
    fireEvent.keyDown(window, { key: "ArrowUp", cancelable: true });
    await waitFor(() => {
      expect(screen.getByTestId("notation-edit-readout")).toHaveTextContent("Selected: F#4");
      expect(screen.getByTestId("notehead-m1-b0-66").getAttribute("data-selected-notehead")).toBe("true");
    });

    // 3. Delete removes ONLY selected middle note F#4 (66), preserving D#3 (51) and G4 (67)
    fireEvent.keyDown(window, { key: "Delete", cancelable: true });
    await waitFor(() => {
      const doc = new DOMParser().parseFromString(
        screen.getByTestId("chord-xml-snapshot").textContent || "",
        "application/xml",
      );
      const steps = Array.from(doc.querySelectorAll("measure > note > pitch > step")).map(
        (el) => el.textContent,
      );
      expect(steps).toEqual(["D", "G", "A"]);
    });

    // 4. Undo restores the 3-note chord cleanly and keeps selection valid & highlighted
    fireEvent.click(screen.getByRole("button", { name: "Undo notation edit" }));
    await waitFor(() => {
      expect(screen.getByTestId("notehead-m1-b0-51")).toBeInTheDocument();
      expect(screen.getByTestId("notehead-m1-b0-66")).toBeInTheDocument();
      expect(screen.getByTestId("notehead-m1-b0-67")).toBeInTheDocument();
      expect(screen.getByTestId("notehead-m1-b0-51").getAttribute("data-selected-notehead")).toBe(
        "true",
      );
    });
  });

  it("9: midiSynth.auditionNotes stops prior audition voices on rapid consecutive note clicks", () => {
    const oscStops: Array<ReturnType<typeof vi.fn>> = [];
    const fakeGain = () => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    });
    const fakeCtx = {
      state: "running",
      currentTime: 0,
      sampleRate: 44100,
      destination: {},
      createGain: vi.fn(fakeGain),
      createDynamicsCompressor: vi.fn(() => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn(),
      })),
      createConvolver: vi.fn(() => ({ buffer: null, connect: vi.fn() })),
      createBuffer: vi.fn(() => ({ getChannelData: () => new Float32Array(128) })),
      createBufferSource: vi.fn(() => ({ buffer: null, connect: vi.fn(), start: vi.fn() })),
      createBiquadFilter: vi.fn(() => ({
        type: "lowpass",
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      })),
      createOscillator: vi.fn(() => {
        const stopFn = vi.fn();
        oscStops.push(stopFn);
        return {
          type: "triangle",
          frequency: { setValueAtTime: vi.fn() },
          connect: vi.fn(),
          start: vi.fn(),
          stop: stopFn,
          onended: null,
        };
      }),
    };

    (window as unknown as { AudioContext?: unknown }).AudioContext = function MockAudioCtx() {
      return fakeCtx;
    };
    const synthInternal = midiSynth as unknown as { ctx: unknown; dryGain: unknown };
    synthInternal.ctx = null;
    synthInternal.dryGain = null;

    midiSynth.auditionNotes([51]); // First note spawns 3 harmonic oscs (scheduled stop once)
    expect(oscStops).toHaveLength(3);
    expect(oscStops[0]).toHaveBeenCalledTimes(1);

    midiSynth.auditionNotes([66]); // Rapid second click stops previous 3 oscs immediately before triggering next 3
    expect(oscStops[0]).toHaveBeenCalledTimes(2);
    expect(oscStops[1]).toHaveBeenCalledTimes(2);
    expect(oscStops[2]).toHaveBeenCalledTimes(2);
    expect(oscStops).toHaveLength(6);

    midiSynth.stop();
  });
});
