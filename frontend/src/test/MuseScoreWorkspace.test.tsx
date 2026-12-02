import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/features/auth/AuthContext";
import { DEFAULT_METRONOME_SETTINGS } from "@/features/editor/metronome";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ProjectStudioPage } from "@/features/projects/ProjectStudioPage";
import { api } from "@/services/api";

let mockMeasureList: unknown[][] = [];

vi.mock("opensheetmusicdisplay", () => ({
  OpenSheetMusicDisplay: function MockOSMD(container: HTMLElement) {
    return {
      load: async () => undefined,
      render: () => {
        container.innerHTML = "";
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");

        const stavenote1 = document.createElementNS("http://www.w3.org/2000/svg", "g");
        stavenote1.setAttribute("class", "vf-stavenote");
        const noteheadC4 = document.createElementNS("http://www.w3.org/2000/svg", "g");
        noteheadC4.setAttribute("class", "vf-notehead");
        noteheadC4.setAttribute("data-testid", "mock-notehead-c4");
        const pathC4 = document.createElementNS("http://www.w3.org/2000/svg", "path");
        pathC4.setAttribute("d", "M0 30 L10 30");
        noteheadC4.appendChild(pathC4);
        stavenote1.appendChild(noteheadC4);

        const noteheadE4 = document.createElementNS("http://www.w3.org/2000/svg", "g");
        noteheadE4.setAttribute("class", "vf-notehead");
        noteheadE4.setAttribute("data-testid", "mock-notehead-e4");
        const pathE4 = document.createElementNS("http://www.w3.org/2000/svg", "path");
        pathE4.setAttribute("d", "M0 18 L10 18");
        noteheadE4.appendChild(pathE4);
        stavenote1.appendChild(noteheadE4);

        Object.defineProperty(noteheadC4, "getBoundingClientRect", {
          value: () => ({ left: 10, right: 20, top: 30, bottom: 38, width: 10, height: 8 }),
        });
        Object.defineProperty(noteheadE4, "getBoundingClientRect", {
          value: () => ({ left: 10, right: 20, top: 14, bottom: 22, width: 10, height: 8 }),
        });

        svg.appendChild(stavenote1);
        container.appendChild(svg);

        mockMeasureList = [
          [
            {
              MeasureNumber: 1,
              staffEntries: [
                {
                  getAbsoluteTimestamp: () => ({ RealValue: 0 }),
                  graphicalVoiceEntries: [
                    {
                      notes: [
                        {
                          getSVGGElement: () => noteheadC4,
                          sourceNote: {
                            Pitch: { halfTone: 48 }, // C4 (60)
                            isRest: () => false,
                          },
                        },
                        {
                          getSVGGElement: () => noteheadE4,
                          sourceNote: {
                            Pitch: { halfTone: 52 }, // E4 (64)
                            isRest: () => false,
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        ];
      },
      Dispose: () => undefined,
      Zoom: 1,
      EngravingRules: { RenderChordSymbols: true },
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
      get GraphicSheet() {
        return { MeasureList: mockMeasureList };
      },
    };
  },
}));

const chordMeasureXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>4</divisions>
        <time><beats>4</beats><beat-type>4</beat-type></time>
      </attributes>
      <note>
        <pitch><step>C</step><octave>4</octave></pitch>
        <duration>4</duration>
        <type>quarter</type>
      </note>
      <note>
        <chord/>
        <pitch><step>E</step><octave>4</octave></pitch>
        <duration>4</duration>
        <type>quarter</type>
      </note>
    </measure>
  </part>
</score-partwise>`;

describe("MuseScore 4 Workspace Layout & Interactions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the six-menu top bar, opens/closes dropdowns, guards shortcuts, and triggers real actions", async () => {
    const onMusicXmlChange = vi.fn();
    const onNewPlayground = vi.fn();
    const onOpenExportCenter = vi.fn();
    const onQuickExport = vi.fn();

    render(
      <SheetMusicViewer
        musicxml={chordMeasureXml}
        isMidiPlayground
        defaultEditMode
        defaultEngine="osmd"
        onMusicXmlChange={onMusicXmlChange}
        workspaceConfig={{
          onNewPlayground,
          onOpenExportCenter,
          onQuickExport,
          onTimeSignatureChange: vi.fn(),
          onPickupChange: vi.fn(),
          onClefModeChange: vi.fn(),
          onToggleReferenceSheet: vi.fn(),
          showReferenceSheet: false,
        }}
      />,
    );

    const menuBar = screen.getByTestId("notation-menu-bar");
    expect(within(menuBar).getByTestId("notation-menu-file")).toHaveTextContent("File");
    expect(within(menuBar).getByTestId("notation-menu-edit")).toHaveTextContent("Edit");
    expect(within(menuBar).getByTestId("notation-menu-view")).toHaveTextContent("View");
    expect(within(menuBar).getByTestId("notation-menu-add")).toHaveTextContent("Add");
    expect(within(menuBar).getByTestId("notation-menu-format")).toHaveTextContent("Format");
    expect(within(menuBar).getByTestId("notation-menu-tools")).toHaveTextContent("Tools");

    // Open File menu and verify real actions
    const fileTrigger = screen.getByTestId("notation-menu-file");
    fireEvent.click(fileTrigger);
    expect(screen.getByRole("menuitem", { name: /New Playground/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /Export MusicXML/i }));
    expect(onQuickExport).toHaveBeenCalledWith("musicxml");

    // Re-open Add menu -> Escape closes and restores focus to trigger; shortcuts inside menu are ignored
    const addTrigger = screen.getByTestId("notation-menu-add");
    fireEvent.click(addTrigger);
    const addMeasureItem = screen.getByRole("menuitem", { name: /Measure \(\+ Bar\)/i });
    addMeasureItem.focus();
    fireEvent.keyDown(addMeasureItem, { key: "n", bubbles: true });
    expect(screen.getByTestId("palette-note-input-btn").getAttribute("aria-pressed")).toBe("false");

    fireEvent.keyDown(addMeasureItem, { key: "Escape", bubbles: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(addTrigger);

    // Trigger Add -> Measure (+ Bar)
    fireEvent.click(addTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: /Measure \(\+ Bar\)/i }));
    await waitFor(() => {
      expect(onMusicXmlChange).toHaveBeenCalledTimes(1);
      expect(onMusicXmlChange.mock.calls[0][0]).toContain('<measure number="2">');
    });

    // Copy Measure 1 -> select Measure 2 -> Paste Measure into Measure 2
    const c4Head = await screen.findByTestId("mock-notehead-c4");
    fireEvent.click(c4Head, { clientX: 15, clientY: 34 });
    fireEvent.click(screen.getByTestId("notation-menu-edit"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy Measure/i }));
    expect(screen.getByTestId("palette-status-message").textContent).toContain("Copied measure 1");

    // Trigger View -> Zoom In
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    fireEvent.click(screen.getByRole("menuitem", { name: /Zoom In/i }));
    expect(screen.getByRole("button", { name: "Reset zoom" })).toHaveTextContent("100%");
  });

  it("keeps single-row toolbar & transport above split workspace and preserves state when toggling/resizing sidebar", async () => {
    const onMusicXmlChange = vi.fn();
    const onTogglePlay = vi.fn();
    const onStopPlay = vi.fn();
    const onTempoChange = vi.fn();
    const onMetronomeSettingsChange = vi.fn();

    render(
      <SheetMusicViewer
        musicxml={chordMeasureXml}
        isMidiPlayground
        defaultEditMode
        defaultEngine="osmd"
        tempoBpm={120}
        onTempoChange={onTempoChange}
        onApplyKeySignature={vi.fn()}
        onTogglePlay={onTogglePlay}
        onStopPlay={onStopPlay}
        metronomeSettings={DEFAULT_METRONOME_SETTINGS}
        onMetronomeSettingsChange={onMetronomeSettingsChange}
        onMusicXmlChange={onMusicXmlChange}
        workspaceConfig={{
          onTimeSignatureChange: vi.fn(),
          onPickupChange: vi.fn(),
          onClefModeChange: vi.fn(),
          showReferenceSheet: true,
          onToggleReferenceSheet: vi.fn(),
        }}
        referenceSheetSplit={{
          enabled: true,
          collapsed: false,
          splitPct: 50,
          onClose: vi.fn(),
          onToggleCollapse: vi.fn(),
          onSplitPctChange: vi.fn(),
        }}
      />,
    );

    const toolbar = screen.getByTestId("notation-edit-toolbar");
    const transportBar = screen.getByTestId("notation-midi-bar");
    const splitWorkspace = screen.getByTestId("playground-split-workspace");

    expect(toolbar.contains(transportBar)).toBe(true);
    expect(splitWorkspace.contains(toolbar)).toBe(false);
    expect(Boolean(toolbar.compareDocumentPosition(splitWorkspace) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    // Transport buttons & BPM sync work in single-row toolbar
    fireEvent.click(screen.getByTestId("toolbar-play-btn"));
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("toolbar-stop-btn"));
    expect(onStopPlay).toHaveBeenCalledTimes(1);

    const bpmInput = screen.getByTestId("notation-bpm-input") as HTMLInputElement;
    fireEvent.change(bpmInput, { target: { value: "132" } });
    fireEvent.keyDown(bpmInput, { key: "Enter" });
    expect(onTempoChange).toHaveBeenCalledWith(132);

    // Select a chord notehead (E4 upper tone) and verify Properties shows chord siblings
    const e4Head = await screen.findByTestId("mock-notehead-e4");
    fireEvent.click(e4Head, { clientX: 15, clientY: 16 });

    fireEvent.click(screen.getByTestId("inspector-tab-properties"));
    const propsPanel = screen.getByTestId("inspector-panel-properties");
    expect(within(propsPanel).getAllByText("E4").length).toBeGreaterThanOrEqual(1);
    expect(within(propsPanel).getByText(/Stacked Chord Tones \(2\)/i)).toBeInTheDocument();

    // Drag-resize sidebar width between 180px and 360px
    const sidebar = screen.getByTestId("notation-inspector-sidebar");
    Object.defineProperty(sidebar, "getBoundingClientRect", {
      value: () => ({ left: 0, top: 0, right: 248, bottom: 500, width: 248, height: 500 }),
    });
    const resizer = screen.getByRole("separator", { name: "Resize inspector sidebar" });
    fireEvent.mouseDown(resizer, { clientX: 248 });
    fireEvent.mouseMove(window, { clientX: 310 });
    fireEvent.mouseUp(window);
    expect(sidebar.style.width).toBe("310px");

    // Toggle sidebar closed & reopened without losing selected note E4 or tabs
    fireEvent.click(screen.getByTestId("toggle-left-sidebar-btn"));
    expect(screen.queryByTestId("notation-inspector-sidebar")).toBeNull();
    expect(screen.getByTestId("notation-edit-readout").textContent).toContain("Selected: E4");

    fireEvent.click(screen.getByTestId("toggle-left-sidebar-btn"));
    expect(screen.getByTestId("notation-inspector-sidebar")).toBeInTheDocument();
    expect(within(screen.getByTestId("inspector-panel-properties")).getAllByText("E4").length).toBeGreaterThanOrEqual(1);

    // Palettes tab accordions & Setup tab controls exist cleanly
    fireEvent.click(screen.getByTestId("inspector-tab-palettes"));
    expect(screen.getByTestId("inspector-panel-palettes")).toBeInTheDocument();
    expect(screen.getByTestId("palette-measure-meter-btn")).toBeInTheDocument();
    expect(screen.getByTestId("palette-repeats-btn")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("inspector-tab-setup"));
    expect(screen.getByTestId("playground-key-signature-control")).toBeInTheDocument();
    expect(screen.getByTestId("notation-auto-duration-btn")).toBeInTheDocument();
  });

  it("hides stacked Playground setup bar and WaveformPlayer in Studio Sheet Music view while exposing MuseScore workspace controls", async () => {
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
    vi.spyOn(api, "getProject").mockResolvedValue({
      id: "pg-workspace",
      user_id: "u1",
      title: "MuseScore Playground",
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
      project_id: "pg-workspace",
      version: 1,
      score_json: {
        title: "MuseScore Playground",
        tempo_bpm: 120,
        tempo_estimated: false,
        time_signature: "4/4",
        time_signature_estimated: false,
        key_signature: "C Major",
        key_signature_estimated: false,
        duration_seconds: 8,
        tracks: [{ index: 0, name: "Piano", instrument: "piano", clef: "treble", program: 0, muted: false }],
        notes: [{ id: "n1", pitch_midi: 60, onset_sec: 0, offset_sec: 0.5, velocity: 85, track_index: 0 }],
        chords: [],
        analysis: { source_type: "midi_playground" },
      },
      musicxml: chordMeasureXml,
      updated_at: new Date().toISOString(),
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/projects/pg-workspace"]}>
          <AuthProvider>
            <Routes>
              <Route path="/projects/:projectId" element={<ProjectStudioPage />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // MuseScore workspace areas are present
    expect(await screen.findByTestId("notation-menu-bar")).toBeInTheDocument();
    expect(screen.getByTestId("notation-edit-toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("notation-inspector-sidebar")).toBeInTheDocument();

    // Stacked Playground Setup bar is eliminated on Sheet Music tab, and WaveformPlayer wrapper is hidden
    expect(screen.queryByTestId("playground-config-bar")).toBeNull();
    const waveformWrap = screen.getByTestId("studio-waveform-container");
    expect(waveformWrap.className).toContain("hidden");

    // Switching to Piano Roll restores playground-config-bar and unhides WaveformPlayer
    fireEvent.click(screen.getByRole("tab", { name: /Piano Roll Editor/i }));
    expect(await screen.findByTestId("playground-config-bar")).toBeInTheDocument();
    expect(screen.getByTestId("studio-waveform-container").className).not.toContain("hidden");
  });
});
