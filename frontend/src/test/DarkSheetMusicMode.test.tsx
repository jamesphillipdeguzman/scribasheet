import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";
import { ThemeProvider, useTheme } from "@/features/theme/ThemeContext";

const renderCounts = { osmd: 0, alphaTabLoad: 0, alphaTabRender: 0 };

vi.mock("opensheetmusicdisplay", () => {
  class MockOSMD {
    container: HTMLElement;
    Zoom = 1;
    GraphicSheet = { MeasureList: [] };
    cursor = {
      hidden: true,
      show: vi.fn(),
      hide: vi.fn(),
      reset: vi.fn(),
      next: vi.fn(),
      update: vi.fn(),
      GNotesUnderCursor: () => [],
      cursorElement: null,
      iterator: { EndReached: false, currentTimeStamp: { RealValue: 0 }, CurrentMeasureIndex: 0 },
    };
    constructor(container: HTMLElement) {
      this.container = container;
    }
    async load() {
      // no-op
    }
    render() {
      renderCounts.osmd += 1;
      this.container.innerHTML = '<svg width="400" height="200"><g class="vf-notehead"></g></svg>';
    }
  }
  return { OpenSheetMusicDisplay: MockOSMD };
});

vi.mock("@coderline/alphatab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@coderline/alphatab")>();
  function makeEvent<T>() {
    const cbs = new Set<(v: T) => void>();
    return {
      on: (cb: (v: T) => void) => {
        cbs.add(cb);
        return () => cbs.delete(cb);
      },
      emit: (v: T) => {
        for (const cb of cbs) cb(v);
      },
    };
  }
  class MockAlphaTabApi {
    container: HTMLElement;
    settings: Record<string, any>;
    boundsLookup = {
      staffSystems: [
        {
          visualBounds: { x: 10, y: 20, w: 300, h: 120 },
          bars: [
            {
              index: 0,
              visualBounds: { x: 20, y: 20, w: 260, h: 120 },
              bars: [
                {
                  beats: [
                    {
                      beat: { absolutePlaybackStart: 0, isRest: false, voice: { index: 0 } },
                      onNotesX: 60,
                      visualBounds: { x: 50, y: 30, w: 20, h: 40 },
                      notes: [{ note: { realValue: 60 }, noteHeadBounds: { x: 55, y: 35, w: 10, h: 8 } }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    score = { tracks: [{ index: 0, name: "Piano" }] };
    player = { output: { handler: null, updatePosition: vi.fn() } };
    playerReady = makeEvent<void>();
    scoreLoaded = makeEvent<{ tracks: Array<{ index: number; name: string }> }>();
    renderFinished = makeEvent<void>();
    activeBeatsChanged = makeEvent<{ activeBeats: Array<Record<string, unknown>> }>();
    beatMouseDown = makeEvent<unknown>();
    error = makeEvent<unknown>();
    constructor(container: HTMLElement, settings: Record<string, any>) {
      this.container = container;
      this.settings = settings;
    }
    updateSettings() {}
    load() {
      renderCounts.alphaTabLoad += 1;
      this.scoreLoaded.emit({ tracks: [{ index: 0, name: "Piano" }] });
      return true;
    }
    renderTracks() {
      this.render();
    }
    render() {
      renderCounts.alphaTabRender += 1;
      this.container.innerHTML = '<svg width="400" height="200"><path fill="rgba(0,0,0,0.392)" /></svg>';
      this.renderFinished.emit();
    }
    destroy() {
      this.container.innerHTML = "";
    }
  }
  return { ...actual, AlphaTabApi: MockAlphaTabApi };
});

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>16</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;

function AppThemeHarness({
  onPrintPdf,
}: {
  onPrintPdf?: () => Promise<void> | void;
}) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div>
      <button type="button" data-testid="app-theme-toggle" onClick={toggleTheme}>
        App: {theme}
      </button>
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        tempoBpm={120}
        defaultEditMode={true}
        onMusicXmlChange={vi.fn()}
        onPrintPdf={onPrintPdf}
        canPrintPdf={Boolean(onPrintPdf)}
      />
    </div>
  );
}

describe("Dark Sheet Music Mode (OSMD & AlphaTab)", () => {
  const store = new Map<string, string>();
  const origLocalStorage = window.localStorage;

  beforeEach(() => {
    renderCounts.osmd = 0;
    renderCounts.alphaTabLoad = 0;
    renderCounts.alphaTabRender = 0;
    store.clear();
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: origLocalStorage,
    });
    vi.restoreAllMocks();
  });

  it("applies dark paper and SVG inversion to OSMD and AlphaTab without re-rendering, keeping overlays outside the filtered layer", async () => {
    render(
      <ThemeProvider>
        <AppThemeHarness />
      </ThemeProvider>,
    );

    await waitFor(() => expect(renderCounts.osmd).toBe(1));
    const osmdScroll = screen.getByTestId("sheet-music-scroll-container");
    const osmdSvgLayer = screen.getByTestId("osmd-svg-layer");

    // Default ThemeProvider is "dark" -> scoreDarkMode follows automatically
    expect(osmdScroll.getAttribute("data-score-dark")).toBe("true");
    expect(osmdScroll.className).toContain("bg-[#131620]");
    expect(osmdSvgLayer.className).toContain("scriba-dark-notation-svg");

    // Toggle off via toolbar -> zero OSMD re-renders
    const toolbarToggle = screen.getByTestId("score-dark-mode-toggle");
    expect(toolbarToggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toolbarToggle);
    expect(toolbarToggle).toHaveAttribute("aria-pressed", "false");
    expect(osmdScroll.getAttribute("data-score-dark")).toBe("false");
    expect(osmdScroll.className).toContain("bg-[#F8FAFC]");
    expect(osmdSvgLayer.className).not.toContain("scriba-dark-notation-svg");
    expect(renderCounts.osmd).toBe(1);

    // Toggle back on, switch to AlphaTab -> AlphaTab receives the same scoreDarkMode
    fireEvent.click(toolbarToggle);
    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );

    const atSurface = await screen.findByTestId("alphatab-surface");
    const atScroll = atSurface.parentElement!.parentElement!;
    expect(atScroll.getAttribute("data-score-dark")).toBe("true");
    expect(atScroll.className).toContain("bg-[#131620]");
    expect(atSurface.className).toContain("scriba-dark-notation-svg");

    // Playhead overlay is a sibling OUTSIDE alphatab-surface so it is never inverted
    const playhead = await screen.findByTestId("sheet-music-playhead");
    expect(playhead.closest(".scriba-dark-notation-svg")).toBeNull();

    // Toggling dark mode in AlphaTab does NOT trigger AlphaTab load() or render()
    const rendersBefore = renderCounts.alphaTabRender;
    const loadsBefore = renderCounts.alphaTabLoad;
    fireEvent.click(toolbarToggle);
    expect(atScroll.getAttribute("data-score-dark")).toBe("false");
    expect(atSurface.className).not.toContain("scriba-dark-notation-svg");
    expect(renderCounts.alphaTabRender).toBe(rendersBefore);
    expect(renderCounts.alphaTabLoad).toBe(loadsBefore);
  });

  it("synchronizes with app theme when no override exists, syncs View menu & toolbar, persists overrides, and resets cleanly", async () => {
    const { unmount } = render(
      <ThemeProvider>
        <AppThemeHarness />
      </ThemeProvider>,
    );

    await waitFor(() => expect(renderCounts.osmd).toBe(1));
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("true");

    // With no explicit override, toggling app theme to light switches score to light automatically
    fireEvent.click(screen.getByTestId("app-theme-toggle"));
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("false");

    // Toggle View -> Dark Sheet Music independently of light app theme
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "View menu" })).getByRole("menuitem", {
        name: "Dark Sheet Music",
      }),
    );
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("true");
    expect(screen.getByTestId("score-dark-mode-toggle")).toHaveAttribute("aria-pressed", "true");
    expect(store.get("scribasheet_score_dark_mode")).toBe("dark");

    // Remount -> explicit override persists across reloads
    unmount();
    render(
      <ThemeProvider>
        <AppThemeHarness />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("true");

    // Reset via View -> Match App Theme (Reset) -> removes override and follows light app theme again
    fireEvent.click(screen.getByTestId("notation-menu-view"));
    fireEvent.click(
      within(screen.getByRole("menu", { name: "View menu" })).getByRole("menuitem", {
        name: "Match App Theme (Reset)",
      }),
    );
    expect(store.has("scribasheet_score_dark_mode")).toBe(false);
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("false");
  });

  it("defines @media print white-paper overrides, secondary-voice contrast rules, and preserves screen theme after print/export errors", async () => {
    const fsModuleName = "node:fs";
    const fs = (await import(/* @vite-ignore */ fsModuleName)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const css = fs.readFileSync("src/styles/index.css", "utf8");
    expect(css).toContain(".scriba-dark-notation-svg svg");
    expect(css).toContain("filter: invert(0.91) hue-rotate(180deg);");
    expect(css).toContain("rgba(0, 0, 0, 0.85) !important;");
    expect(css).toContain(".scriba-dark-notation-svg [data-selected-notehead=\"true\"]");
    expect(css).toContain("@media print");
    expect(css).toContain("background-color: #ffffff !important;");
    expect(css).toContain("filter: none !important;");

    const failingPrint = vi.fn().mockRejectedValue(new Error("PDF failed"));
    render(
      <ThemeProvider>
        <AppThemeHarness onPrintPdf={failingPrint} />
      </ThemeProvider>,
    );

    await waitFor(() => expect(renderCounts.osmd).toBe(1));
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("true");

    // Triggering print/export even when it errors preserves user's screen dark-paper state
    const printBtn = screen.getByTestId("sheet-print-button");
    await expect(async () => {
      fireEvent.click(printBtn);
    }).not.toThrow();
    expect(screen.getByTestId("sheet-music-scroll-container").getAttribute("data-score-dark")).toBe("true");
  });
});
