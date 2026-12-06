import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Columns2,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Pencil,
  Play,
  Printer,
  Square,
  Sun,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { type KeyMode } from "@/lib/keySignature";
import { type ExportFormatId } from "@/features/editor/ExportCenter";
import { type KeyChangeAction, KeySignatureControl } from "@/features/editor/KeySignatureControl";
import {
  STRING_MODULATOR_PRESETS,
  type StringModulatorPresetId,
} from "@/features/editor/violinCelloModulator";

export type NotationInspectorTab = "palettes" | "setup" | "properties";
export type PaletteAccordionSection =
  | "keys"
  | "time"
  | "tempo"
  | "repeats"
  | "articulations"
  | "octaves";

interface MenuActionItem {
  id: string;
  label: string;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface MenuDefinition {
  id: "file" | "edit" | "view" | "add" | "format" | "tools";
  label: string;
  items: Array<MenuActionItem | { id: string; separator: true }>;
}

export interface NotationMenuBarProps {
  // Left Sidebar
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onOpenSidebarSection?: (tab: NotationInspectorTab, accordion?: PaletteAccordionSection) => void;

  // Edit mode & Transport (when editMode is off)
  canEdit?: boolean;
  editMode?: boolean;
  onToggleEditMode?: () => void;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onStopPlay?: () => void;
  onUndo?: () => void;
  canUndo?: boolean;
  onRedo?: () => void;
  canRedo?: boolean;
  onCopyMeasure?: () => void;
  onPasteMeasure?: () => void;
  canPasteMeasure?: boolean;
  hasSelectedMeasure?: boolean;
  hasSelection?: boolean;
  selectedMeasureCount?: number;
  onClearSelectedMeasures?: () => void;
  onRemoveSelectedMeasures?: () => void;
  onDeleteSelection?: () => void;
  onSelectAllMeasures?: () => void;

  // File actions (rendered only when handler exists)
  onNewPlayground?: () => void;
  onOpenExportCenter?: () => void;
  onQuickExport?: (format: ExportFormatId) => void;
  onPrintPdf?: () => void;
  isPrintingPdf?: boolean;
  canPrintPdf?: boolean;

  // View actions
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  canZoomIn: boolean;
  canZoomOut: boolean;
  showReferenceSheet?: boolean;
  onToggleReferenceSheet?: () => void;
  isFocusMode?: boolean;
  onToggleFocusMode?: () => void;
  hasChords?: boolean;
  showChordSymbols?: boolean;
  onToggleChordSymbols?: () => void;
  canToggleMixer?: boolean;
  mixerOpen?: boolean;
  onToggleMixer?: () => void;
  followCursor?: boolean;
  onToggleFollowCursor?: () => void;
  canSwitchEngine?: boolean;
  engine?: "osmd" | "alphatab";
  onEngineChange?: (engine: "osmd" | "alphatab") => void;
  scoreDarkMode?: boolean;
  hasScoreDarkOverride?: boolean;
  onToggleScoreDarkMode?: () => void;
  onResetScoreDarkMode?: () => void;

  // Add menu
  noteInputActive?: boolean;
  onToggleNoteInput?: () => void;
  onAddMeasure?: () => void;
  onAddChordSymbol?: () => void;
  onAddLyrics?: () => void;
  onAddTempoMarking?: () => void;

  // Format / Key Signature cluster
  keyFifths?: number;
  keyMode?: KeyMode;
  noteCount?: number;
  onApplyKeyChange?: (targetFifths: number, targetMode: KeyMode, action: KeyChangeAction) => void;
  formatAvailable?: boolean;

  // Tools
  midiSupported?: boolean;
  midiConnected?: boolean;
  onToggleMidiConnection?: () => void;
  micActive?: boolean;
  onToggleMicInput?: () => void;
  hasMetronome?: boolean;
  metronomeEnabled?: boolean;
  metronomePopoverOpen?: boolean;
  onToggleMetronome?: () => void;
  onToggleMetronomePopover?: () => void;
  hasMultiVoiceInSelection?: boolean;
  hasMultiVoiceInScore?: boolean;
  onMergeVoicesSelection?: () => void;
  onMergeVoicesScore?: () => void;
  stringModulatorPreset?: StringModulatorPresetId;
  onSelectStringModulatorPreset?: (presetId: StringModulatorPresetId) => void;
}

function cleanItems(
  raw: Array<MenuActionItem | { id: string; separator: true } | false | null | undefined>,
): Array<MenuActionItem | { id: string; separator: true }> {
  const filtered = raw.filter(Boolean) as Array<MenuActionItem | { id: string; separator: true }>;
  const collapsed: Array<MenuActionItem | { id: string; separator: true }> = [];
  for (const entry of filtered) {
    if ("separator" in entry) {
      if (collapsed.length === 0 || "separator" in collapsed[collapsed.length - 1]) {
        continue;
      }
      collapsed.push(entry);
    } else {
      collapsed.push(entry);
    }
  }
  while (collapsed.length > 0 && "separator" in collapsed[collapsed.length - 1]) {
    collapsed.pop();
  }
  return collapsed;
}

export function NotationMenuBar({
  sidebarOpen = false,
  onToggleSidebar,
  onOpenSidebarSection,
  canEdit = false,
  editMode = false,
  onToggleEditMode,
  isPlaying = false,
  onTogglePlay,
  onStopPlay,
  onUndo,
  canUndo = false,
  onRedo,
  canRedo = false,
  onCopyMeasure,
  onPasteMeasure,
  canPasteMeasure = false,
  hasSelectedMeasure = false,
  hasSelection = false,
  selectedMeasureCount = 0,
  onClearSelectedMeasures,
  onRemoveSelectedMeasures,
  onDeleteSelection,
  onSelectAllMeasures,
  onNewPlayground,
  onOpenExportCenter,
  onQuickExport,
  onPrintPdf,
  isPrintingPdf = false,
  canPrintPdf = false,
  zoom,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  canZoomIn,
  canZoomOut,
  showReferenceSheet = false,
  onToggleReferenceSheet,
  isFocusMode = false,
  onToggleFocusMode,
  hasChords = false,
  showChordSymbols = true,
  onToggleChordSymbols,
  canToggleMixer = false,
  mixerOpen = false,
  onToggleMixer,
  followCursor = true,
  onToggleFollowCursor,
  canSwitchEngine = false,
  engine = "osmd",
  onEngineChange,
  scoreDarkMode = false,
  hasScoreDarkOverride = false,
  onToggleScoreDarkMode,
  onResetScoreDarkMode,
  noteInputActive = false,
  onToggleNoteInput,
  onAddMeasure,
  onAddChordSymbol,
  onAddLyrics,
  onAddTempoMarking,
  keyFifths = 0,
  keyMode = "major",
  noteCount = 0,
  onApplyKeyChange,
  formatAvailable = false,
  midiSupported = false,
  midiConnected = false,
  onToggleMidiConnection,
  micActive = false,
  onToggleMicInput,
  hasMetronome = false,
  metronomeEnabled = false,
  metronomePopoverOpen = false,
  onToggleMetronome,
  onToggleMetronomePopover,
  hasMultiVoiceInSelection = false,
  hasMultiVoiceInScore = false,
  onMergeVoicesSelection,
  onMergeVoicesScore,
  stringModulatorPreset,
  onSelectStringModulatorPreset,
}: NotationMenuBarProps) {
  const [openMenu, setOpenMenu] = useState<MenuDefinition["id"] | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const menus = useMemo<MenuDefinition[]>(() => {
    const fileItems = cleanItems([
      onNewPlayground && {
        id: "new-playground",
        label: "New Playground",
        onSelect: onNewPlayground,
      },
      onOpenExportCenter && {
        id: "export-center",
        label: "Export Center / Download...",
        onSelect: onOpenExportCenter,
      },
      (onQuickExport || onPrintPdf) && { id: "sep-file-1", separator: true as const },
      onQuickExport && {
        id: "export-musicxml",
        label: "Export MusicXML",
        onSelect: () => onQuickExport("musicxml"),
      },
      onQuickExport && {
        id: "export-pdf",
        label: "Export PDF",
        onSelect: () => onQuickExport("pdf"),
      },
      onQuickExport && {
        id: "export-midi",
        label: "Export MIDI",
        onSelect: () => onQuickExport("midi"),
      },
      onQuickExport && {
        id: "export-mp3",
        label: "Export MP3",
        onSelect: () => onQuickExport("mp3"),
      },
      onPrintPdf && { id: "sep-file-2", separator: true as const },
      onPrintPdf && {
        id: "print-score",
        label: isPrintingPdf ? "Preparing PDF..." : "Print Score",
        shortcut: "Ctrl+P",
        disabled: !canPrintPdf || isPrintingPdf,
        onSelect: onPrintPdf,
      },
    ]);

    const editItems = cleanItems([
      onUndo && {
        id: "edit-undo",
        label: "Undo",
        shortcut: "Ctrl+Z",
        disabled: !canUndo,
        onSelect: onUndo,
      },
      onRedo && {
        id: "edit-redo",
        label: "Redo",
        shortcut: "Ctrl+Y",
        disabled: !canRedo,
        onSelect: onRedo,
      },
      (onCopyMeasure || onPasteMeasure) && { id: "sep-edit-1", separator: true as const },
      onCopyMeasure && {
        id: "edit-copy-measure",
        label: "Copy Measure",
        shortcut: "Ctrl+C",
        disabled: !hasSelectedMeasure,
        onSelect: onCopyMeasure,
      },
      onPasteMeasure && {
        id: "edit-paste-measure",
        label: "Paste Measure",
        shortcut: "Ctrl+V",
        disabled: !canPasteMeasure || !hasSelectedMeasure,
        onSelect: onPasteMeasure,
      },
      onClearSelectedMeasures && {
        id: "edit-clear-measures",
        label:
          selectedMeasureCount > 1
            ? `Clear Selected Measures (${selectedMeasureCount})`
            : "Clear Selected Measures",
        shortcut: "Del",
        disabled: !hasSelectedMeasure,
        onSelect: onClearSelectedMeasures,
      },
      onRemoveSelectedMeasures && {
        id: "edit-remove-measures",
        label:
          selectedMeasureCount > 1
            ? `Remove Selected Measures (${selectedMeasureCount})`
            : "Remove Selected Measures",
        shortcut: "Ctrl+Del",
        disabled: !hasSelectedMeasure,
        onSelect: onRemoveSelectedMeasures,
      },
      onDeleteSelection && {
        id: "edit-delete",
        label: "Delete Selection",
        shortcut: "Del",
        disabled: !hasSelection && !hasSelectedMeasure,
        onSelect: onDeleteSelection,
      },
      onSelectAllMeasures && { id: "sep-edit-2", separator: true as const },
      onSelectAllMeasures && {
        id: "edit-select-all",
        label: "Select All Measures",
        shortcut: "Ctrl+A",
        onSelect: onSelectAllMeasures,
      },
    ]);

    const viewItems = cleanItems([
      onToggleSidebar && {
        id: "view-sidebar",
        label: "Inspector Sidebar",
        checked: sidebarOpen,
        onSelect: onToggleSidebar,
      },
      onToggleReferenceSheet && {
        id: "view-reference-sheet",
        label: "Reference Sheet",
        checked: showReferenceSheet,
        onSelect: onToggleReferenceSheet,
      },
      { id: "sep-view-1", separator: true as const },
      {
        id: "view-zoom-in",
        label: "Zoom In",
        shortcut: "Ctrl+=",
        disabled: !canZoomIn,
        onSelect: onZoomIn,
      },
      {
        id: "view-zoom-out",
        label: "Zoom Out",
        shortcut: "Ctrl+-",
        disabled: !canZoomOut,
        onSelect: onZoomOut,
      },
      {
        id: "view-zoom-reset",
        label: "Reset Zoom (100%)",
        onSelect: onResetZoom,
      },
      onToggleFocusMode && {
        id: "view-fullscreen",
        label: isFocusMode ? "Exit Fullscreen" : "Fullscreen Focus",
        checked: isFocusMode,
        onSelect: onToggleFocusMode,
      },
      hasChords &&
        onToggleChordSymbols && {
          id: "view-chords",
          label: "Chord Symbols",
          checked: showChordSymbols,
          onSelect: onToggleChordSymbols,
        },
      canToggleMixer &&
        onToggleMixer && {
          id: "view-mixer",
          label: "SATB Voice Mixer",
          checked: mixerOpen,
          onSelect: onToggleMixer,
        },
      onToggleFollowCursor && {
        id: "view-follow-cursor",
        label: "Follow Cursor",
        checked: followCursor,
        onSelect: onToggleFollowCursor,
      },
      onToggleScoreDarkMode && {
        id: "view-dark-sheet-music",
        label: "Dark Sheet Music",
        checked: scoreDarkMode,
        onSelect: onToggleScoreDarkMode,
      },
      hasScoreDarkOverride &&
        onResetScoreDarkMode && {
          id: "view-reset-score-theme",
          label: "Match App Theme (Reset)",
          onSelect: onResetScoreDarkMode,
        },
      canSwitchEngine && onEngineChange && { id: "sep-view-2", separator: true as const },
      canSwitchEngine &&
        onEngineChange && {
          id: "view-engine-osmd",
          label: "Sheet Music View (OSMD)",
          checked: engine === "osmd",
          onSelect: () => onEngineChange("osmd"),
        },
      canSwitchEngine &&
        onEngineChange && {
          id: "view-engine-alphatab",
          label: "Guitar Tab View (alphaTab)",
          checked: engine === "alphatab",
          onSelect: () => onEngineChange("alphatab"),
        },
    ]);

    const addItems = cleanItems([
      onAddMeasure && {
        id: "add-measure",
        label: "Measure (+ Bar)",
        onSelect: onAddMeasure,
      },
      onToggleNoteInput && {
        id: "add-note-input",
        label: "Note Input Mode",
        shortcut: "N",
        checked: noteInputActive,
        onSelect: onToggleNoteInput,
      },
      onAddChordSymbol && {
        id: "add-chord",
        label: "Chord Symbol",
        shortcut: "Ctrl+K",
        onSelect: onAddChordSymbol,
      },
      onAddLyrics && {
        id: "add-lyrics",
        label: "Lyrics",
        shortcut: "Ctrl+L",
        onSelect: onAddLyrics,
      },
      onAddTempoMarking && {
        id: "add-tempo",
        label: "Tempo Marking",
        onSelect: onAddTempoMarking,
      },
      onOpenSidebarSection && { id: "sep-add-1", separator: true as const },
      onOpenSidebarSection && {
        id: "add-articulations-palette",
        label: "Articulations Palette",
        onSelect: () => onOpenSidebarSection("palettes", "articulations"),
      },
      onOpenSidebarSection && {
        id: "add-repeats-palette",
        label: "Repeats & Barlines Palette",
        onSelect: () => onOpenSidebarSection("palettes", "repeats"),
      },
    ]);

    const formatItems = cleanItems([
      (formatAvailable || onApplyKeyChange) &&
        onOpenSidebarSection && {
          id: "format-key",
          label: "Key Signature",
          onSelect: () => onOpenSidebarSection("palettes", "keys"),
        },
      formatAvailable &&
        onOpenSidebarSection && {
          id: "format-time",
          label: "Time Signature",
          onSelect: () => onOpenSidebarSection("palettes", "time"),
        },
      onOpenSidebarSection &&
        onApplyKeyChange && {
          id: "format-transpose",
          label: "Transpose / Respell Key",
          onSelect: () => onOpenSidebarSection("setup"),
        },
      formatAvailable &&
        onOpenSidebarSection && {
          id: "format-clef",
          label: "Clef / Staff Layout",
          onSelect: () => onOpenSidebarSection("setup"),
        },
      formatAvailable &&
        onOpenSidebarSection && {
          id: "format-pickup",
          label: "Pickup Measure (Anacrusis)",
          onSelect: () => onOpenSidebarSection("setup"),
        },
    ]);

    const toolsItems = cleanItems([
      onToggleMidiConnection && {
        id: "tools-midi",
        label: midiConnected ? "Disconnect MIDI Keyboard" : "Connect MIDI Keyboard",
        checked: midiConnected,
        disabled: !midiSupported && !midiConnected,
        onSelect: onToggleMidiConnection,
      },
      onToggleMicInput && {
        id: "tools-mic",
        label: micActive ? "Stop Mic / Violin Input" : "Mic / Violin Input",
        checked: micActive,
        onSelect: onToggleMicInput,
      },
      hasMetronome &&
        (onToggleMetronomePopover || onToggleMetronome) && {
          id: "tools-metronome",
          label: "Metronome",
          checked: onToggleMetronomePopover ? metronomePopoverOpen : metronomeEnabled,
          onSelect: onToggleMetronomePopover ?? onToggleMetronome!,
        },
      onOpenSidebarSection &&
        onApplyKeyChange && {
          id: "tools-transpose",
          label: "Key Setup & Transposition",
          onSelect: () => onOpenSidebarSection("setup"),
        },
      (onMergeVoicesSelection || onMergeVoicesScore) && {
        id: "sep-tools-merge-voices",
        separator: true as const,
      },
      onMergeVoicesSelection && {
        id: "tools-merge-voices-selection",
        label: "Merge Voices (Flatten to V1) — Selection",
        disabled: !canEdit || !hasMultiVoiceInSelection,
        onSelect: onMergeVoicesSelection,
      },
      onMergeVoicesScore && {
        id: "tools-merge-voices-score",
        label: "Merge Voices (Flatten to V1) — Whole Score",
        disabled: !canEdit || !hasMultiVoiceInScore,
        onSelect: onMergeVoicesScore,
      },
      onSelectStringModulatorPreset && {
        id: "sep-tools-modulator",
        separator: true as const,
      },
      ...(onSelectStringModulatorPreset
        ? STRING_MODULATOR_PRESETS.map((preset) => ({
            id: `tools-modulator-${preset.id}`,
            label: `String Modulator: ${preset.label}`,
            checked: stringModulatorPreset === preset.id,
            onSelect: () => onSelectStringModulatorPreset(preset.id),
          }))
        : []),
    ]);

    const allDefs: MenuDefinition[] = [
      { id: "file", label: "File", items: fileItems },
      { id: "edit", label: "Edit", items: editItems },
      { id: "view", label: "View", items: viewItems },
      { id: "add", label: "Add", items: addItems },
      { id: "format", label: "Format", items: formatItems },
      { id: "tools", label: "Tools", items: toolsItems },
    ];
    return allDefs.filter((def) => def.items.length > 0);
  }, [
    canEdit,
    canPasteMeasure,
    canPrintPdf,
    canRedo,
    canSwitchEngine,
    canUndo,
    canZoomIn,
    canZoomOut,
    engine,
    followCursor,
    formatAvailable,
    hasChords,
    hasMetronome,
    hasMultiVoiceInScore,
    hasMultiVoiceInSelection,
    hasSelectedMeasure,
    hasSelection,
    isFocusMode,
    isPrintingPdf,
    metronomeEnabled,
    metronomePopoverOpen,
    micActive,
    midiConnected,
    midiSupported,
    mixerOpen,
    noteInputActive,
    onAddChordSymbol,
    onAddLyrics,
    onAddMeasure,
    onAddTempoMarking,
    onApplyKeyChange,
    onClearSelectedMeasures,
    onCopyMeasure,
    onDeleteSelection,
    onEngineChange,
    onMergeVoicesScore,
    onMergeVoicesSelection,
    onNewPlayground,
    onOpenExportCenter,
    onOpenSidebarSection,
    onPasteMeasure,
    onPrintPdf,
    onQuickExport,
    onRedo,
    onRemoveSelectedMeasures,
    onResetZoom,
    onSelectAllMeasures,
    onSelectStringModulatorPreset,
    stringModulatorPreset,
    onToggleChordSymbols,
    onToggleFollowCursor,
    onToggleMetronome,
    onToggleMetronomePopover,
    onToggleMicInput,
    onToggleMidiConnection,
    onToggleMixer,
    onToggleNoteInput,
    onToggleReferenceSheet,
    onToggleSidebar,
    onToggleFocusMode,
    onUndo,
    onZoomIn,
    onZoomOut,
    selectedMeasureCount,
    showChordSymbols,
    showReferenceSheet,
    sidebarOpen,
    canToggleMixer,
    scoreDarkMode,
    hasScoreDarkOverride,
    onToggleScoreDarkMode,
    onResetScoreDarkMode,
  ]);

  const closeMenuAndRestoreFocus = useCallback(
    (menuIdToFocus?: MenuDefinition["id"] | null) => {
      setOpenMenu(null);
      if (menuIdToFocus) {
        triggerRefs.current[menuIdToFocus]?.focus();
      }
    },
    [],
  );

  useEffect(() => {
    if (!openMenu) return;

    const handlePointerDown = (ev: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(ev.target as Node)) {
        setOpenMenu(null);
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenuAndRestoreFocus(openMenu);
      } else if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
        const idx = menus.findIndex((m) => m.id === openMenu);
        if (idx >= 0 && menus.length > 1) {
          ev.preventDefault();
          const delta = ev.key === "ArrowRight" ? 1 : -1;
          const next = menus[(idx + delta + menus.length) % menus.length];
          setOpenMenu(next.id);
          triggerRefs.current[next.id]?.focus();
        }
      }
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [closeMenuAndRestoreFocus, menus, openMenu]);

  return (
    <div
      ref={containerRef}
      data-testid="notation-menu-bar"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-white px-2.5 py-1 text-xs dark:border-[#27273A] dark:bg-[#11111B]"
    >
      {/* Left: Six-menu MuseScore bar */}
      <div role="menubar" aria-label="Score workspace menu bar" className="flex items-center gap-0.5">
        {menus.map((menu) => {
          const isOpen = openMenu === menu.id;
          return (
            <div key={menu.id} className="relative">
              <button
                ref={(el) => {
                  triggerRefs.current[menu.id] = el;
                }}
                type="button"
                role="menuitem"
                data-testid={`notation-menu-${menu.id}`}
                aria-haspopup="menu"
                aria-expanded={isOpen}
                onClick={() => setOpenMenu((prev) => (prev === menu.id ? null : menu.id))}
                onMouseEnter={() => {
                  if (openMenu !== null && openMenu !== menu.id) {
                    setOpenMenu(menu.id);
                  }
                }}
                className={`h-7 rounded px-2 text-xs font-medium transition-colors ${
                  isOpen
                    ? "bg-violet-600 text-white dark:bg-violet-600 dark:text-white"
                    : "text-stone-700 hover:bg-stone-100 hover:text-stone-950 dark:text-[#D4D4E4] dark:hover:bg-[#1E1E2E] dark:hover:text-white"
                }`}
              >
                {menu.label}
              </button>

              {isOpen && (
                <div
                  role="menu"
                  aria-label={`${menu.label} menu`}
                  className="absolute left-0 top-full z-50 mt-1 min-w-[230px] rounded-lg border border-stone-300 bg-white py-1 shadow-xl dark:border-[#2E2E42] dark:bg-[#181825]"
                >
                  {menu.items.map((item) => {
                    if ("separator" in item) {
                      return (
                        <div
                          key={item.id}
                          role="separator"
                          className="my-1 h-px bg-stone-200 dark:bg-[#27273A]"
                        />
                      );
                    }
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="menuitem"
                        disabled={item.disabled}
                        onClick={() => {
                          if (item.disabled) return;
                          setOpenMenu(null);
                          item.onSelect();
                        }}
                        className="flex w-full items-center justify-between gap-4 px-3 py-1.5 text-left text-xs text-stone-800 hover:bg-violet-50 hover:text-violet-950 disabled:cursor-not-allowed disabled:opacity-40 dark:text-[#E4E4F0] dark:hover:bg-violet-500/20 dark:hover:text-white"
                      >
                        <span className="inline-flex items-center gap-2">
                          <span className="inline-flex w-3.5 items-center justify-center">
                            {item.checked ? (
                              <Check className="h-3.5 w-3.5 text-violet-600 dark:text-violet-300" />
                            ) : null}
                          </span>
                          <span>{item.label}</span>
                        </span>
                        {item.shortcut && (
                          <kbd className="font-mono text-[10px] text-stone-400 dark:text-[#71718A]">
                            {item.shortcut}
                          </kbd>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Right: Compact workspace utilities */}
      <div className="flex flex-wrap items-center gap-1.5">
        {!editMode && onTogglePlay && (
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              onClick={onTogglePlay}
              title="Play / Stop (Space)"
              aria-label={isPlaying ? "Pause sheet music" : "Play sheet music"}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-semibold transition-colors ${
                isPlaying
                  ? "border-violet-600 bg-violet-600 text-white"
                  : "border-emerald-500/60 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200"
              }`}
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span className="hidden lg:inline">{isPlaying ? "Pause" : "Play"}</span>
            </button>
            {onStopPlay && (
              <button
                type="button"
                onClick={onStopPlay}
                aria-label="Stop sheet music"
                title="Stop playback"
                className="inline-flex h-7 w-7 items-center justify-center rounded border border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
              >
                <Square className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {canSwitchEngine && onEngineChange && (
          <div
            role="group"
            aria-label="Sheet music engine"
            data-testid="toolbar-engine-switcher"
            className="inline-flex rounded-lg border border-stone-300 bg-stone-200/80 p-0.5 text-[11px] dark:border-[#27273A] dark:bg-[#09090F]"
          >
            <button
              type="button"
              aria-pressed={engine === "alphatab"}
              onClick={() => onEngineChange("alphatab")}
              className={`rounded-md px-2 py-0.5 transition-colors ${
                engine === "alphatab"
                  ? "bg-violet-600 text-white shadow-sm font-semibold dark:bg-[#8B5CF6] dark:text-[#F5F3FF] dark:font-medium"
                  : "text-stone-700 hover:text-stone-950 hover:bg-white/60 font-medium dark:text-[#A1A1AA] dark:hover:text-[#F5F3FF] dark:hover:bg-transparent"
              }`}
            >
              AlphaTab
            </button>
            <button
              type="button"
              aria-pressed={engine === "osmd"}
              onClick={() => onEngineChange("osmd")}
              className={`rounded-md px-2 py-0.5 transition-colors ${
                engine === "osmd"
                  ? "bg-violet-600 text-white shadow-sm font-semibold dark:bg-[#8B5CF6] dark:text-[#F5F3FF] dark:font-medium"
                  : "text-stone-700 hover:text-stone-950 hover:bg-white/60 font-medium dark:text-[#A1A1AA] dark:hover:text-[#F5F3FF] dark:hover:bg-transparent"
              }`}
            >
              OSMD
            </button>
          </div>
        )}

        {onToggleSidebar && (
          <button
            type="button"
            data-testid="toggle-left-sidebar-btn"
            aria-label={sidebarOpen ? "Hide Inspector Sidebar" : "Show Inspector Sidebar"}
            aria-pressed={sidebarOpen}
            title={sidebarOpen ? "Hide Inspector Sidebar" : "Show Inspector Sidebar"}
            onClick={onToggleSidebar}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors ${
              sidebarOpen
                ? "border-violet-400 bg-violet-50 text-violet-900 dark:border-violet-500/40 dark:bg-violet-500/20 dark:text-violet-200"
                : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
            }`}
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-3.5 w-3.5" />
            ) : (
              <PanelLeftOpen className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">Inspector</span>
          </button>
        )}

        {canEdit && onToggleEditMode && (
          <button
            type="button"
            onClick={onToggleEditMode}
            aria-label={editMode ? "Done editing" : "Edit notation"}
            aria-pressed={editMode}
            className={`inline-flex h-7 items-center gap-1 rounded border px-2.5 text-[11px] font-semibold transition-colors ${
              editMode
                ? "border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200/80 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200"
                : "border-stone-300 bg-white text-stone-800 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF] dark:hover:border-violet-500/40"
            }`}
          >
            <Pencil className="h-3 w-3" />
            {editMode ? "Done Editing" : "Edit Notation"}
          </button>
        )}

        {onToggleChordSymbols && (
          <button
            type="button"
            aria-label="Show chord symbols"
            aria-pressed={showChordSymbols}
            onClick={onToggleChordSymbols}
            className={`inline-flex h-7 items-center rounded border px-2 text-[11px] font-medium transition-colors ${
              showChordSymbols
                ? "bg-violet-100 text-violet-900 border-violet-400 font-semibold dark:border-[#A78BFA]/60 dark:bg-[#7C3AED]/20 dark:text-[#F5F3FF]"
                : "bg-white hover:bg-stone-100 text-stone-800 border-stone-300 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#A1A1AA] dark:hover:text-[#F5F3FF]"
            }`}
          >
            Chords
          </button>
        )}

        {onApplyKeyChange && (
          <KeySignatureControl
            compact
            fifths={keyFifths}
            mode={keyMode}
            noteCount={noteCount}
            onApplyKeyChange={onApplyKeyChange}
          />
        )}

        {onToggleReferenceSheet && (
          <button
            type="button"
            data-testid="toggle-reference-sheet-btn"
            aria-pressed={showReferenceSheet}
            onClick={onToggleReferenceSheet}
            title="Toggle side-by-side Reference Sheet viewer"
            className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors ${
              showReferenceSheet
                ? "border-violet-500 bg-violet-600 text-white dark:bg-violet-500 dark:border-violet-400"
                : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Reference Sheet</span>
          </button>
        )}

        <div className="inline-flex items-center rounded border border-stone-300 bg-stone-50 dark:border-[#27273A] dark:bg-[#181825]">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={onZoomOut}
            disabled={!canZoomOut}
            className="inline-flex h-7 w-7 items-center justify-center text-stone-700 hover:bg-stone-200 disabled:opacity-40 dark:text-[#C4C4D4] dark:hover:bg-[#27273A]"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label="Reset zoom"
            title="Click to reset zoom to 100%"
            onClick={onResetZoom}
            className="h-7 px-1.5 font-mono text-[11px] text-stone-700 hover:bg-stone-200 dark:text-[#E4E4F0] dark:hover:bg-[#27273A]"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={onZoomIn}
            disabled={!canZoomIn}
            className="inline-flex h-7 w-7 items-center justify-center text-stone-700 hover:bg-stone-200 disabled:opacity-40 dark:text-[#C4C4D4] dark:hover:bg-[#27273A]"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
        </div>

        {onToggleScoreDarkMode && (
          <button
            type="button"
            data-testid="score-dark-mode-toggle"
            aria-label="Dark sheet music"
            aria-pressed={scoreDarkMode}
            title={
              scoreDarkMode
                ? "Dark Sheet Music (On) — click to switch to light paper"
                : "Dark Sheet Music (Off) — click to switch to dark paper"
            }
            onClick={onToggleScoreDarkMode}
            className={`inline-flex h-7 w-7 items-center justify-center rounded border transition-colors ${
              scoreDarkMode
                ? "border-violet-400 bg-violet-100 text-violet-900 dark:border-violet-500/40 dark:bg-violet-500/20 dark:text-violet-200"
                : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
            }`}
          >
            {scoreDarkMode ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
          </button>
        )}

        {onPrintPdf && (
          <button
            type="button"
            data-testid="sheet-print-button"
            aria-label="Print score (PDF)"
            title="Print score / Export PDF (Ctrl+P)"
            disabled={!canPrintPdf || isPrintingPdf}
            onClick={onPrintPdf}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-stone-300 bg-white text-stone-700 hover:bg-stone-100 disabled:opacity-40 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
          >
            <Printer className="h-3.5 w-3.5" />
          </button>
        )}

        {onToggleFocusMode && (
          <button
            type="button"
            aria-label={isFocusMode ? "Exit Focus" : "Maximize"}
            aria-pressed={isFocusMode}
            title={isFocusMode ? "Exit Focus" : "Maximize"}
            onClick={onToggleFocusMode}
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
          >
            {isFocusMode ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    </div>
  );
}
