import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  FlipVertical2,
  Keyboard,
  MessageSquareText,
  Mic,
  MicOff,
  Music2,
  Piano,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { clampTempoBpm } from "@/features/editor/autoDurationUtils";
import { type KeyChangeAction, KeySignatureControl } from "@/features/editor/KeySignatureControl";
import {
  MeasureMeterControl,
  type MeasureMeterChangePayload,
  type PendingOverflowWarning,
} from "@/features/editor/MeasureMeterControl";
import { type SnapGridMode } from "@/features/editor/midiRecordingUtils";
import {
  formatGrandStaffSplitLabel,
  GRAND_STAFF_SPLIT_PRESETS,
  isGrandStaffAutoSplitActive,
} from "@/features/editor/grandStaffRouting";
import {
  getStringModulatorPreset,
  STRING_MODULATOR_PRESETS,
} from "@/features/editor/violinCelloModulator";
import { formatMeasureRanges } from "@/features/editor/measureSelectionUtils";
import {
  type EditableNoteType,
  type PlaygroundClefMode,
  type XmlAccidentalType,
  type XmlArticulationType,
  type XmlNoteInfo,
  type XmlNoteTarget,
} from "@/features/editor/musicXmlEditor";
import { type MeasureStructureInfo, type NavigationMarkerType } from "@/features/editor/musicXmlStructure";
import {
  ACCIDENTAL_ITEMS,
  ARTICULATION_ITEMS,
} from "@/features/editor/NotationCommandPalette";
import {
  type NotationInspectorTab,
  type PaletteAccordionSection,
} from "@/features/editor/NotationMenuBar";
import { RepeatPaletteControl } from "@/features/editor/RepeatPaletteControl";
import { type NotationMidiController } from "@/features/editor/useNotationMidiController";
import { type KeyMode } from "@/lib/keySignature";
import { midiToNoteName } from "@/lib/utils";

const QUICK_KEY_PRESETS: Array<{ fifths: number; mode: KeyMode; label: string }> = [
  { fifths: 0, mode: "major", label: "C Major" },
  { fifths: 1, mode: "major", label: "G Major (1#)" },
  { fifths: 2, mode: "major", label: "D Major (2#)" },
  { fifths: 3, mode: "major", label: "A Major (3#)" },
  { fifths: 4, mode: "major", label: "E Major (4#)" },
  { fifths: -1, mode: "major", label: "F Major (1b)" },
  { fifths: -2, mode: "major", label: "Bb Major (2b)" },
  { fifths: -3, mode: "major", label: "Eb Major (3b)" },
  { fifths: -4, mode: "major", label: "Ab Major (4b)" },
  { fifths: 0, mode: "minor", label: "A Minor" },
];

const TIME_PRESETS = ["4/4", "3/4", "2/4", "6/8", "9/8", "12/8", "3/8", "2/2", "5/4", "7/8"];

const SIDEBAR_ITALIAN_TEMPO_MARKINGS: Array<{ label: string; bpm: number }> = [
  { label: "Largo", bpm: 50 },
  { label: "Adagio", bpm: 70 },
  { label: "Andante", bpm: 88 },
  { label: "Moderato", bpm: 108 },
  { label: "Allegro", bpm: 132 },
  { label: "Vivace", bpm: 156 },
  { label: "Presto", bpm: 184 },
];

const SIDEBAR_NUMERIC_TEMPO_SHORTCUTS: readonly number[] = [80, 100, 120];

export interface NotationInspectorSidebarProps {
  activeTab: NotationInspectorTab;
  onTabChange: (tab: NotationInspectorTab) => void;
  expandedAccordions: Set<PaletteAccordionSection>;
  onToggleAccordion: (section: PaletteAccordionSection) => void;
  width: number;
  onWidthChange: (width: number) => void;

  // Score context
  scoreTitle: string;
  measureCount: number;
  tempoBpm: number;
  timeSignature: string;
  clefMode: PlaygroundClefMode;
  keyFifths: number;
  keyMode: KeyMode;
  noteCount: number;
  hasPickup?: boolean;
  pickupBeats?: number;

  // Setup callbacks
  onApplyKeyChange?: (targetFifths: number, targetMode: KeyMode, action: KeyChangeAction) => void;
  onTimeSignatureChange?: (nextTimeSig: string) => void;
  onPickupChange?: (pickupBeats: number | null) => void;
  onClefModeChange?: (nextClef: PlaygroundClefMode) => void;

  // Editing / Selection context
  isPlaying: boolean;
  editMode: boolean;
  activeDuration: EditableNoteType;
  activeDotted: boolean;
  activeVoice: "1" | "2";
  selectedTarget: XmlNoteTarget | null;
  selectedMeasureNumber: number | null;
  selectedMeasures?: number[];
  noteInfo: XmlNoteInfo | null;
  chordSiblings: XmlNoteTarget[];
  onSelectTarget?: (target: XmlNoteTarget) => void;
  activeMeasureInfo: MeasureStructureInfo | null;
  popoverResetTick: number;
  pendingOverflow: PendingOverflowWarning | null;
  onDismissOverflow?: () => void;

  // Notation actions
  onSelectAccidental: (acc: XmlAccidentalType) => void;
  onToggleTie: () => void;
  onToggleSlur: () => void;
  onToggleArticulation: (art: XmlArticulationType) => void;
  onFlipStem: () => void;
  onSelectVoice: (voice: "1" | "2") => void;
  onTranspose: (semitones: number) => void;
  onAddMeasure: () => void;
  onDeleteMeasure: () => void;
  onClearSelectedMeasures?: () => void;
  onCopyMeasure?: () => void;
  onPasteMeasure?: () => void;
  canPasteMeasure?: boolean;
  onApplyMeasureMeter?: (payload: MeasureMeterChangePayload) => void;
  onToggleRepeatBarline?: (
    measureNumber: number,
    kind: "forward" | "backward" | "both",
    repeatCount: number,
  ) => void;
  onSetRepeatCount?: (measureNumber: number, repeatCount: number) => void;
  onSetVoltaEnding?: (
    measureNumber: number,
    action: "start_1" | "start_2" | "end_ending" | "clear_ending",
  ) => void;
  onToggleNavigationMarker?: (measureNumber: number, marker: NavigationMarkerType) => void;
  onOpenChordEditor?: () => void;
  onOpenLyricEditor?: () => void;
  onAddTempoMarking?: () => void;
  isChordEditorOpen?: boolean;
  isLyricEditorOpen?: boolean;
  hasMultiVoiceInSelection?: boolean;
  hasMultiVoiceInScore?: boolean;
  onMergeVoicesSelection?: () => void;
  onMergeVoicesScore?: () => void;

  // MIDI & Mic controller
  midiController: NotationMidiController;
  onTempoChange?: (nextBpm: number) => void;
  activeTempoExpression?: string | null;
  onApplyTempo?: (nextBpm: number, options?: { expression?: string | null }) => void;
}

export function NotationInspectorSidebar({
  activeTab,
  onTabChange,
  expandedAccordions,
  onToggleAccordion,
  width,
  onWidthChange,
  scoreTitle,
  measureCount,
  tempoBpm,
  timeSignature,
  clefMode,
  keyFifths,
  keyMode,
  noteCount,
  hasPickup = false,
  pickupBeats = 1,
  onApplyKeyChange,
  onTimeSignatureChange,
  onPickupChange,
  onClefModeChange,
  isPlaying,
  editMode,
  activeDuration,
  activeDotted,
  activeVoice,
  selectedTarget,
  selectedMeasureNumber,
  selectedMeasures = [],
  noteInfo,
  chordSiblings,
  onSelectTarget,
  activeMeasureInfo,
  popoverResetTick,
  pendingOverflow,
  onDismissOverflow,
  onSelectAccidental,
  onToggleTie,
  onToggleSlur,
  onToggleArticulation,
  onFlipStem,
  onSelectVoice,
  onTranspose,
  onAddMeasure,
  onDeleteMeasure,
  onClearSelectedMeasures,
  onCopyMeasure,
  onPasteMeasure,
  canPasteMeasure = false,
  onApplyMeasureMeter,
  onToggleRepeatBarline,
  onSetRepeatCount,
  onSetVoltaEnding,
  onToggleNavigationMarker,
  onOpenChordEditor,
  onOpenLyricEditor,
  onAddTempoMarking,
  isChordEditorOpen = false,
  isLyricEditorOpen = false,
  hasMultiVoiceInSelection = false,
  hasMultiVoiceInScore = false,
  onMergeVoicesSelection,
  onMergeVoicesScore,
  midiController,
  onTempoChange,
  activeTempoExpression = null,
  onApplyTempo,
}: NotationInspectorSidebarProps) {
  const sidebarRef = useRef<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [customPickupMode, setCustomPickupMode] = useState(false);
  const [customPickupInput, setCustomPickupInput] = useState(() =>
    String(pickupBeats > 0 ? Number(pickupBeats.toFixed(2)) : 2),
  );

  const handleResizeStart = useCallback(
    (ev: React.MouseEvent<HTMLDivElement>) => {
      ev.preventDefault();
      setDragging(true);
    },
    [],
  );

  useEffect(() => {
    if (!dragging) return;
    const onMove = (ev: MouseEvent) => {
      const rect = sidebarRef.current?.getBoundingClientRect();
      if (!rect) return;
      const next = Math.min(360, Math.max(180, Math.round(ev.clientX - rect.left)));
      onWidthChange(next);
    };
    const onUp = () => setDragging(false);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging, onWidthChange]);

  const hasSelection = Boolean(selectedTarget);
  const effectiveLocked = isPlaying || !editMode;
  const currentVoice = noteInfo?.voice === "2" ? "2" : noteInfo ? "1" : activeVoice;

  const chipBtn = (active: boolean, disabled = false) =>
    `inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
      disabled
        ? "cursor-not-allowed border-stone-200 bg-stone-100 text-stone-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-600"
        : active
          ? "border-violet-600 bg-violet-600 text-white font-semibold"
          : "border-stone-300 bg-white text-stone-800 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#E4E4F0] dark:hover:bg-white/10"
    }`;

  const renderAccordionHeader = (
    section: PaletteAccordionSection,
    title: string,
  ) => {
    const isOpen = expandedAccordions.has(section);
    return (
      <button
        type="button"
        data-testid={`palette-accordion-${section}`}
        aria-expanded={isOpen}
        onClick={() => onToggleAccordion(section)}
        className="flex w-full items-center justify-between px-2.5 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-stone-700 hover:bg-stone-100 dark:text-[#C4C4D4] dark:hover:bg-white/5"
      >
        <span>{title}</span>
        {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      </button>
    );
  };

  return (
    <aside
      ref={sidebarRef}
      data-testid="notation-inspector-sidebar"
      style={{ width: `${width}px` }}
      className="relative flex shrink-0 flex-col border-r border-stone-200 bg-stone-50/90 text-xs text-stone-800 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#E4E4F0] select-none"
    >
      {/* Top Tabs */}
      <div
        role="tablist"
        aria-label="Notation Inspector Tabs"
        className="grid grid-cols-3 border-b border-stone-200 bg-white dark:border-[#27273A] dark:bg-[#141422]"
      >
        {(
          [
            { id: "palettes", label: "Palettes" },
            { id: "setup", label: "Setup" },
            { id: "properties", label: "Properties" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-testid={`inspector-tab-${tab.id}`}
              aria-selected={active}
              onClick={() => onTabChange(tab.id)}
              className={`py-2 text-[11px] font-semibold border-b-2 transition-colors ${
                active
                  ? "border-violet-600 text-violet-700 bg-violet-50/50 dark:border-violet-400 dark:text-violet-200 dark:bg-violet-500/10"
                  : "border-transparent text-stone-600 hover:text-stone-900 dark:text-[#A1A1AA] dark:hover:text-white"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-stone-200 dark:divide-[#27273A]">
        {/* TAB 1: PALETTES */}
        {activeTab === "palettes" && (
          <div data-testid="inspector-panel-palettes" className="divide-y divide-stone-200 dark:divide-[#27273A]">
            {/* Key Signatures */}
            <div>
              {renderAccordionHeader("keys", "Key Signatures")}
              {expandedAccordions.has("keys") && (
                <div className="grid grid-cols-2 gap-1.5 px-2.5 pb-2.5">
                  {QUICK_KEY_PRESETS.map((preset) => {
                    const active = keyFifths === preset.fifths && keyMode === preset.mode;
                    return (
                      <button
                        key={`${preset.fifths}-${preset.mode}`}
                        type="button"
                        disabled={!onApplyKeyChange}
                        onClick={() => onApplyKeyChange?.(preset.fifths, preset.mode, "respell")}
                        className={chipBtn(active, !onApplyKeyChange)}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Time Signatures */}
            <div>
              {renderAccordionHeader("time", "Time Signatures")}
              {expandedAccordions.has("time") && (
                <div className="space-y-2 px-2.5 pb-2.5">
                  <div className="grid grid-cols-4 gap-1">
                    {TIME_PRESETS.map((meter) => {
                      const [bStr, btStr] = meter.split("/");
                      const beats = Number.parseInt(bStr, 10);
                      const beatType = Number.parseInt(btStr, 10);
                      const isCurrent =
                        activeMeasureInfo &&
                        activeMeasureInfo.timeBeats === beats &&
                        activeMeasureInfo.timeBeatType === beatType;
                      return (
                        <button
                          key={meter}
                          type="button"
                          disabled={effectiveLocked}
                          onClick={() => {
                            if (activeMeasureInfo && onApplyMeasureMeter) {
                              onApplyMeasureMeter({
                                measureNumber: activeMeasureInfo.measureNumber,
                                mode: "from_this_measure_onward",
                                beats,
                                beatType,
                                showMeterChange: true,
                              });
                            } else {
                              onTimeSignatureChange?.(meter);
                            }
                          }}
                          className={chipBtn(Boolean(isCurrent), effectiveLocked)}
                        >
                          {meter}
                        </button>
                      );
                    })}
                  </div>
                  {onApplyMeasureMeter && (
                    <div className="pt-1">
                      <MeasureMeterControl
                        measureInfo={activeMeasureInfo}
                        disabled={effectiveLocked}
                        popoverResetTick={popoverResetTick}
                        pendingOverflow={pendingOverflow}
                        onDismissOverflow={onDismissOverflow}
                        onApply={onApplyMeasureMeter}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Tempo Markings */}
            <div>
              {renderAccordionHeader("tempo", "Tempo Markings")}
              {expandedAccordions.has("tempo") && (
                <div className="space-y-2 px-2.5 pb-2.5">
                  <div className="grid grid-cols-2 gap-1">
                    {SIDEBAR_ITALIAN_TEMPO_MARKINGS.map((preset) => {
                      const isSelected =
                        activeTempoExpression?.toLowerCase() === preset.label.toLowerCase();
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          data-testid={`sidebar-tempo-${preset.label.toLowerCase()}`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            const clamped = clampTempoBpm(preset.bpm);
                            if (onApplyTempo) {
                              onApplyTempo(clamped, { expression: preset.label });
                            } else {
                              midiController.applyValidatedBpm(clamped);
                              onTempoChange?.(clamped);
                            }
                          }}
                          className={chipBtn(isSelected, false)}
                        >
                          {preset.label} ({preset.bpm})
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {SIDEBAR_NUMERIC_TEMPO_SHORTCUTS.map((bpm) => {
                      const isSelected = Math.round(tempoBpm) === bpm;
                      return (
                        <button
                          key={`num-${bpm}`}
                          type="button"
                          data-testid={`sidebar-tempo-bpm-${bpm}`}
                          aria-pressed={isSelected}
                          onClick={() => {
                            const clamped = clampTempoBpm(bpm);
                            if (onApplyTempo) {
                              onApplyTempo(clamped);
                            } else {
                              midiController.applyValidatedBpm(clamped);
                              onTempoChange?.(clamped);
                            }
                          }}
                          className={chipBtn(isSelected, false)}
                        >
                          ♩ = {bpm}
                        </button>
                      );
                    })}
                  </div>
                  {onAddTempoMarking && (
                    <button
                      type="button"
                      disabled={effectiveLocked || selectedMeasureNumber === null}
                      onClick={onAddTempoMarking}
                      className={`${chipBtn(false, effectiveLocked || selectedMeasureNumber === null)} w-full`}
                    >
                      Insert / Edit Measure Tempo Marking
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Repeats */}
            <div>
              {renderAccordionHeader("repeats", "Repeats & Barlines")}
              {expandedAccordions.has("repeats") && (
                <div className="space-y-2 px-2.5 pb-2.5">
                  {onToggleRepeatBarline && activeMeasureInfo && (
                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        disabled={effectiveLocked}
                        onClick={() =>
                          onToggleRepeatBarline(activeMeasureInfo.measureNumber, "forward", 2)
                        }
                        className={chipBtn(activeMeasureInfo.forwardRepeat, effectiveLocked)}
                      >
                        |: Start
                      </button>
                      <button
                        type="button"
                        disabled={effectiveLocked}
                        onClick={() =>
                          onToggleRepeatBarline(activeMeasureInfo.measureNumber, "backward", 2)
                        }
                        className={chipBtn(activeMeasureInfo.backwardRepeat, effectiveLocked)}
                      >
                        End :|
                      </button>
                      <button
                        type="button"
                        disabled={effectiveLocked}
                        onClick={() =>
                          onToggleRepeatBarline(activeMeasureInfo.measureNumber, "both", 2)
                        }
                        className={chipBtn(
                          activeMeasureInfo.forwardRepeat && activeMeasureInfo.backwardRepeat,
                          effectiveLocked,
                        )}
                      >
                        :| |:
                      </button>
                    </div>
                  )}
                  {onToggleRepeatBarline &&
                    onSetRepeatCount &&
                    onSetVoltaEnding &&
                    onToggleNavigationMarker && (
                      <RepeatPaletteControl
                        measureInfo={activeMeasureInfo}
                        disabled={effectiveLocked}
                        popoverResetTick={popoverResetTick}
                        onToggleRepeatBarline={onToggleRepeatBarline}
                        onSetRepeatCount={onSetRepeatCount}
                        onSetVoltaEnding={onSetVoltaEnding}
                        onToggleNavigationMarker={onToggleNavigationMarker}
                      />
                    )}
                </div>
              )}
            </div>

            {/* Articulations */}
            <div>
              {renderAccordionHeader("articulations", "Articulations & Slurs")}
              {expandedAccordions.has("articulations") && (
                <div className="space-y-2 px-2.5 pb-2.5">
                  <div className="grid grid-cols-4 gap-1">
                    {ARTICULATION_ITEMS.map((item) => {
                      const active = Boolean(noteInfo?.articulations.includes(item.id));
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={effectiveLocked || !hasSelection}
                          title={item.title}
                          onClick={() => onToggleArticulation(item.id)}
                          className={chipBtn(active, effectiveLocked || !hasSelection)}
                        >
                          {item.symbol}
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={effectiveLocked || !hasSelection}
                      onClick={onToggleTie}
                      className={chipBtn(Boolean(noteInfo?.hasTieStart), effectiveLocked || !hasSelection)}
                    >
                      ⌒ Tie (T)
                    </button>
                    <button
                      type="button"
                      disabled={effectiveLocked || !hasSelection}
                      onClick={onToggleSlur}
                      className={chipBtn(Boolean(noteInfo?.hasSlurStart), effectiveLocked || !hasSelection)}
                    >
                      ⌢ Slur (S)
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Octave Shifts */}
            <div>
              {renderAccordionHeader("octaves", "Pitch & Octave Shifts")}
              {expandedAccordions.has("octaves") && (
                <div className="grid grid-cols-2 gap-1.5 px-2.5 pb-2.5">
                  <button
                    type="button"
                    disabled={effectiveLocked || !hasSelection}
                    onClick={() => onTranspose(1)}
                    className={chipBtn(false, effectiveLocked || !hasSelection)}
                  >
                    <ArrowUp className="h-3 w-3" /> +1 St
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || !hasSelection}
                    onClick={() => onTranspose(-1)}
                    className={chipBtn(false, effectiveLocked || !hasSelection)}
                  >
                    <ArrowDown className="h-3 w-3" /> -1 St
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || !hasSelection}
                    onClick={() => onTranspose(12)}
                    className={chipBtn(false, effectiveLocked || !hasSelection)}
                  >
                    +8va (Oct Up)
                  </button>
                  <button
                    type="button"
                    disabled={effectiveLocked || !hasSelection}
                    onClick={() => onTranspose(-12)}
                    className={chipBtn(false, effectiveLocked || !hasSelection)}
                  >
                    -8va (Oct Down)
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: SETUP */}
        {activeTab === "setup" && (
          <div data-testid="inspector-panel-setup" className="space-y-4 p-3">
            {/* Score Structure Setup */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                <SlidersHorizontal className="h-3 w-3 text-violet-500" />
                Score Setup
              </div>

              {onApplyKeyChange && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-stone-700 dark:text-[#C4C4D4]">
                    Key Signature
                  </div>
                  <KeySignatureControl
                    fifths={keyFifths}
                    mode={keyMode}
                    noteCount={noteCount}
                    onApplyKeyChange={onApplyKeyChange}
                  />
                </div>
              )}

              {onTimeSignatureChange && (
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-stone-700 dark:text-[#C4C4D4]">
                    Time Signature
                  </span>
                  <select
                    aria-label="Playground time signature"
                    value={timeSignature}
                    onChange={(e) => onTimeSignatureChange(e.target.value)}
                    className="h-7 w-full rounded border border-stone-300 bg-white px-2 text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                  >
                    {(TIME_PRESETS.includes(timeSignature)
                      ? TIME_PRESETS
                      : [timeSignature, ...TIME_PRESETS]
                    ).map((ts) => (
                      <option key={ts} value={ts}>
                        {ts}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {onPickupChange && (
                <div
                  data-testid="playground-pickup-control"
                  className="space-y-1.5 rounded-lg border border-stone-200 bg-white p-2 dark:border-[#27273A] dark:bg-[#181825]"
                >
                  <label className="block space-y-1 text-[11px] font-medium text-stone-800 dark:text-[#E4E4F0]">
                    <span>Pickup Measure</span>
                    <select
                      aria-label="Playground pickup measure"
                      value={(() => {
                        if (customPickupMode) return "custom";
                        if (!hasPickup) return "none";
                        const b = Number(pickupBeats.toFixed(2));
                        if ([0.5, 1, 1.5, 2, 3].includes(b)) return String(b);
                        return "custom";
                      })()}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "none") {
                          setCustomPickupMode(false);
                          onPickupChange(null);
                        } else if (v === "custom") {
                          setCustomPickupMode(true);
                          if (hasPickup) {
                            setCustomPickupInput(String(Number(pickupBeats.toFixed(2))));
                          }
                        } else {
                          setCustomPickupMode(false);
                          const parsed = Number.parseFloat(v);
                          if (Number.isFinite(parsed) && parsed > 0) {
                            onPickupChange(parsed);
                          }
                        }
                      }}
                      className="h-7 w-full rounded border border-stone-300 bg-white px-2 text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#F5F3FF]"
                    >
                      <option value="none">None</option>
                      <option value="0.5">1/2 beat</option>
                      <option value="1">1 beat</option>
                      <option value="1.5">1.5 beats</option>
                      <option value="2">2 beats</option>
                      <option value="3">3 beats</option>
                      <option value="custom">Custom...</option>
                    </select>
                  </label>
                  {(customPickupMode ||
                    (hasPickup && ![0.5, 1, 1.5, 2, 3].includes(Number(pickupBeats.toFixed(2))))) && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0.25}
                        max={12}
                        step={0.25}
                        aria-label="Custom pickup beats"
                        data-testid="playground-pickup-custom-input"
                        value={customPickupInput}
                        onChange={(e) => setCustomPickupInput(e.target.value)}
                        className="h-7 w-full rounded border border-stone-300 bg-white px-1.5 font-mono text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#F5F3FF]"
                      />
                      <button
                        type="button"
                        data-testid="playground-pickup-custom-apply"
                        onClick={() => {
                          const val = Number.parseFloat(customPickupInput);
                          if (Number.isFinite(val) && val > 0) {
                            onPickupChange(val);
                          }
                        }}
                        className="h-7 shrink-0 rounded border border-violet-500 bg-violet-600 px-2 text-[11px] font-medium text-white hover:bg-violet-700"
                      >
                        Set
                      </button>
                    </div>
                  )}
                </div>
              )}

              {onClefModeChange && (
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-stone-700 dark:text-[#C4C4D4]">
                    Staff Layout
                  </span>
                  <select
                    aria-label="Playground clef layout"
                    value={clefMode}
                    onChange={(e) => onClefModeChange(e.target.value as PlaygroundClefMode)}
                    className="h-7 w-full rounded border border-stone-300 bg-white px-2 text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                  >
                    <option value="grand">Grand Staff (Treble + Bass)</option>
                    <option value="treble">Treble Clef</option>
                    <option value="bass">Bass Clef</option>
                  </select>
                </label>
              )}
            </div>

            {/* MIDI & Mic Input Setup */}
            <div className="space-y-2 border-t border-stone-200 pt-3 dark:border-[#27273A]">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                <Piano className="h-3 w-3 text-violet-500" />
                MIDI, Step Input &amp; Mic
              </div>

              <div className="flex flex-wrap gap-1.5">
                {midiController.webMidi.status === "connected" ? (
                  <>
                    <span
                      data-testid="notation-midi-connected-pill"
                      className="inline-flex w-full items-center gap-1.5 rounded border border-emerald-400/50 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-300"
                    >
                      <Keyboard className="h-3.5 w-3.5" />
                      {midiController.activeDeviceName || "MIDI Connected"}
                    </span>
                    <button
                      type="button"
                      onClick={midiController.disconnectMidi}
                      className={`${chipBtn(false, false)} w-full`}
                    >
                      Disconnect MIDI
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="notation-connect-midi-btn"
                    onClick={() => void midiController.webMidi.connect()}
                    disabled={!midiController.webMidi.isSupported}
                    title={
                      midiController.webMidi.isSupported
                        ? "Connect external MIDI keyboard (Web MIDI)"
                        : "Web MIDI is unavailable in this browser"
                    }
                    className="inline-flex w-full items-center justify-center gap-1.5 h-7 rounded border border-violet-400/50 bg-violet-50 px-2.5 text-[11px] font-semibold text-violet-900 hover:bg-violet-100 disabled:opacity-50 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-200 dark:hover:bg-violet-500/25"
                  >
                    <Piano className="h-3.5 w-3.5" />
                    Connect MIDI
                  </button>
                )}

                <button
                  type="button"
                  data-testid="notation-mic-input-btn"
                  aria-pressed={midiController.micActive}
                  onClick={() => {
                    if (midiController.micActive) {
                      midiController.stopMicInput(false);
                    } else {
                      void midiController.startMicInput();
                    }
                  }}
                  className={`inline-flex w-full items-center justify-center gap-1.5 h-7 rounded border px-2.5 text-[11px] font-semibold transition-colors ${
                    midiController.micActive
                      ? "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-700"
                      : "border-sky-400/50 bg-sky-50 text-sky-900 hover:bg-sky-100 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200 dark:hover:bg-sky-500/25"
                  }`}
                >
                  {midiController.micActive ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  {midiController.micActive ? "Stop Mic" : "Mic / Violin Input"}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="notation-step-input-btn"
                  aria-pressed={midiController.stepInputEnabled}
                  onClick={midiController.toggleStepInput}
                  className={chipBtn(midiController.stepInputEnabled, false)}
                >
                  Step Input: {midiController.stepInputEnabled ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  data-testid="notation-auto-duration-btn"
                  aria-label="Auto Duration"
                  aria-pressed={midiController.effectiveAutoDuration}
                  onClick={midiController.toggleAutoDuration}
                  className={chipBtn(midiController.effectiveAutoDuration, false)}
                >
                  <Timer className="h-3 w-3" />
                  Auto Duration
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  aria-pressed={midiController.monitorEnabled}
                  onClick={midiController.toggleMonitor}
                  className={chipBtn(midiController.monitorEnabled, false)}
                >
                  {midiController.monitorEnabled ? (
                    <Volume2 className="h-3 w-3" />
                  ) : (
                    <VolumeX className="h-3 w-3" />
                  )}
                  Monitor
                </button>

                {midiController.isRecording ? (
                  <button
                    type="button"
                    data-testid="notation-stop-record-btn"
                    onClick={() => midiController.stopRecordingInternal(true)}
                    className="inline-flex items-center justify-center gap-1 h-7 rounded border border-red-500 bg-red-600 px-2 text-[11px] font-semibold text-white hover:bg-red-700"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    {midiController.countingIn ? "Cancel" : "Stop"}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="notation-record-midi-btn"
                    onClick={midiController.startLiveRecording}
                    className="inline-flex items-center justify-center gap-1 h-7 rounded border border-rose-400/60 bg-rose-50 px-2 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200 dark:hover:bg-rose-500/25"
                  >
                    <Circle className="h-2.5 w-2.5 fill-current" />
                    Record MIDI
                  </button>
                )}
              </div>

              {/* Live Violin / String & Harmony Modulator */}
              <div
                data-testid="violin-modulator-panel"
                className="space-y-2 rounded-lg border border-stone-200 bg-stone-50/90 p-2 dark:border-[#27273A] dark:bg-[#09090F]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-600 dark:text-[#A1A1AA]">
                    Live Violin / String Modulator
                  </span>
                  {midiController.stringModulatorPreset !== "violin_natural" && (
                    <button
                      type="button"
                      data-testid="modulator-reset-btn"
                      onClick={midiController.resetStringModulator}
                      className="rounded border border-stone-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#E4E4F0] dark:hover:bg-white/10"
                    >
                      Bypass / Reset to Violin
                    </button>
                  )}
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-medium text-stone-500 dark:text-[#8E8EA8]">
                    Solo Voicings (Wet Only)
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    {STRING_MODULATOR_PRESETS.filter((p) => p.category === "solo").map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`modulator-preset-${preset.id}`}
                        aria-pressed={midiController.stringModulatorPreset === preset.id}
                        onClick={() => midiController.setStringModulatorPreset(preset.id)}
                        className={chipBtn(
                          midiController.stringModulatorPreset === preset.id,
                          false,
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] font-medium text-stone-500 dark:text-[#8E8EA8]">
                    Live String Harmony Duets
                  </div>
                  <div className="grid grid-cols-1 gap-1">
                    {STRING_MODULATOR_PRESETS.filter((p) => p.category === "duet").map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        data-testid={`modulator-preset-${preset.id}`}
                        aria-pressed={midiController.stringModulatorPreset === preset.id}
                        onClick={() => midiController.setStringModulatorPreset(preset.id)}
                        className={`${chipBtn(
                          midiController.stringModulatorPreset === preset.id,
                          false,
                        )} justify-start`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {getStringModulatorPreset(midiController.stringModulatorPreset).category ===
                  "duet" && (
                  <label className="block space-y-1 pt-0.5">
                    <div className="flex items-center justify-between text-[10px] text-stone-600 dark:text-[#A1A1AA]">
                      <span>Harmony Blend</span>
                      <span className="font-mono font-semibold text-stone-900 dark:text-[#F5F3FF]">
                        {Math.round((1 - midiController.harmonyBlend) * 100)}% Violin /{" "}
                        {Math.round(midiController.harmonyBlend * 100)}% Companion
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Harmony blend"
                      data-testid="modulator-harmony-blend"
                      min={0}
                      max={100}
                      step={1}
                      value={Math.round(midiController.harmonyBlend * 100)}
                      onChange={(e) =>
                        midiController.setHarmonyBlend(Number(e.target.value) / 100)
                      }
                      className="w-full accent-violet-600 cursor-pointer"
                    />
                  </label>
                )}
              </div>

              {midiController.clefMode === "grand" ? (
                <div className="space-y-1.5">
                  <label className="block space-y-1">
                    <span className="text-[11px] text-stone-600 dark:text-[#A1A1AA]">
                      Active Input Staff
                    </span>
                    <select
                      aria-label="Step input target staff"
                      value={midiController.targetStaff}
                      onChange={(e) => midiController.setTargetStaff(e.target.value === "2" ? 2 : 1)}
                      className="h-7 w-full rounded border border-stone-300 bg-white px-2 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                    >
                      <option value={1}>Staff 1 (Treble)</option>
                      <option value={2}>Staff 2 (Bass)</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-[11px] text-stone-700 dark:text-[#C4C4D4]">
                    <input
                      type="checkbox"
                      aria-label="Lock recording to selected staff"
                      data-testid="midi-single-staff-lock"
                      checked={midiController.singleStaffLock}
                      onChange={(e) => midiController.setSingleStaffLock(e.target.checked)}
                      className="rounded border-stone-300 accent-violet-600"
                    />
                    <span>Lock recording to selected staff</span>
                  </label>
                  <div
                    data-testid="grand-staff-split-status"
                    className="rounded border border-stone-200 bg-stone-50 px-2 py-1.5 text-[11px] text-stone-700 dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#C4C4D4]"
                  >
                    {isGrandStaffAutoSplitActive({
                      clefMode: midiController.clefMode,
                      lockRecordingToSelectedStaff: midiController.singleStaffLock,
                    }) ? (
                      <div className="space-y-1">
                        <div className="font-medium text-stone-800 dark:text-[#E4E4F0]">
                          Split: {formatGrandStaffSplitLabel(midiController.splitPointMidi)}
                        </div>
                        <select
                          aria-label="Grand staff split point"
                          data-testid="grand-staff-split-select"
                          value={midiController.splitPointMidi}
                          onChange={(e) => midiController.setSplitPointMidi(Number(e.target.value))}
                          className="h-6 w-full rounded border border-stone-300 bg-white px-1.5 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                        >
                          {GRAND_STAFF_SPLIT_PRESETS.map((preset) => (
                            <option key={preset.midi} value={preset.midi}>
                              {preset.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="text-stone-500 dark:text-[#A1A1AA]">
                        Auto-split inactive (locked to Staff {midiController.targetStaff})
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  data-testid="grand-staff-split-status"
                  className="text-[11px] text-stone-500 dark:text-[#A1A1AA]"
                >
                  Auto-split inactive (single-staff layout)
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5 items-end">
                <label className="space-y-1">
                  <span className="text-[11px] text-stone-600 dark:text-[#A1A1AA]">Grid</span>
                  <select
                    aria-label="Quantize grid"
                    value={midiController.snapMode}
                    onChange={(e) => midiController.setSnapMode(e.target.value as SnapGridMode)}
                    className="h-7 w-full rounded border border-stone-300 bg-white px-1.5 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                  >
                    <option value="1/16">1/16</option>
                    <option value="1/8">1/8</option>
                    <option value="off">Free</option>
                  </select>
                </label>

                {midiController.hasMetronomeControls && (
                  <label className="flex h-7 items-center justify-center gap-1.5 rounded border border-stone-200 bg-white px-2 text-[11px] dark:border-[#27273A] dark:bg-[#181825]">
                    <input
                      type="checkbox"
                      checked={midiController.countInEnabled}
                      onChange={(e) => midiController.setCountInEnabled(e.target.checked)}
                    />
                    Count-in
                  </label>
                )}
              </div>

              <button
                type="button"
                data-testid="notation-auto-slurs-ties-btn"
                aria-label="Toggle automatic slurs and ties for MIDI recording"
                aria-pressed={midiController.autoSlursTies}
                onClick={midiController.toggleAutoSlursTies}
                className={`${chipBtn(midiController.autoSlursTies, false)} w-full`}
              >
                Auto Slurs/Ties: {midiController.autoSlursTies ? "ON" : "OFF"}
              </button>
            </div>
          </div>
        )}

        {/* TAB 3: PROPERTIES */}
        {activeTab === "properties" && (
          <div data-testid="inspector-panel-properties" className="space-y-3 p-3">
            {/* Selected Note / Chord Inspector */}
            {selectedTarget && noteInfo ? (
              <div className="space-y-2.5">
                <div className="rounded-lg border border-violet-300/70 bg-violet-50/70 p-2.5 dark:border-violet-500/30 dark:bg-violet-500/10">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-violet-700 dark:text-violet-300">
                      Selected Note
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-stone-900 dark:text-white">
                      m.{selectedTarget.measureNumber} • V{currentVoice}
                    </span>
                  </div>
                  <div className="mt-1 text-sm font-bold text-stone-950 dark:text-white">
                    {selectedTarget.pitchMidi !== null
                      ? midiToNoteName(selectedTarget.pitchMidi, keyFifths)
                      : "Rest"}{" "}
                    <span className="text-xs font-medium text-stone-600 dark:text-[#C4C4D4]">
                      ({noteInfo.durationType}
                      {noteInfo.dotted ? "." : ""})
                    </span>
                  </div>
                </div>

                {chordSiblings.length > 1 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                      Stacked Chord Tones ({chordSiblings.length})
                    </div>
                    <div className="space-y-1">
                      {[...chordSiblings]
                        .sort((a, b) => (b.pitchMidi ?? 0) - (a.pitchMidi ?? 0))
                        .map((sib) => {
                          const isCurrent =
                            sib.measureNumber === selectedTarget.measureNumber &&
                            sib.noteIndex === selectedTarget.noteIndex &&
                            sib.pitchMidi === selectedTarget.pitchMidi;
                          return (
                            <button
                              key={`${sib.measureNumber}-${sib.noteIndex ?? sib.pitchMidi ?? "rest"}`}
                              type="button"
                              onClick={() => onSelectTarget?.(sib)}
                              className={`${chipBtn(isCurrent, false)} w-full justify-between`}
                            >
                              <span>
                                {sib.pitchMidi !== null
                                  ? midiToNoteName(sib.pitchMidi, keyFifths)
                                  : "Rest"}
                              </span>
                              <span className="text-[10px] opacity-75">
                                {isCurrent ? "Active" : "Select"}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                    Note Properties
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {ACCIDENTAL_ITEMS.map((item) => (
                      <button
                        key={item.acc}
                        type="button"
                        disabled={effectiveLocked}
                        title={item.label}
                        onClick={() => onSelectAccidental(item.acc)}
                        className={chipBtn(noteInfo.accidental === item.acc, effectiveLocked)}
                      >
                        {item.symbol}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      onClick={onToggleTie}
                      className={chipBtn(Boolean(noteInfo.hasTieStart), effectiveLocked)}
                    >
                      Tie
                    </button>
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      onClick={onToggleSlur}
                      className={chipBtn(Boolean(noteInfo.hasSlurStart), effectiveLocked)}
                    >
                      Slur
                    </button>
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      onClick={onFlipStem}
                      className={chipBtn(false, effectiveLocked)}
                    >
                      <FlipVertical2 className="h-3 w-3" /> Stem
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      onClick={() => onSelectVoice("1")}
                      className={chipBtn(currentVoice === "1", effectiveLocked)}
                    >
                      Voice 1
                    </button>
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      onClick={() => onSelectVoice("2")}
                      className={chipBtn(currentVoice === "2", effectiveLocked)}
                    >
                      Voice 2
                    </button>
                  </div>
                </div>
              </div>
            ) : selectedMeasures.length > 1 ? (
              <div
                data-testid="inspector-multi-measure-card"
                className="rounded-lg border border-violet-300/70 bg-violet-50/70 p-2.5 space-y-1 dark:border-violet-500/30 dark:bg-violet-500/10"
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-violet-700 dark:text-violet-300">
                  Selected Measures
                </div>
                <div className="text-sm font-bold text-stone-950 dark:text-white">
                  Measures {formatMeasureRanges(selectedMeasures)} ({selectedMeasures.length} bars)
                </div>
                <div className="text-[11px] text-stone-600 dark:text-[#C4C4D4]">
                  Delete/Backspace to clear contents • Ctrl/Cmd+Delete or - Bar to remove
                </div>
              </div>
            ) : selectedMeasureNumber !== null ? (
              <div className="rounded-lg border border-stone-300 bg-white p-2.5 dark:border-[#27273A] dark:bg-[#181825]">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                  Selected Measure
                </div>
                <div className="mt-0.5 text-sm font-bold text-stone-950 dark:text-white">
                  {selectedMeasureNumber === 0 ? "Measure 0 (Pickup)" : `Measure ${selectedMeasureNumber}`}
                </div>
                {activeMeasureInfo && (
                  <div className="mt-1 text-[11px] text-stone-600 dark:text-[#A1A1AA]">
                    Meter: {activeMeasureInfo.timeBeats}/{activeMeasureInfo.timeBeatType}
                    {activeMeasureInfo.forwardRepeat ? " • Repeat Start" : ""}
                    {activeMeasureInfo.backwardRepeat ? " • Repeat End" : ""}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-stone-200 bg-white p-2.5 space-y-1.5 dark:border-[#27273A] dark:bg-[#181825]">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                  <Sparkles className="h-3 w-3 text-violet-500" />
                  Score Summary
                </div>
                <div className="text-xs font-semibold text-stone-900 dark:text-white truncate">
                  {scoreTitle || "Untitled Score"}
                </div>
                <div className="text-[11px] text-stone-600 dark:text-[#A1A1AA]">
                  {measureCount} measure{measureCount === 1 ? "" : "s"} • {timeSignature} • {tempoBpm} BPM • {clefMode}
                </div>
                <div className="text-[11px] text-stone-500 dark:text-[#8E8EA8]">
                  Active duration: {activeDuration}
                  {activeDotted ? "." : ""} (V{activeVoice})
                </div>
              </div>
            )}

            {(hasMultiVoiceInSelection || hasMultiVoiceInScore) &&
              (onMergeVoicesSelection || onMergeVoicesScore) && (
                <div
                  data-testid="inspector-merge-voices-card"
                  className="rounded-lg border border-stone-300 bg-white p-2.5 space-y-1.5 dark:border-[#27273A] dark:bg-[#181825]"
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                    Voice Consolidation
                  </div>
                  <div className="text-[11px] text-stone-600 dark:text-[#A1A1AA]">
                    Flatten non-overlapping Voice 2+ notes into Voice 1 while keeping true polyphony.
                  </div>
                  <div className="flex flex-col gap-1">
                    {onMergeVoicesSelection && hasMultiVoiceInSelection && (
                      <button
                        type="button"
                        data-testid="inspector-merge-voices-selection-btn"
                        disabled={effectiveLocked}
                        onClick={onMergeVoicesSelection}
                        className={chipBtn(false, effectiveLocked)}
                      >
                        Merge Voices (Flatten to V1)
                      </button>
                    )}
                    {onMergeVoicesScore && hasMultiVoiceInScore && (
                      <button
                        type="button"
                        data-testid="inspector-merge-voices-score-btn"
                        disabled={effectiveLocked}
                        onClick={onMergeVoicesScore}
                        className={chipBtn(false, effectiveLocked)}
                      >
                        Flatten All Measures to V1
                      </button>
                    )}
                  </div>
                </div>
              )}

            {/* Pitch, Measure & Text Actions */}
            <div className="space-y-2 border-t border-stone-200 pt-2.5 dark:border-[#27273A]">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
                Pitch &amp; Measures
              </div>

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={effectiveLocked || !hasSelection}
                  aria-label="Pitch up"
                  onClick={() => onTranspose(1)}
                  className={chipBtn(false, effectiveLocked || !hasSelection)}
                >
                  <ArrowUp className="h-3 w-3" /> Pitch up
                </button>
                <button
                  type="button"
                  disabled={effectiveLocked || !hasSelection}
                  aria-label="Pitch down"
                  onClick={() => onTranspose(-1)}
                  className={chipBtn(false, effectiveLocked || !hasSelection)}
                >
                  <ArrowDown className="h-3 w-3" /> Pitch down
                </button>
                <button
                  type="button"
                  disabled={effectiveLocked || !hasSelection}
                  aria-label="Octave up"
                  onClick={() => onTranspose(12)}
                  className={chipBtn(false, effectiveLocked || !hasSelection)}
                >
                  +8va
                </button>
                <button
                  type="button"
                  disabled={effectiveLocked || !hasSelection}
                  aria-label="Octave down"
                  onClick={() => onTranspose(-12)}
                  className={chipBtn(false, effectiveLocked || !hasSelection)}
                >
                  -8va
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={effectiveLocked}
                  aria-label="Add measure"
                  title="Insert empty measure"
                  onClick={onAddMeasure}
                  className={chipBtn(false, effectiveLocked)}
                >
                  <Plus className="h-3 w-3" /> Bar
                </button>
                <button
                  type="button"
                  disabled={
                    effectiveLocked ||
                    (!hasSelection && selectedMeasureNumber === null && selectedMeasures.length === 0)
                  }
                  aria-label="Delete measure"
                  title={
                    selectedMeasures.length > 1
                      ? `Remove ${selectedMeasures.length} selected measures (Ctrl/Cmd+Delete)`
                      : "Delete selected measure (Ctrl/Cmd+Delete / Backspace)"
                  }
                  onClick={onDeleteMeasure}
                  className={`inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                    effectiveLocked ||
                    (!hasSelection && selectedMeasureNumber === null && selectedMeasures.length === 0)
                      ? "cursor-not-allowed border-stone-200 bg-stone-100 text-stone-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-600"
                      : "border-red-300 bg-white text-red-800 hover:bg-red-50 dark:border-red-500/35 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/25"
                  }`}
                >
                  <Trash2 className="h-3 w-3" />{" "}
                  {selectedMeasures.length > 1 ? `Bar (${selectedMeasures.length})` : "Bar"}
                </button>
              </div>

              {onClearSelectedMeasures && (
                <button
                  type="button"
                  data-testid="inspector-clear-measures-btn"
                  disabled={
                    effectiveLocked ||
                    (!hasSelection && selectedMeasureNumber === null && selectedMeasures.length === 0)
                  }
                  aria-label="Clear selected measures"
                  title="Replace contents with whole-measure rests while preserving signatures and tempo"
                  onClick={onClearSelectedMeasures}
                  className={`${chipBtn(
                    false,
                    effectiveLocked ||
                      (!hasSelection && selectedMeasureNumber === null && selectedMeasures.length === 0),
                  )} w-full`}
                >
                  Clear Selected {selectedMeasures.length > 1 ? `(${selectedMeasures.length} bars)` : "Bar"}
                </button>
              )}

              {(onCopyMeasure || onPasteMeasure) && (
                <div className="grid grid-cols-2 gap-1.5">
                  {onCopyMeasure && (
                    <button
                      type="button"
                      disabled={selectedMeasureNumber === null && !hasSelection}
                      onClick={onCopyMeasure}
                      className={chipBtn(false, selectedMeasureNumber === null && !hasSelection)}
                    >
                      <Copy className="h-3 w-3" /> Copy Bar
                    </button>
                  )}
                  {onPasteMeasure && (
                    <button
                      type="button"
                      disabled={effectiveLocked || !canPasteMeasure || (selectedMeasureNumber === null && !hasSelection)}
                      onClick={onPasteMeasure}
                      className={chipBtn(
                        false,
                        effectiveLocked || !canPasteMeasure || (selectedMeasureNumber === null && !hasSelection),
                      )}
                    >
                      Paste Bar
                    </button>
                  )}
                </div>
              )}

              {(onOpenChordEditor || onOpenLyricEditor) && (
                <div className="grid grid-cols-2 gap-1.5">
                  {onOpenChordEditor && (
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      data-testid="palette-chord-btn"
                      aria-label="Chord (Ctrl+K)"
                      aria-pressed={isChordEditorOpen}
                      title="Add or edit chord symbol (Ctrl+K / Cmd+K)"
                      onClick={onOpenChordEditor}
                      className={chipBtn(isChordEditorOpen, effectiveLocked)}
                    >
                      <Music2 className="h-3 w-3" /> Chord
                    </button>
                  )}
                  {onOpenLyricEditor && (
                    <button
                      type="button"
                      disabled={effectiveLocked}
                      data-testid="palette-lyrics-btn"
                      aria-label="Lyrics (Ctrl+L)"
                      aria-pressed={isLyricEditorOpen}
                      title="Add or edit inline lyrics (Ctrl+L / Cmd+L)"
                      onClick={onOpenLyricEditor}
                      className={chipBtn(isLyricEditorOpen, effectiveLocked)}
                    >
                      <MessageSquareText className="h-3 w-3" /> Lyrics
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Right-edge Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize inspector sidebar"
        onMouseDown={handleResizeStart}
        className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-violet-500/40 active:bg-violet-600/60"
      />
    </aside>
  );
}
