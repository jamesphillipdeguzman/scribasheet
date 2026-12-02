import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AlphaTabSheetViewer } from "@/features/editor/AlphaTabSheetViewer";
import { SheetMusicViewer } from "@/features/editor/SheetMusicViewer";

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
      CursorElement: null,
      Iterator: { EndReached: false, currentTimeStamp: { RealValue: 0 }, CurrentMeasureIndex: 0 },
    };
    constructor(container: HTMLElement) {
      this.container = container;
    }
    async load() {
      // no-op
    }
    render() {
      this.container.innerHTML = '<svg width="400" height="200"></svg>';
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
    settings: Record<string, unknown>;
    boundsLookup = { staffSystems: [] };
    score = { tracks: [{ index: 0, name: "Piano" }] };
    player = { output: { handler: null, updatePosition: vi.fn() } };
    playerReady = makeEvent<void>();
    scoreLoaded = makeEvent<{ tracks: Array<{ index: number; name: string }> }>();
    renderFinished = makeEvent<void>();
    activeBeatsChanged = makeEvent<{ activeBeats: Array<Record<string, unknown>> }>();
    beatMouseDown = makeEvent<unknown>();
    error = makeEvent<unknown>();
    constructor(container: HTMLElement, settings: Record<string, unknown>) {
      this.container = container;
      this.settings = settings;
    }
    updateSettings() {}
    load() {
      this.scoreLoaded.emit({ tracks: [{ index: 0, name: "Piano" }] });
      return true;
    }
    renderTracks() {
      this.render();
    }
    render() {
      this.container.innerHTML = '<svg width="400" height="800"></svg>';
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
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>quarter</type></note>
    </measure>
  </part>
</score-partwise>`;

describe("AlphaTab Fullscreen Height & OSMD Preservation", () => {
  it("removes embedded max-h-* caps and uses full-height flex layout when AlphaTab is maximized inside SheetMusicViewer", async () => {
    const { rerender } = render(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        tempoBpm={120}
        isFocusMode={false}
        onMusicXmlChange={vi.fn()}
      />,
    );

    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "AlphaTab" }),
    );

    const embeddedSurface = await screen.findByTestId("alphatab-surface");
    const embeddedScroll = embeddedSurface.parentElement!.parentElement!;
    expect(embeddedScroll.className).toContain("max-h-[560px]");
    expect(embeddedScroll.className).toContain("min-h-[280px]");
    expect(embeddedScroll.className).not.toContain("max-h-none");

    rerender(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        tempoBpm={120}
        isFocusMode={true}
        onMusicXmlChange={vi.fn()}
      />,
    );

    const maxViewer = screen.getByTestId("alphatab-sheet-music-viewer");
    expect(maxViewer.getAttribute("data-focus-mode")).toBe("true");
    // Embedded inside SheetMusicViewer (hideToolbar=true) -> flex-1 h-full min-h-0 without covering parent menu bar
    expect(maxViewer.className).toContain("flex-1");
    expect(maxViewer.className).toContain("h-full");
    expect(maxViewer.className).not.toContain("fixed inset-0");

    const maxScroll = screen.getByTestId("alphatab-surface").parentElement!.parentElement!;
    expect(maxScroll.className).toContain("flex-1");
    expect(maxScroll.className).toContain("h-full");
    expect(maxScroll.className).toContain("max-h-none");
    expect(maxScroll.className).toContain("min-h-0");
    expect(maxScroll.className).toContain("overflow-y-auto");
    expect(maxScroll.className).not.toContain("max-h-[560px]");
  });

  it("supports standalone AlphaTabSheetViewer maximized mode and preserves OSMD fullscreen layout", async () => {
    const { unmount } = render(
      <AlphaTabSheetViewer musicxml={SAMPLE_XML} tempoBpm={120} isFocusMode={true} />,
    );
    const standalone = screen.getByTestId("alphatab-sheet-music-viewer");
    expect(standalone.className).toContain("fixed inset-0");
    const standaloneScroll = screen.getByTestId("alphatab-surface").parentElement!.parentElement!;
    expect(standaloneScroll.className).toContain("flex-1");
    expect(standaloneScroll.className).toContain("h-full");
    expect(standaloneScroll.className).toContain("max-h-none");
    unmount();

    render(
      <SheetMusicViewer
        musicxml={SAMPLE_XML}
        tempoBpm={120}
        isFocusMode={true}
        onMusicXmlChange={vi.fn()}
      />,
    );
    fireEvent.click(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "OSMD" }),
    );
    await waitFor(() => {
      const osmdScroll = screen.getByTestId("sheet-music-scroll-container");
      expect(osmdScroll.className).toContain("flex-1 min-h-0");
      expect(osmdScroll.className).not.toContain("max-h-[560px]");
    });
    expect(
      within(screen.getByTestId("toolbar-engine-switcher")).getByRole("button", { name: "OSMD" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
