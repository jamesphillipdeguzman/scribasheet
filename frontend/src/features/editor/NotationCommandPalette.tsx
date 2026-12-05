import { useRef, useState, type RefObject } from "react";
import {
  FlipVertical2,
  HelpCircle,
  Pause,
  Pencil,
  Play,
  Radio,
  Redo2,
  Square,
  Undo2,
} from "lucide-react";
import { clampTempoBpm, MAX_TEMPO_BPM, MIN_TEMPO_BPM } from "@/features/editor/autoDurationUtils";
import { formatMeasureRanges } from "@/features/editor/measureSelectionUtils";
import {
  type EditableNoteType,
  type XmlAccidentalType,
  type XmlArticulationType,
  type XmlNoteInfo,
  type XmlNoteTarget,
} from "@/features/editor/musicXmlEditor";
import { type NotationMidiController } from "@/features/editor/useNotationMidiController";
import { midiToNoteName } from "@/lib/utils";

export const DURATION_PALETTE_ITEMS: Array<{
  type: EditableNoteType;
  label: string;
  glyph: string;
  shortcut: string;
}> = [
  { type: "64th", label: "64th", glyph: "1/64", shortcut: "1" },
  { type: "32nd", label: "32nd", glyph: "1/32", shortcut: "2" },
  { type: "16th", label: "16th", glyph: "♬", shortcut: "3" },
  { type: "eighth", label: "Eighth", glyph: "♪", shortcut: "4" },
  { type: "quarter", label: "Quarter", glyph: "♩", shortcut: "5" },
  { type: "half", label: "Half", glyph: "𝅗𝅥", shortcut: "6" },
  { type: "whole", label: "Whole", glyph: "𝅝", shortcut: "7" },
  { type: "breve", label: "Breve", glyph: "𝅜", shortcut: "8" },
  { type: "long", label: "Longa", glyph: "𝅛", shortcut: "9" },
];

export const ACCIDENTAL_ITEMS: Array<{
  acc: XmlAccidentalType;
  symbol: string;
  label: string;
}> = [
  { acc: "flat-flat", symbol: "𝄫", label: "Set accidental flat-flat" },
  { acc: "flat", symbol: "♭", label: "Set accidental flat" },
  { acc: "natural", symbol: "♮", label: "Set accidental natural" },
  { acc: "sharp", symbol: "♯", label: "Set accidental sharp" },
  { acc: "double-sharp", symbol: "𝄪", label: "Set accidental double-sharp" },
];

export const ARTICULATION_ITEMS: Array<{
  id: XmlArticulationType;
  symbol: string;
  label: string;
  title: string;
}> = [
  { id: "marcato", symbol: "^", label: "Marcato articulation", title: "Marcato (^)" },
  { id: "accent", symbol: ">", label: "Accent articulation", title: "Accent (>)" },
  { id: "tenuto", symbol: "–", label: "Tenuto articulation", title: "Tenuto (-)" },
  {
    id: "staccato",
    symbol: "•",
    label: "Staccato articulation",
    title: "Staccato (.) — articulation, separate from augmentation dot",
  },
];

export interface NotationCommandPaletteProps {
  isPlaying: boolean;
  noteInputMode: boolean;
  onToggleNoteInputMode: () => void;
  restInputMode?: boolean;
  autoDurationEnabled?: boolean;
  activeTupletActual?: number | null;
  activeDuration: EditableNoteType;
  activeDotted: boolean;
  activeVoice: "1" | "2";
  keyFifths?: number;
  selectedTarget: XmlNoteTarget | null;
  selectedMeasureNumber?: number | null;
  selectedMeasures?: number[];
  noteInfo: XmlNoteInfo | null;
  statusMessage?: string | null;
  hideInlineMetaControls?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onSelectDuration: (dur: EditableNoteType) => void;
  onToggleDot: () => void;
  onToggleRest: () => void;
  onSelectAccidental: (acc: XmlAccidentalType) => void;
  onToggleTie: () => void;
  onToggleSlur: () => void;
  onToggleArticulation: (art: XmlArticulationType) => void;
  onToggleTriplet: () => void;
  onFlipStem: () => void;
  onSelectVoice: (voice: "1" | "2") => void;
  midiController?: NotationMidiController;
  onTogglePlay?: () => void;
  onStopPlay?: () => void;
  metronomePopoverOpen?: boolean;
  onToggleMetronomePopover?: () => void;
  metronomeButtonRef?: RefObject<HTMLButtonElement>;
}

export function formatNotationSelectionReadout(params: {
  selectedTarget: XmlNoteTarget | null;
  selectedMeasureNumber?: number | null;
  selectedMeasures?: number[];
  currentDuration: EditableNoteType;
  currentDotted: boolean;
  keyFifths?: number;
}): string {
  const {
    selectedTarget,
    selectedMeasureNumber = null,
    selectedMeasures = [],
    currentDuration,
    currentDotted,
    keyFifths = 0,
  } = params;
  const durLabel =
    currentDuration === "16th" || currentDuration === "32nd" || currentDuration === "64th"
      ? currentDuration
      : currentDuration.charAt(0).toUpperCase() + currentDuration.slice(1);
  if (selectedTarget) {
    return `Selected: ${selectedTarget.pitchMidi !== null ? midiToNoteName(selectedTarget.pitchMidi, keyFifths) : "Rest"} (${durLabel}${currentDotted ? "." : ""}) • ${selectedTarget.measureNumber === 0 ? "Pickup (m.0)" : `m.${selectedTarget.measureNumber}`}`;
  }
  if (selectedMeasures.length > 1) {
    return `Selected: Measures ${formatMeasureRanges(selectedMeasures)} (${selectedMeasures.length} bars) • Del: Clear | Ctrl+Del / -Bar: Remove`;
  }
  const singleMeasure =
    selectedMeasures.length === 1 ? selectedMeasures[0] : selectedMeasureNumber;
  if (singleMeasure !== null && singleMeasure !== undefined) {
    return `Selected: ${singleMeasure === 0 ? "Measure 0 (Pickup)" : `Measure ${singleMeasure}`} (Press Delete/Backspace to remove)`;
  }
  return "Click a notehead to edit";
}

export function NotationShortcutsReference({
  activeTupletActual = null,
}: {
  activeTupletActual?: number | null;
}) {
  return (
    <div
      data-testid="notation-shortcuts-popover"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 rounded-lg border border-stone-300 bg-white p-3 text-[11px] text-stone-700 dark:border-[#27273A] dark:bg-[#0D0D16] dark:text-[#C4C4D4]"
    >
      <div className="space-y-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
          Note Durations (1–9)
        </div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">1</kbd> 64th &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">2</kbd> 32nd &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">3</kbd> 16th</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">4</kbd> Eighth &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">5</kbd> Quarter &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">6</kbd> Half</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">7</kbd> Whole &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">8</kbd> Breve &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">9</kbd> Longa</div>
      </div>

      <div className="space-y-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
          Rest, Dot, Tie &amp; Scaling
        </div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">0</kbd> Rest Mode / Convert Note to Rest</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">.</kbd> Toggle Augmentation Dot</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">T</kbd> / <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">+</kbd> Tie Same Pitch / Add Tied Continuation</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">W</kbd> Double Duration &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Q</kbd> Halve Duration</div>
      </div>

      <div className="space-y-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-stone-500 dark:text-[#A1A1AA]">
          Tuplets &amp; Editor Modes
        </div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl/Cmd+3</kbd> Triplet (3:2) &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl/Cmd+2..9</kbd> Tuplets</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">N</kbd> Note Input &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">A–G</kbd> Pitch &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Shift+A–G</kbd> Chord Tone</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Del</kbd> / <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Backspace</kbd> Delete Note or Measure &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Esc</kbd> Exit</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">S</kbd> Slur &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">X</kbd> Stem &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">↑/↓</kbd> Pitch &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl/Cmd+↑/↓</kbd> Octave &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl+Z/Y</kbd> Undo/Redo</div>
        <div><kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl/Cmd+K</kbd> Chord Symbol &nbsp; <kbd className="rounded bg-stone-200 px-1 dark:bg-white/10">Ctrl/Cmd+L</kbd> Lyrics (<kbd>-</kbd> Syl, <kbd>Space</kbd> Word, <kbd>_</kbd> Melisma)</div>
        {activeTupletActual && (
          <div className="text-violet-700 dark:text-violet-300 font-medium">
            Active Tuplet Input: {activeTupletActual}-tuplet
          </div>
        )}
      </div>
    </div>
  );
}

export function NotationCommandPalette({
  isPlaying,
  noteInputMode,
  onToggleNoteInputMode,
  restInputMode = false,
  autoDurationEnabled = false,
  activeTupletActual = null,
  activeDuration,
  activeDotted,
  activeVoice,
  keyFifths = 0,
  selectedTarget,
  selectedMeasureNumber = null,
  selectedMeasures = [],
  noteInfo,
  statusMessage,
  hideInlineMetaControls = false,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onSelectDuration,
  onToggleDot,
  onToggleRest,
  onSelectAccidental,
  onToggleTie,
  onToggleSlur,
  onToggleArticulation,
  onToggleTriplet,
  onFlipStem,
  onSelectVoice,
  midiController,
  onTogglePlay,
  onStopPlay,
  metronomePopoverOpen = false,
  onToggleMetronomePopover,
  metronomeButtonRef,
}: NotationCommandPaletteProps) {
  const [showShortcuts, setShowShortcuts] = useState(false);
  const localMetronomeBtnRef = useRef<HTMLButtonElement | null>(null);
  const resolvedMetronomeBtnRef = metronomeButtonRef ?? localMetronomeBtnRef;

  const hasSelection = Boolean(selectedTarget);
  const lockedByPlayback = isPlaying;
  const currentDuration = autoDurationEnabled
    ? activeDuration
    : (noteInfo?.durationType ?? activeDuration);
  const currentDotted = autoDurationEnabled
    ? activeDotted
    : noteInfo
      ? noteInfo.dotted
      : activeDotted;
  const currentVoice = noteInfo?.voice === "2" ? "2" : noteInfo ? "1" : activeVoice;

  const btnClass = (isActive: boolean, isDisabled: boolean) =>
    `inline-flex items-center justify-center gap-0.5 h-7 min-w-[24px] rounded border px-1.5 text-[11px] whitespace-nowrap transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40 ${
      isDisabled
        ? "bg-stone-100 text-stone-500 border-stone-200 cursor-not-allowed dark:bg-white/5 dark:text-slate-500 dark:border-white/10"
        : isActive
          ? "bg-violet-600 text-white border-violet-700 font-semibold shadow-xs dark:bg-violet-500 dark:text-white dark:border-violet-400"
          : "bg-white hover:bg-stone-100 text-stone-800 border-stone-300 font-medium dark:bg-[#11111B] dark:hover:bg-white/10 dark:text-slate-200 dark:border-[#27273A]"
    }`;

  const groupSep = "flex items-center gap-0.5 border-l border-amber-300/70 pl-1.5 shrink-0 dark:border-[#27273A]";

  const selectionText = formatNotationSelectionReadout({
    selectedTarget,
    selectedMeasureNumber,
    selectedMeasures,
    currentDuration,
    currentDotted,
    keyFifths,
  });

  return (
    <div
      data-testid="notation-edit-toolbar"
      className="flex flex-col gap-1 border-b bg-amber-50/90 border-amber-300 px-2.5 py-1.5 text-xs shrink-0 dark:bg-amber-500/10 dark:border-amber-500/25"
    >
      {/* Single-row MuseScore Note Input + Transport Bar */}
      <div className="flex flex-nowrap items-center justify-between gap-2 overflow-x-auto">
        {/* Left: Compact Note Entry Controls */}
        <div className="flex flex-nowrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={lockedByPlayback}
            aria-label="Note input mode"
            aria-pressed={noteInputMode}
            title="Note Input Mode (N)"
            data-testid="palette-note-input-btn"
            onClick={onToggleNoteInputMode}
            className={btnClass(noteInputMode, lockedByPlayback)}
          >
            <Pencil className="h-3 w-3" />
            <span>N</span>
          </button>

          <div className={groupSep} role="group" aria-label="Note durations">
            {DURATION_PALETTE_ITEMS.map((item) => (
              <button
                key={item.type}
                type="button"
                disabled={lockedByPlayback}
                aria-label={`Set duration ${item.type}`}
                aria-pressed={currentDuration === item.type}
                title={`${item.label} note (Shortcut: ${item.shortcut})`}
                className={btnClass(currentDuration === item.type, lockedByPlayback)}
                onClick={() => onSelectDuration(item.type)}
              >
                <span className="text-[13px] leading-none">{item.glyph}</span>
                <span className="text-[9px] opacity-65">{item.shortcut}</span>
              </button>
            ))}
          </div>

          <div className={groupSep} role="group" aria-label="Augmentation dot and rest">
            <button
              type="button"
              disabled={lockedByPlayback}
              aria-label="Toggle augmentation dot"
              aria-pressed={currentDotted}
              title="Augmentation Dot (.) — extends duration by 1.5×"
              data-testid="palette-dot-btn"
              className={btnClass(currentDotted, lockedByPlayback)}
              onClick={onToggleDot}
            >
              <span className="font-bold">.</span>
            </button>
            <button
              type="button"
              disabled={lockedByPlayback || (!hasSelection && !noteInputMode)}
              aria-label="Convert note to rest"
              title="Rest mode in Note Input, or convert note to rest (0)"
              data-testid="palette-rest-btn"
              className={btnClass(
                Boolean(noteInfo?.isRest || ((!hasSelection || noteInfo?.isRest) && restInputMode)),
                lockedByPlayback || (!hasSelection && !noteInputMode),
              )}
              onClick={onToggleRest}
            >
              <span>Rest</span>
              <kbd className="rounded bg-black/10 px-1 text-[9px]">0</kbd>
            </button>
          </div>

          <div className={groupSep} role="group" aria-label="Accidentals">
            {ACCIDENTAL_ITEMS.map((item) => (
              <button
                key={item.acc}
                type="button"
                disabled={lockedByPlayback || !hasSelection}
                aria-label={item.label}
                aria-pressed={noteInfo?.accidental === item.acc}
                title={item.label}
                className={btnClass(noteInfo?.accidental === item.acc, lockedByPlayback || !hasSelection)}
                onClick={() => onSelectAccidental(item.acc)}
              >
                <span className="text-[13px] leading-none">{item.symbol}</span>
              </button>
            ))}
          </div>

          <div className={groupSep} role="group" aria-label="Ties and slurs">
            <button
              type="button"
              disabled={lockedByPlayback || !hasSelection}
              aria-label="Toggle tie"
              aria-pressed={Boolean(noteInfo?.hasTieStart)}
              title="Tie consecutive identical pitch (T)"
              data-testid="palette-tie-btn"
              className={btnClass(Boolean(noteInfo?.hasTieStart), lockedByPlayback || !hasSelection)}
              onClick={onToggleTie}
            >
              <span>⌒</span>
              <kbd className="rounded bg-black/10 px-1 text-[9px]">T</kbd>
            </button>
            <button
              type="button"
              disabled={lockedByPlayback || !hasSelection}
              aria-label="Toggle slur"
              aria-pressed={Boolean(noteInfo?.hasSlurStart)}
              title="Slur phrasing toggle (S)"
              data-testid="palette-slur-btn"
              className={btnClass(Boolean(noteInfo?.hasSlurStart), lockedByPlayback || !hasSelection)}
              onClick={onToggleSlur}
            >
              <span>⌢</span>
              <kbd className="rounded bg-black/10 px-1 text-[9px]">S</kbd>
            </button>
          </div>

          <div className={groupSep} role="group" aria-label="Tuplet and articulations">
            <button
              type="button"
              disabled={lockedByPlayback || !hasSelection}
              aria-label="Toggle triplet"
              aria-pressed={Boolean(noteInfo?.isTriplet)}
              title="Triplet 3:2 (Ctrl+3)"
              data-testid="palette-triplet-btn"
              className={btnClass(Boolean(noteInfo?.isTriplet), lockedByPlayback || !hasSelection)}
              onClick={onToggleTriplet}
            >
              3:2
            </button>
            {ARTICULATION_ITEMS.map((item) => {
              const active = Boolean(noteInfo?.articulations.includes(item.id));
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={lockedByPlayback || !hasSelection}
                  aria-label={item.label}
                  aria-pressed={active}
                  title={item.title}
                  data-testid={`palette-art-${item.id}`}
                  className={btnClass(active, lockedByPlayback || !hasSelection)}
                  onClick={() => onToggleArticulation(item.id)}
                >
                  <span className="font-bold">{item.symbol}</span>
                </button>
              );
            })}
          </div>

          <div className={groupSep} role="group" aria-label="Stem and voices">
            <button
              type="button"
              disabled={lockedByPlayback || !hasSelection}
              aria-label="Flip stem"
              aria-pressed={noteInfo?.stem === "up"}
              title="Flip Stem Direction (X)"
              data-testid="palette-flip-stem-btn"
              className={btnClass(false, lockedByPlayback || !hasSelection)}
              onClick={onFlipStem}
            >
              <FlipVertical2 className="h-3 w-3" />
              <kbd className="rounded bg-black/10 px-1 text-[9px]">X</kbd>
            </button>
            <button
              type="button"
              disabled={lockedByPlayback}
              aria-label="Voice 1"
              aria-pressed={currentVoice === "1"}
              title="Assign / edit Voice 1"
              data-testid="palette-voice-1-btn"
              className={btnClass(currentVoice === "1", lockedByPlayback)}
              onClick={() => onSelectVoice("1")}
            >
              V1
            </button>
            <button
              type="button"
              disabled={lockedByPlayback}
              aria-label="Voice 2"
              aria-pressed={currentVoice === "2"}
              title="Assign / edit Voice 2"
              data-testid="palette-voice-2-btn"
              className={btnClass(currentVoice === "2", lockedByPlayback)}
              onClick={() => onSelectVoice("2")}
            >
              V2
            </button>
          </div>
        </div>

        {/* Right: Transport & Tempo Cluster */}
        <div
          data-testid="notation-midi-bar"
          className="flex flex-nowrap items-center gap-1.5 border-l border-amber-300/70 pl-2 shrink-0 dark:border-[#27273A]"
        >
          {onTogglePlay && (
            <button
              type="button"
              data-testid="toolbar-play-btn"
              aria-label={isPlaying ? "Pause playback" : "Play score"}
              title={isPlaying ? "Pause (Space)" : "Play (Space)"}
              onClick={onTogglePlay}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-semibold transition-colors ${
                isPlaying
                  ? "border-violet-600 bg-violet-600 text-white hover:bg-violet-700"
                  : "border-emerald-500/60 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-200 dark:hover:bg-emerald-500/25"
              }`}
            >
              {isPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span className="hidden xl:inline">{isPlaying ? "Pause" : "Play"}</span>
            </button>
          )}

          {onStopPlay && (
            <button
              type="button"
              data-testid="toolbar-stop-btn"
              aria-label="Stop playback"
              title="Stop playback and rewind"
              onClick={onStopPlay}
              className="inline-flex h-7 w-7 items-center justify-center rounded border border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#C4C4D4] dark:hover:bg-white/10"
            >
              <Square className="h-3 w-3" />
            </button>
          )}

          {midiController && (
            <>
              <label className="inline-flex items-center gap-1 text-[11px] text-stone-700 whitespace-nowrap dark:text-[#A1A1AA]">
                <span>BPM</span>
                <input
                  type="number"
                  data-testid="notation-bpm-input"
                  aria-label="Notation tempo BPM"
                  min={MIN_TEMPO_BPM}
                  max={MAX_TEMPO_BPM}
                  value={midiController.bpmDraft}
                  onChange={(e) => midiController.setBpmDraft(e.target.value)}
                  onBlur={midiController.commitBpmDraft}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      midiController.commitBpmDraft();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      midiController.setBpmDraft(String(clampTempoBpm(midiController.tempoBpm)));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      midiController.stepBpmDraft(e.shiftKey ? 5 : 1);
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      midiController.stepBpmDraft(e.shiftKey ? -5 : -1);
                    }
                  }}
                  onWheel={(e) => {
                    if (document.activeElement === e.currentTarget) {
                      e.preventDefault();
                      midiController.stepBpmDraft(e.deltaY < 0 ? 1 : -1);
                    }
                  }}
                  className="h-7 w-13 rounded border border-stone-300 bg-white px-1 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#F5F3FF]"
                />
              </label>

              <button
                type="button"
                data-testid="notation-tap-tempo-btn"
                aria-label="Tap tempo"
                title="Tap repeatedly to set tempo (20–300 BPM)"
                onClick={midiController.handleTapTempo}
                className={btnClass(false, false)}
              >
                Tap
              </button>

              {midiController.hasMetronomeControls && midiController.metronomeSettings && (
                <button
                  ref={resolvedMetronomeBtnRef}
                  type="button"
                  data-testid="notation-metronome-btn"
                  aria-label="Metronome"
                  aria-haspopup="dialog"
                  aria-expanded={metronomePopoverOpen}
                  aria-pressed={midiController.metronomeSettings.enabled || metronomePopoverOpen}
                  title="Metronome & Tempo"
                  onClick={
                    onToggleMetronomePopover ?? midiController.toggleStandaloneMetronome
                  }
                  className={`inline-flex h-7 items-center gap-1 rounded border px-1.5 text-[11px] font-medium whitespace-nowrap ${
                    midiController.metronomeSettings.enabled
                      ? "border-amber-400 bg-amber-100 text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200"
                      : metronomePopoverOpen
                        ? "border-violet-400 bg-violet-100 text-violet-950 dark:border-violet-500/40 dark:bg-violet-500/20 dark:text-violet-200"
                        : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#A1A1AA]"
                  }`}
                >
                  <Radio className="h-3 w-3" />
                  <span className="hidden xl:inline">Metronome</span>
                </button>
              )}
            </>
          )}

          {onUndo && (
            <button
              type="button"
              disabled={!canUndo}
              aria-label="Undo notation edit"
              title="Undo (Ctrl+Z)"
              className={btnClass(false, !canUndo)}
              onClick={onUndo}
            >
              <Undo2 className="h-3 w-3" />
            </button>
          )}

          {onRedo && (
            <button
              type="button"
              disabled={!canRedo}
              aria-label="Redo notation edit"
              title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
              className={btnClass(false, !canRedo)}
              onClick={onRedo}
            >
              <Redo2 className="h-3 w-3" />
            </button>
          )}

          {!hideInlineMetaControls && (
            <>
              <span
                data-testid="notation-edit-readout"
                title={selectionText}
                className="font-mono text-[11px] text-amber-950 font-medium dark:text-amber-200 max-w-[180px] truncate whitespace-nowrap"
              >
                {selectionText}
              </span>
              <button
                type="button"
                aria-label="Toggle keyboard shortcut reference"
                aria-expanded={showShortcuts}
                onClick={() => setShowShortcuts((v) => !v)}
                className={btnClass(showShortcuts, false)}
              >
                <HelpCircle className="h-3 w-3" />
              </button>
            </>
          )}
        </div>
      </div>

      {isPlaying && (
        <div className="text-[11px] text-amber-950 font-medium dark:text-amber-300">
          Pause playback before editing notation.
        </div>
      )}

      {statusMessage && (
        <div
          data-testid="palette-status-message"
          className="rounded-md bg-violet-500/15 border border-violet-500/30 px-2.5 py-1 text-[11px] text-violet-900 dark:text-violet-200"
        >
          {statusMessage}
        </div>
      )}

      {!hideInlineMetaControls && showShortcuts && (
        <NotationShortcutsReference activeTupletActual={activeTupletActual} />
      )}
    </div>
  );
}
