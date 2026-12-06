import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { Loader2 } from "lucide-react";
import { AlphaTabSheetViewer } from "@/features/editor/AlphaTabSheetViewer";
import { type ExportFormatId } from "@/features/editor/ExportCenter";
import { resolveTrackVoiceRole } from "@/features/editor/cascadeUtils";
import { InlineScoreTextEditor } from "@/features/editor/InlineScoreTextEditor";
import {
  loadMetronomeSettings,
  saveMetronomeSettings,
  type MetronomeSettings,
} from "@/features/editor/metronome";
import { FloatingMetronomePopover } from "@/features/editor/FloatingMetronomePopover";
import { midiSynth } from "@/features/editor/midiSynth";
import { ReferenceSplitLayout, type ReferenceSheetSplitConfig } from "@/features/editor/ReferenceSplitLayout";
import { useTheme } from "@/features/theme/ThemeContext";
import { type KeyChangeAction } from "@/features/editor/KeySignatureControl";
import { type MeasureMeterChangePayload, type PendingOverflowWarning } from "@/features/editor/MeasureMeterControl";
import {
  formatNotationSelectionReadout,
  NotationCommandPalette,
} from "@/features/editor/NotationCommandPalette";
import {
  NotationInspectorSidebar,
} from "@/features/editor/NotationInspectorSidebar";
import {
  NotationMenuBar,
  type NotationInspectorTab,
  type PaletteAccordionSection,
} from "@/features/editor/NotationMenuBar";
import { NotationMicStatusStrip } from "@/features/editor/NotationMidiBar";
import { useNotationMidiController } from "@/features/editor/useNotationMidiController";
import {
  advanceChordBeatPosition,
  getXmlHarmonyAtPosition,
  injectChordsIntoMusicXml,
  upsertXmlHarmony,
} from "@/features/editor/musicXmlChords";
import {
  extendXmlNoteMelisma,
  findNextLyricNoteTarget,
  getXmlNoteLyric,
  type LyricSyllabic,
  type LyricVerseNumber,
  resolveLyricAnchorTarget,
  setXmlNoteLyric,
} from "@/features/editor/musicXmlLyrics";
import {
  clampTempoBpm,
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  parseTempoInput,
} from "@/features/editor/autoDurationUtils";
import {
  computeContiguousMeasureRange,
  formatMeasureRanges,
  normalizeMeasureSelectionOrder,
  rectsIntersect,
  toggleMeasureInSelection,
} from "@/features/editor/measureSelectionUtils";
import {
  computeOsmdMeasureRects,
  findMeasureRectAtPoint,
  type MeasureBoundingRect,
} from "@/features/editor/osmdCoordinateUtils";
import {
  addChordToneToXmlNote,
  addMeasureToAllParts,
  clampMeasureNumberToXml,
  clearMeasuresInAllParts,
  computeDiatonicDragPitch,
  convertXmlNoteToRest,
  cycleChordSelectionTarget,
  deleteMeasureFromAllParts,
  deleteMeasuresFromAllParts,
  deleteXmlNote,
  type DiatonicPitchResult,
  type EditableNoteType,
  extractMeasureMusicalClipboard,
  extractTempoMarkingsFromXml,
  flipXmlNoteStem,
  formatPitchLabel,
  getChordSiblingTargets,
  getMusicXmlMeasureNumbers,
  getXmlNoteInfo,
  hasMultiVoiceInXml,
  insertLetterNoteIntoXml,
  mergeVoicesToV1InXml,
  type NoteLetter,
  pasteMeasureMusicalClipboard,
  type PlaygroundClefMode,
  resolveLetterNotePitch,
  revalidateSelectionForXml,
  setMeasureBeatsOrMeter,
  setMeasureRepeatCount,
  setMeasureVoltaEnding,
  setXmlNoteAccidental,
  setXmlNoteDuration,
  setXmlNotePitch,
  setXmlNoteVoice,
  stepNoteDurationType,
  toggleMeasureNavigationMarker,
  toggleMeasureRepeatBarline,
  toggleXmlNoteArticulation,
  toggleXmlNoteDot,
  toggleXmlNoteSlur,
  toggleXmlNoteTie,
  toggleXmlNoteTuplet,
  transposeXmlNote,
  TUPLET_RATIOS,
  updateXmlTempoMarking,
  type XmlAccidentalType,
  type XmlArticulationType,
  type XmlNoteInfo,
  type XmlNoteTarget,
} from "@/features/editor/musicXmlEditor";
import { extractScoreStructure, type NavigationMarkerType } from "@/features/editor/musicXmlStructure";
import {
  mapPlaybackSecToPhysicalSec,
  type PlaybackSequence,
} from "@/features/editor/playbackSequence";
import { cleanDisplayScoreTitle, normalizeScorePayload, prepareDisplayMusicXml } from "@/features/editor/musicXmlNormalization";
import type { KeyMode } from "@/lib/keySignature";
import {
  buildMusicXmlTimeline,
  findCursorSnapshotIndex,
  type OsmdCursorSnapshot,
  quarterNotesToWholeNotes,
  resolveScoreSeekSec,
  timeSecToWholeNotes,
  wholeNotesToQuarterNotes,
  wholeNotesToTimeSec,
} from "@/features/editor/musicXmlTimeline";
import { getStoredTokens } from "@/services/api";
import type { ScoreChord, ScoreNote, ScoreTrack } from "@/types/api";

export { cleanDisplayScoreTitle, prepareDisplayMusicXml };

const SATB_SHEET_COLORS: Record<string, string> = {
  soprano: "#3b82f6", // Blue
  alto: "#10b981", // Emerald
  tenor: "#f59e0b", // Gold
  bass: "#8b5cf6", // Purple
  other: "#3b82f6",
};

export function stripHarmonyFromMusicXml(xml: string): string {
  return prepareDisplayMusicXml(xml, false);
}

interface PlayheadRect {
  visible: boolean;
  left: number;
  top: number;
  height: number;
  systemIndex: number;
}

interface RenderedNoteheadRef {
  svgEl: Element;
  role: string;
  trackIndex: number;
  pitchMidi: number | null;
  noteId: string | null;
}

interface RenderedMusicalEvent {
  onsetSec: number;
  endSec: number;
  systemIndex: number;
  top: number;
  height: number;
  noteheads: RenderedNoteheadRef[];
  noteIds: Set<string>;
  cachedLeft: number | null;
}

export interface NotationWorkspaceConfig {
  onNewPlayground?: () => void;
  onOpenExportCenter?: () => void;
  onQuickExport?: (format: ExportFormatId) => void;
  onTimeSignatureChange?: (nextTimeSig: string) => void;
  onPickupChange?: (pickupBeats: number | null) => void;
  hasPickup?: boolean;
  pickupBeats?: number;
  onClefModeChange?: (nextClef: PlaygroundClefMode) => void;
  canToggleMixer?: boolean;
  mixerOpen?: boolean;
  onToggleMixer?: () => void;
  showReferenceSheet?: boolean;
  onToggleReferenceSheet?: () => void;
}

interface SheetMusicViewerProps {
  musicxml: string | null;
  scoreTitle?: string | null;
  notes?: ScoreNote[];
  chords?: ScoreChord[];
  showChordSymbols?: boolean;
  onToggleChordSymbols?: (value: boolean) => void;
  playheadSec?: number;
  isPlaying?: boolean;
  tempoBpm?: number;
  timeSignature?: string;
  clefMode?: PlaygroundClefMode;
  keyFifths?: number;
  keyMode?: KeyMode;
  onApplyKeySignature?: (targetFifths: number, targetMode: KeyMode, action: KeyChangeAction) => void;
  isMidiPlayground?: boolean;
  defaultEditMode?: boolean;
  isActiveTab?: boolean;
  metronomeSettings?: MetronomeSettings;
  onMetronomeSettingsChange?: (next: MetronomeSettings) => void;
  onTempoChange?: (
    nextBpm: number,
    measureNumber?: number,
    options?: { expression?: string | null },
  ) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  historyActionTick?: number;
  playbackRate?: number;
  tracks?: ScoreTrack[];
  satbSoloVoice?: string | null;
  satbMutedVoices?: Record<string, boolean>;
  onTogglePlay?: () => void;
  onStopPlay?: () => void;
  onSeek?: (sec: number) => void;
  isFocusMode?: boolean;
  onToggleFocusMode?: () => void;
  onMusicXmlChange?: (nextXml: string, meta?: { chordsModified?: boolean; lyricsModified?: boolean }) => void;
  skipAutoChordInfer?: boolean;
  defaultEngine?: "alphatab" | "osmd";
  onPrintPdf?: () => void;
  isPrintingPdf?: boolean;
  canPrintPdf?: boolean;
  printError?: string | null;
  playbackSequence?: PlaybackSequence | null;
  externalToolbarControls?: boolean;
  onSelectionStatusChange?: (status: { text: string; activeTupletActual: number | null }) => void;
  referenceSheetSplit?: ReferenceSheetSplitConfig;
  workspaceConfig?: NotationWorkspaceConfig;
}

function buildStaffIndexMapping(xmlStr: string | null | undefined): Array<{ partIndex: number; staffNumber: number }> {
  if (!xmlStr || typeof DOMParser === "undefined") return [];
  try {
    const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
    if (doc.querySelector("parsererror")) return [];
    const mapping: Array<{ partIndex: number; staffNumber: number }> = [];
    const parts = Array.from(doc.getElementsByTagName("part"));
    parts.forEach((partEl, partIndex) => {
      const stavesTxt = partEl.getElementsByTagName("staves")[0]?.textContent || "1";
      const stavesCount = Math.max(1, Number.parseInt(stavesTxt, 10) || 1);
      for (let s = 1; s <= stavesCount; s++) {
        mapping.push({ partIndex, staffNumber: s });
      }
    });
    return mapping;
  } catch {
    return [];
  }
}

const ENGINE_PREF_KEY = "scribasheet:notation_engine";

function getInitialNotationEngine(defaultEngine?: "alphatab" | "osmd"): "alphatab" | "osmd" {
  if (defaultEngine) return defaultEngine;
  try {
    const saved = window.localStorage.getItem(ENGINE_PREF_KEY);
    if (saved === "alphatab" || saved === "osmd") return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) {
    return "osmd";
  }
  return "alphatab";
}

const EMPTY_NOTES: ScoreNote[] = [];
const EMPTY_CHORDS: ScoreChord[] = [];
const EMPTY_TRACKS: ScoreTrack[] = [];
const EMPTY_MUTED: Record<string, boolean> = {};

export const SheetMusicViewer = memo(function SheetMusicViewer({
  musicxml,
  scoreTitle,
  notes = EMPTY_NOTES,
  chords = EMPTY_CHORDS,
  showChordSymbols = true,
  onToggleChordSymbols,
  playheadSec = 0,
  isPlaying = false,
  tempoBpm = 120,
  timeSignature = "4/4",
  clefMode = "grand",
  keyFifths = 0,
  keyMode = "major",
  onApplyKeySignature,
  isMidiPlayground = false,
  defaultEditMode = false,
  isActiveTab = true,
  metronomeSettings,
  onMetronomeSettingsChange,
  onTempoChange,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  historyActionTick = 0,
  playbackRate = 1.0,
  tracks = EMPTY_TRACKS,
  satbSoloVoice = null,
  satbMutedVoices = EMPTY_MUTED,
  onTogglePlay,
  onStopPlay,
  onSeek,
  isFocusMode = false,
  onToggleFocusMode,
  onMusicXmlChange,
  skipAutoChordInfer = false,
  defaultEngine,
  onPrintPdf,
  isPrintingPdf = false,
  canPrintPdf = false,
  printError = null,
  playbackSequence = null,
  externalToolbarControls = false,
  onSelectionStatusChange,
  referenceSheetSplit,
  workspaceConfig,
}: SheetMusicViewerProps) {
  const [metronomePopoverOpen, setMetronomePopoverOpen] = useState(false);
  const [liveRecordingPreviewXml, setLiveRecordingPreviewXml] = useState<string | null>(null);
  const metronomeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [localMetronomeSettings, setLocalMetronomeSettings] = useState<MetronomeSettings>(() =>
    loadMetronomeSettings(),
  );
  const effectiveMetronomeSettings = metronomeSettings ?? localMetronomeSettings;
  const effectiveOnMetronomeSettingsChange = useCallback(
    (next: MetronomeSettings) => {
      if (onMetronomeSettingsChange) {
        onMetronomeSettingsChange(next);
      } else {
        setLocalMetronomeSettings(next);
        saveMetronomeSettings(next);
      }
    },
    [onMetronomeSettingsChange],
  );

  const [engine, setEngine] = useState<"alphatab" | "osmd">(() =>
    defaultEditMode || isMidiPlayground ? "osmd" : getInitialNotationEngine(defaultEngine),
  );
  const handleEngineChange = (next: "alphatab" | "osmd") => {
    if (next === "alphatab") {
      clearSelectedHighlight();
      setInlineChordSession(null);
      setInlineLyricSession(null);
      setInlineTempoSession(null);
    }
    setEngine(next);
    try {
      window.localStorage.setItem(ENGINE_PREF_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const osmdContainerElRef = useRef<HTMLDivElement | null>(null);
  const osmdRenderGenRef = useRef(0);
  interface RenderedNoteHitbox {
    el: Element;
    target: XmlNoteTarget;
    parentStaveNoteEl: Element | null;
    voiceEntryKey: string;
    headIndex: number;
    isRest: boolean;
  }
  const highlightedSvgRef = useRef<Array<{ el: Element; origFill: string | null }>>([]);
  const selectedSvgRef = useRef<Array<{ el: Element; origFill: string | null }>>([]);
  const selectedHostElsRef = useRef<Element[]>([]);
  const svgNoteTargetMapRef = useRef<WeakMap<Element, XmlNoteTarget>>(new WeakMap());
  const chordGroupMapRef = useRef<WeakMap<Element, RenderedNoteHitbox[]>>(new WeakMap());
  const renderedNoteHitboxesRef = useRef<RenderedNoteHitbox[]>([]);
  const staffLineSpacingMapRef = useRef<Map<string, number>>(new Map());
  interface ChordHitbox {
    el: Element | null;
    measureNumber: number;
    onsetWhole: number;
    partIndex: number;
    harmonyIndexInMeasure?: number;
    symbol: string;
    left: number;
    top: number;
    width: number;
    height: number;
  }
  interface LyricHitbox {
    el: Element | null;
    target: XmlNoteTarget;
    verse: LyricVerseNumber;
    text: string;
    left: number;
    top: number;
    width: number;
    height: number;
  }
  interface TempoHitbox {
    el: Element | null;
    measureNumber: number;
    bpm: number;
    left: number;
    top: number;
    width: number;
    height: number;
  }
  const measureRectsRef = useRef<MeasureBoundingRect[]>([]);
  const measureRectByNumberRef = useRef<Map<number, MeasureBoundingRect>>(new Map());
  const lastHighlightedSignatureRef = useRef<string>("");
  const lastIndexedScoreKeyRef = useRef<string>("");
  const chordHitboxesRef = useRef<ChordHitbox[]>([]);
  const lyricHitboxesRef = useRef<LyricHitbox[]>([]);
  const tempoHitboxesRef = useRef<TempoHitbox[]>([]);
  const renderedEventsRef = useRef<RenderedMusicalEvent[]>([]);
  const cursorSnapshotsRef = useRef<OsmdCursorSnapshot[]>([]);
  const lastCursorWholeRef = useRef<number>(-1);
  const lastSnapshotIdxRef = useRef<number>(-1);
  const baseGeomRef = useRef<PlayheadRect | null>(null);
  const nextGeomRef = useRef<PlayheadRect | null>(null);
  const lastFollowedSystemRef = useRef<number>(-1);
  const playheadSecRef = useRef<number>(playheadSec);
  playheadSecRef.current = playheadSec;
  const manualScrollPauseUntilRef = useRef<number>(0);
  const programmaticScrollAtRef = useRef<number>(0);
  const savedScrollRef = useRef<{ top: number; left: number } | null>(null);

  const { theme } = useTheme();
  const [scoreDarkOverride, setScoreDarkOverride] = useState<"dark" | "light" | null>(() => {
    try {
      const stored = window.localStorage?.getItem?.("scribasheet_score_dark_mode");
      if (stored === "dark" || stored === "light") return stored;
    } catch {
      // ignore storage errors
    }
    return null;
  });
  const scoreDarkMode = scoreDarkOverride !== null ? scoreDarkOverride === "dark" : theme === "dark";
  const handleToggleScoreDarkMode = useCallback(() => {
    const next: "dark" | "light" = scoreDarkMode ? "light" : "dark";
    setScoreDarkOverride(next);
    try {
      window.localStorage?.setItem?.("scribasheet_score_dark_mode", next);
    } catch {
      // ignore storage errors
    }
  }, [scoreDarkMode]);
  const handleResetScoreDarkMode = useCallback(() => {
    setScoreDarkOverride(null);
    try {
      window.localStorage?.removeItem?.("scribasheet_score_dark_mode");
    } catch {
      // ignore storage errors
    }
  }, []);

  const [zoom, setZoom] = useState(0.9);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [localShowChords, setLocalShowChords] = useState(true);
  const [followCursor, setFollowCursor] = useState(true);
  const [editMode, setEditMode] = useState(Boolean(defaultEditMode));
  const [noteInputMode, setNoteInputMode] = useState(false);
  const [restInputMode, setRestInputMode] = useState(false);
  const [autoDurationEnabled, setAutoDurationEnabled] = useState(false);
  const [activeTupletActual, setActiveTupletActual] = useState<number | null>(null);
  const [activeDuration, setActiveDuration] = useState<EditableNoteType>("quarter");
  const [activeDotted, setActiveDotted] = useState(false);
  const [activeVoice, setActiveVoice] = useState<"1" | "2">("1");
  const [paletteStatusMsg, setPaletteStatusMsg] = useState<string | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<XmlNoteTarget | null>(null);
  const selectedTargetRef = useRef<XmlNoteTarget | null>(null);
  selectedTargetRef.current = selectedTarget;
  const [selectedMeasureNumber, setSelectedMeasureNumber] = useState<number | null>(null);
  const selectedMeasureNumberRef = useRef<number | null>(null);
  selectedMeasureNumberRef.current = selectedMeasureNumber;
  const [selectedMeasures, setSelectedMeasures] = useState<number[]>([]);
  const selectedMeasuresRef = useRef<number[]>([]);
  selectedMeasuresRef.current = selectedMeasures;
  const [selectionAnchorMeasure, setSelectionAnchorMeasure] = useState<number | null>(null);
  const selectionAnchorMeasureRef = useRef<number | null>(null);
  selectionAnchorMeasureRef.current = selectionAnchorMeasure;
  const [selectionFocusMeasure, setSelectionFocusMeasure] = useState<number | null>(null);
  const selectionFocusMeasureRef = useRef<number | null>(null);
  selectionFocusMeasureRef.current = selectionFocusMeasure;
  const [selectedMeasureRects, setSelectedMeasureRects] = useState<MeasureBoundingRect[]>([]);
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [popoverResetTick, setPopoverResetTick] = useState(0);
  const [pendingOverflow, setPendingOverflow] = useState<PendingOverflowWarning | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    Boolean(isMidiPlayground || defaultEditMode),
  );
  const [sidebarTab, setSidebarTab] = useState<NotationInspectorTab>(
    isMidiPlayground ? "setup" : "properties",
  );
  const [sidebarWidth, setSidebarWidth] = useState<number>(248);
  const [expandedAccordions, setExpandedAccordions] = useState<Set<PaletteAccordionSection>>(
    () => new Set<PaletteAccordionSection>(["time", "repeats"]),
  );
  const [copiedMeasureXml, setCopiedMeasureXml] = useState<string | null>(null);
  const musicxmlRef = useRef(musicxml);
  musicxmlRef.current = musicxml;
  const chordsRef = useRef(chords);
  chordsRef.current = chords;
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const skipAutoChordInferRef = useRef(skipAutoChordInfer);
  skipAutoChordInferRef.current = skipAutoChordInfer;

  const setMeasureSelection = useCallback(
    (measures: number[], anchor: number | null, focus?: number | null) => {
      const currentXml =
        authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxmlRef.current ?? "";
      const orderedMeasures = currentXml ? getMusicXmlMeasureNumbers(currentXml) : [];
      const normalized =
        orderedMeasures.length > 0
          ? normalizeMeasureSelectionOrder(orderedMeasures, measures)
          : Array.from(new Set(measures));
      const resolvedFocus =
        normalized.length > 0
          ? focus !== undefined && focus !== null && normalized.includes(focus)
            ? focus
            : normalized[normalized.length - 1]
          : null;
      const resolvedAnchor =
        normalized.length > 0
          ? anchor !== null && normalized.includes(anchor)
            ? anchor
            : normalized[0]
          : null;

      selectedMeasuresRef.current = normalized;
      selectionAnchorMeasureRef.current = resolvedAnchor;
      selectionFocusMeasureRef.current = resolvedFocus;
      selectedMeasureNumberRef.current = resolvedFocus;

      setSelectedMeasures(normalized);
      setSelectionAnchorMeasure(resolvedAnchor);
      setSelectionFocusMeasure(resolvedFocus);
      setSelectedMeasureNumber(resolvedFocus);

      const measureSet = new Set(normalized);
      setSelectedMeasureRects(
        measureRectsRef.current.filter((r) => measureSet.has(r.measureNumber)),
      );
    },
    [],
  );

  const prevEditModeForSidebarRef = useRef(editMode);
  useEffect(() => {
    if (!prevEditModeForSidebarRef.current && editMode) {
      if (!isMidiPlayground) {
        setSidebarOpen(true);
        setSidebarTab("properties");
      }
    }
    prevEditModeForSidebarRef.current = editMode;
  }, [editMode, isMidiPlayground]);

  const toggleAccordion = useCallback((section: PaletteAccordionSection) => {
    setExpandedAccordions((prev) => {
      const next = new Set(prev);
      if (next.has(section)) {
        next.delete(section);
      } else {
        next.add(section);
      }
      return next;
    });
  }, []);

  const handleOpenSidebarSection = useCallback(
    (tab: NotationInspectorTab, accordion?: PaletteAccordionSection) => {
      setSidebarOpen(true);
      setSidebarTab(tab);
      if (accordion) {
        setExpandedAccordions((prev) => {
          if (prev.has(accordion)) return prev;
          const next = new Set(prev);
          next.add(accordion);
          return next;
        });
      }
    },
    [],
  );
  const [activeLyricVerse, setActiveLyricVerse] = useState<LyricVerseNumber>(1);
  const [inlineTempoSession, setInlineTempoSession] = useState<{
    measureNumber: number;
    initialBpm: number;
    draft: string;
    error: string | null;
    anchor: { left: number; top: number };
  } | null>(null);
  const [inlineChordSession, setInlineChordSession] = useState<{
    measureNumber: number;
    onsetWhole: number;
    partIndex: number;
    existingHarmonyIndex?: number;
    hasExisting: boolean;
    draft: string;
    error: string | null;
    anchor: { x: number; y: number };
  } | null>(null);
  const [inlineLyricSession, setInlineLyricSession] = useState<{
    target: XmlNoteTarget;
    verse: LyricVerseNumber;
    draft: string;
    inWord: boolean;
    hasExisting: boolean;
    existingSyllabic: LyricSyllabic | null;
    error: string | null;
    anchor: { x: number; y: number };
  } | null>(null);
  const lastEditedXmlRef = useRef<string | null>(null);
  const lastEnteredTargetRef = useRef<XmlNoteTarget | null>(null);
  const lastEnteredMidiRef = useRef<number | null>(null);

  useEffect(() => {
    if (!editMode || !noteInputMode) {
      lastEnteredTargetRef.current = null;
    }
  }, [editMode, noteInputMode]);

  interface DragSession {
    pointerId: number;
    noteEl: HTMLElement;
    target: XmlNoteTarget;
    originInfo: XmlNoteInfo;
    originLabel: string;
    startClientY: number;
    lineSpacingPx: number;
    moved: boolean;
    stepDelta: number;
    previewPitch: DiatonicPitchResult;
  }
  interface MeasureMarqueeSession {
    pointerId: number;
    startX: number;
    startY: number;
    startMeasureNumber: number | null;
    additive: boolean;
    baseMeasures: number[];
    moved: boolean;
  }
  const measureDragSessionRef = useRef<MeasureMarqueeSession | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const hoveredNoteRef = useRef<{ el: Element; origFilter: string; origCursor: string } | null>(null);
  const alphaTabNoteSelectorRef = useRef<((measureNumber: number) => XmlNoteTarget | null) | null>(null);
  const suppressNextClickRef = useRef(false);
  const activePreviewPitchRef = useRef<number | null>(null);
  const [dragTooltip, setDragTooltip] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [selectedDragAffordance, setSelectedDragAffordance] = useState<{
    x: number;
    y: number;
    label: string;
  } | null>(null);

  useEffect(() => {
    if (defaultEditMode || isMidiPlayground) {
      setEngine("osmd");
      setEditMode(true);
    }
  }, [defaultEditMode, isMidiPlayground]);

  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [resolvedXml, setResolvedXml] = useState<string | null>(null);
  const resolvedXmlRef = useRef<string | null>(resolvedXml);
  resolvedXmlRef.current = resolvedXml;
  const committedPropXmlRef = useRef<string | null>(musicxml);
  const [payloadStatus, setPayloadStatus] = useState<"empty" | "loading" | "ready" | "error">("empty");

  const effectiveShowChords = onToggleChordSymbols ? showChordSymbols : localShowChords;
  const authoritativeXml = useMemo(() => {
    const hasLocalPendingEdit =
      lastEditedXmlRef.current !== null &&
      (musicxml === lastEditedXmlRef.current || musicxml === committedPropXmlRef.current);
    if (hasLocalPendingEdit) {
      return resolvedXml ?? lastEditedXmlRef.current;
    }
    if (musicxml && musicxml.trim().startsWith("<")) {
      const normalized = normalizeScorePayload(musicxml, effectiveShowChords, { scoreTitle });
      if (normalized.kind === "xml") {
        return effectiveShowChords
          ? injectChordsIntoMusicXml(normalized.xml, chords, notes, tempoBpm, {
            skipAutoInfer: skipAutoChordInfer,
          })
          : normalized.xml;
      }
    }
    return resolvedXml;
  }, [
    musicxml,
    resolvedXml,
    effectiveShowChords,
    scoreTitle,
    chords,
    notes,
    tempoBpm,
    skipAutoChordInfer,
  ]);
  const authoritativeXmlRef = useRef<string | null>(authoritativeXml);
  authoritativeXmlRef.current = authoritativeXml;

  useEffect(() => {
    const prevCommittedProp = committedPropXmlRef.current;
    committedPropXmlRef.current = musicxml;
    if (musicxml && lastEditedXmlRef.current && musicxml === lastEditedXmlRef.current) {
      return;
    }
    if (prevCommittedProp === musicxml && lastEditedXmlRef.current !== null) {
      return;
    }
    lastEditedXmlRef.current = null;
    setInlineChordSession(null);
    setInlineLyricSession(null);
    setInlineTempoSession(null);
    setPaletteStatusMsg(null);
    setPopoverResetTick((n) => n + 1);

    const validationXml =
      authoritativeXmlRef.current ??
      (musicxml && musicxml.trim().startsWith("<") ? musicxml : resolvedXmlRef.current);
    if (!musicxml || !musicxml.trim() || !validationXml) {
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setSelectedTarget(null);
      setMeasureSelection([], null, null);
      return;
    }

    const revalidated = revalidateSelectionForXml(
      validationXml,
      selectedTargetRef.current,
      selectedMeasureNumberRef.current,
    );
    if (revalidated.target) {
      selectedTargetRef.current = revalidated.target;
      setSelectedTarget(revalidated.target);
      setMeasureSelection([], null, null);
    } else if (selectedMeasuresRef.current.length > 0) {
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setSelectedTarget(null);
      const validNums = getMusicXmlMeasureNumbers(validationXml);
      const retained = normalizeMeasureSelectionOrder(validNums, selectedMeasuresRef.current);
      if (retained.length > 0) {
        setMeasureSelection(
          retained,
          selectionAnchorMeasureRef.current,
          selectionFocusMeasureRef.current,
        );
      } else if (revalidated.measureNumber !== null) {
        setMeasureSelection([revalidated.measureNumber], revalidated.measureNumber, revalidated.measureNumber);
      } else {
        setMeasureSelection([], null, null);
      }
    } else if (revalidated.measureNumber !== null) {
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setSelectedTarget(null);
      setMeasureSelection([revalidated.measureNumber], revalidated.measureNumber, revalidated.measureNumber);
    } else {
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setSelectedTarget(null);
      setMeasureSelection([], null, null);
    }
  }, [musicxml, setMeasureSelection]);

  const cachedXmlForInfo = authoritativeXml ?? resolvedXml ?? musicxml ?? "";
  const noteInfo = useMemo(
    () => (selectedTarget && cachedXmlForInfo ? getXmlNoteInfo(cachedXmlForInfo, selectedTarget) : null),
    [cachedXmlForInfo, selectedTarget],
  );
  const chordSiblings = useMemo(
    () => (selectedTarget && cachedXmlForInfo ? getChordSiblingTargets(cachedXmlForInfo, selectedTarget) : []),
    [cachedXmlForInfo, selectedTarget],
  );

  useEffect(() => {
    if (!onSelectionStatusChange) return;
    const text = formatNotationSelectionReadout({
      selectedTarget,
      selectedMeasureNumber,
      selectedMeasures,
      currentDuration: noteInfo?.durationType ?? activeDuration,
      currentDotted: noteInfo ? noteInfo.dotted : activeDotted,
      keyFifths,
    });
    onSelectionStatusChange({ text, activeTupletActual });
  }, [
    onSelectionStatusChange,
    selectedTarget,
    selectedMeasureNumber,
    selectedMeasures,
    noteInfo,
    activeDuration,
    activeDotted,
    keyFifths,
    activeTupletActual,
  ]);

  useEffect(() => {
    if (engine !== "osmd" || isRendering || !selectedTarget || selectedTarget.pitchMidi === null || (!noteInputMode && !editMode)) {
      setSelectedDragAffordance(null);
      return;
    }
    const matched = findRenderedHitboxForTarget(selectedTarget);
    const scEl = scrollContainerRef.current;
    if (!matched || !scEl) {
      setSelectedDragAffordance(null);
      return;
    }
    const scRect = scEl.getBoundingClientRect();
    const noteRect = matched.el.getBoundingClientRect();
    setSelectedDragAffordance({
      x: Math.max(4, noteRect.left - scRect.left + scEl.scrollLeft + 10),
      y: Math.max(4, noteRect.top - scRect.top + scEl.scrollTop - 26),
      label: "Drag ↕ to change pitch",
    });
  }, [engine, isRendering, selectedTarget, noteInputMode, editMode]);

  const [playheadRect, setPlayheadRect] = useState<PlayheadRect>({
    visible: false,
    left: 0,
    top: 0,
    height: 80,
    systemIndex: 0,
  });

  const handleToggleChords = () => {
    const next = !effectiveShowChords;
    if (onToggleChordSymbols) {
      onToggleChordSymbols(next);
    } else {
      setLocalShowChords(next);
    }
  };

  const timeline = useMemo(
    () => buildMusicXmlTimeline(authoritativeXml ?? resolvedXml ?? musicxml, tempoBpm),
    [authoritativeXml, resolvedXml, musicxml, tempoBpm],
  );
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const refreshMeasureGeometryFromDom = useCallback(() => {
    const osmd = osmdRef.current;
    if (!osmd || !containerRef.current) return;
    const xmlForMapping =
      authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxmlRef.current;
    const { measureRects } = computeOsmdMeasureRects(
      osmd,
      containerRef.current,
      xmlForMapping,
      zoomRef.current,
    );
    measureRectsRef.current = measureRects;
    const activeMeasuresSet = new Set(selectedMeasuresRef.current);
    if (activeMeasuresSet.size === 0) {
      setSelectedMeasureRects((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const nextRects = measureRects.filter((r) => activeMeasuresSet.has(r.measureNumber));
    setSelectedMeasureRects((prev) => {
      if (
        prev.length === nextRects.length &&
        prev.every(
          (p, idx) =>
            p.measureNumber === nextRects[idx].measureNumber &&
            Math.abs(p.left - nextRects[idx].left) < 0.5 &&
            Math.abs(p.top - nextRects[idx].top) < 0.5 &&
            Math.abs(p.width - nextRects[idx].width) < 0.5 &&
            Math.abs(p.height - nextRects[idx].height) < 0.5,
        )
      ) {
        return prev;
      }
      return nextRects;
    });
  }, []);

  // Reflow OSMD notation smoothly when pane width changes (e.g. split-pane toggle, sidebar toggle, or window resize)
  useEffect(() => {
    if (engine !== "osmd") return;
    const el = scrollContainerRef.current;
    if (!el) return;
    let prevWidth = Math.round(el.getBoundingClientRect().width);
    let rafId: number | null = null;
    let windowTimerId: number | null = null;

    const performReflowAndReindex = (forceRender: boolean) => {
      const osmd = osmdRef.current;
      if (!osmd || !osmdContainerElRef.current?.isConnected) return;
      const savedTop = el.scrollTop;
      const savedLeft = el.scrollLeft;
      if (forceRender) {
        try {
          osmd.Zoom = zoomRef.current;
          osmd.render();
          indexRenderedScoreRef.current(osmd, timelineRef.current);
          syncCursorToSecondsRef.current(playheadSecRef.current, false, true);
        } catch {
          // Ignore transient resize render error
        }
      } else {
        refreshMeasureGeometryFromDom();
      }
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = savedTop;
        scrollContainerRef.current.scrollLeft = savedLeft;
      }
    };

    const scheduleReflow = (nextWidth: number) => {
      const widthChanged = nextWidth > 0 && Math.abs(nextWidth - prevWidth) >= 4;
      if (widthChanged) {
        prevWidth = nextWidth;
      }
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        performReflowAndReindex(widthChanged);
      });
    };

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
          const nextWidth = Math.round(
            entries[0]?.contentRect?.width ?? el.getBoundingClientRect().width,
          );
          scheduleReflow(nextWidth);
        })
        : null;
    observer?.observe(el);

    const onWindowResize = () => {
      if (windowTimerId !== null) window.clearTimeout(windowTimerId);
      windowTimerId = window.setTimeout(() => {
        windowTimerId = null;
        const curWidth = Math.round(el.getBoundingClientRect().width);
        const widthChanged = curWidth > 0 && Math.abs(curWidth - prevWidth) >= 4;
        if (widthChanged) prevWidth = curWidth;
        performReflowAndReindex(widthChanged);
      }, 60);
    };
    window.addEventListener("resize", onWindowResize);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (windowTimerId !== null) window.clearTimeout(windowTimerId);
      observer?.disconnect();
      window.removeEventListener("resize", onWindowResize);
    };
  }, [engine, refreshMeasureGeometryFromDom]);

  const clearNoteheadHighlights = () => {
    lastHighlightedSignatureRef.current = "";
    for (const item of highlightedSvgRef.current) {
      if (item.origFill === null) item.el.removeAttribute("fill");
      else item.el.setAttribute("fill", item.origFill);
    }
    highlightedSvgRef.current = [];
  };

  const clearSelectedHighlight = () => {
    for (const item of selectedSvgRef.current) {
      if (item.origFill === null) item.el.removeAttribute("fill");
      else item.el.setAttribute("fill", item.origFill);
      item.el.removeAttribute("data-selected-note");
    }
    for (const host of selectedHostElsRef.current) {
      host.removeAttribute("data-selected-notehead");
      if (host instanceof HTMLElement || host instanceof SVGElement) {
        (host as SVGElement).style.filter = "";
        (host as SVGElement).style.cursor = "";
      }
    }
    selectedSvgRef.current = [];
    selectedHostElsRef.current = [];
  };

  const applySelectedHighlightElements = (nodes: Element[]) => {
    clearSelectedHighlight();
    for (const node of nodes) {
      node.setAttribute("data-selected-notehead", "true");
      if (node instanceof HTMLElement || node instanceof SVGElement) {
        (node as SVGElement).style.filter = "drop-shadow(0 0 4px rgba(124, 58, 237, 0.55))";
        (node as SVGElement).style.cursor = "grab";
      }
      selectedHostElsRef.current.push(node);
      const els = Array.from(node.querySelectorAll("path, ellipse"));
      const targets = els.length > 0 ? els : [node];
      for (const el of targets) {
        selectedSvgRef.current.push({ el, origFill: el.getAttribute("fill") });
        el.setAttribute("fill", "#7c3aed");
        el.setAttribute("data-selected-note", "true");
      }
    }
  };

  const applySelectedHighlight = (node: Element) => {
    applySelectedHighlightElements([node]);
  };

  const findRenderedHitboxForTarget = (
    target: XmlNoteTarget,
    candidates: RenderedNoteHitbox[] = renderedNoteHitboxesRef.current,
  ): RenderedNoteHitbox | undefined => {
    if (target.noteId) {
      const byId = candidates.find((c) => c.target.noteId === target.noteId);
      if (byId) return byId;
    }
    return candidates.find(
      (c) =>
        c.target.partIndex === target.partIndex &&
        c.target.measureNumber === target.measureNumber &&
        Math.abs(c.target.onsetWhole - target.onsetWhole) < 0.025 &&
        c.target.pitchMidi === target.pitchMidi &&
        (target.staffNumber === undefined || c.target.staffNumber === target.staffNumber) &&
        (target.voice === undefined || c.target.voice === undefined || c.target.voice === target.voice),
    );
  };

  const computePlayheadGeometry = (osmd: OpenSheetMusicDisplay): PlayheadRect => {
    const cursorEl = osmd.cursor?.cursorElement;
    const containerEl = containerRef.current;
    if (!cursorEl || !containerEl) {
      return { visible: false, left: 0, top: 0, height: 80, systemIndex: 0 };
    }

    const cRect = containerEl.getBoundingClientRect();
    const kRect = cursorEl.getBoundingClientRect();
    const left =
      cRect.width > 0 && kRect.width >= 0 && kRect.left >= cRect.left - 2
        ? kRect.left - cRect.left
        : cursorEl.offsetLeft || 0;

    let top = cursorEl.offsetTop || 0;
    let height = cursorEl.offsetHeight || 96;
    let systemIndex = 0;

    try {
      const mIdx = (osmd.cursor.iterator as unknown as { CurrentMeasureIndex?: number })?.CurrentMeasureIndex ?? 0;
      const measureList = osmd.GraphicSheet?.MeasureList;
      const gm = measureList?.[mIdx]?.[0];
      const sys = (gm as unknown as {
        ParentMusicSystem?: {
          Id?: number;
          PositionAndShape?: { AbsolutePosition?: { y: number }; Size?: { height: number } };
        };
      })?.ParentMusicSystem;
      const scale = 10 * zoom;
      if (sys?.PositionAndShape?.AbsolutePosition && sys?.PositionAndShape?.Size) {
        top = sys.PositionAndShape.AbsolutePosition.y * scale;
        height = Math.max(40, sys.PositionAndShape.Size.height * scale);
        systemIndex = typeof sys.Id === "number" ? sys.Id : mIdx;
      } else {
        systemIndex = Math.floor(top / 160);
      }
    } catch {
      // Fallback to cursor element dimensions
    }

    return { visible: true, left, top, height, systemIndex };
  };

  const maybeAutoScroll = (geom: PlayheadRect) => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !followCursor || !isPlaying || !geom.visible) return;
    const now = performance.now();
    if (now < manualScrollPauseUntilRef.current) return;

    const enteredNewSystem = geom.systemIndex !== lastFollowedSystemRef.current;
    if (!enteredNewSystem && now - programmaticScrollAtRef.current < 300) {
      return;
    }
    const clientHeight = scroller.clientHeight;
    if (clientHeight <= 0) return;

    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + clientHeight;
    const sysTop = geom.top;
    const sysBottom = geom.top + geom.height;
    const outsideComfortZone = sysTop < viewTop + 16 || sysBottom > viewBottom - 16;

    if (enteredNewSystem || outsideComfortZone) {
      lastFollowedSystemRef.current = geom.systemIndex;
      programmaticScrollAtRef.current = now;
      const targetTop = Math.max(0, sysTop - 36);
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ top: targetTop, behavior: "smooth" });
      } else {
        scroller.scrollTop = targetTop;
      }
    }
  };

  const highlightNoteheadElement = (svgEl: Element, role: string, isMuted: boolean) => {
    if (isMuted) return;
    if (satbSoloVoice && role !== satbSoloVoice) return;
    const fillHex = SATB_SHEET_COLORS[role] || SATB_SHEET_COLORS.other;
    const noteheadTargets = svgEl.querySelectorAll("path, ellipse");
    const els = noteheadTargets.length > 0 ? Array.from(noteheadTargets) : [svgEl];
    for (const el of els) {
      highlightedSvgRef.current.push({ el, origFill: el.getAttribute("fill") });
      el.setAttribute("fill", fillHex);
    }
  };

  const resolveEventLeft = (ev: RenderedMusicalEvent): number | null => {
    if (ev.cachedLeft !== null) return ev.cachedLeft;
    const containerEl = containerRef.current;
    if (!containerEl) return null;
    const cRect = containerEl.getBoundingClientRect();
    if (cRect.width <= 0) return null;
    const xs: number[] = [];
    for (const nh of ev.noteheads) {
      const r = nh.svgEl.getBoundingClientRect();
      if (r.width > 0 || r.height > 0 || r.left > 0) {
        xs.push(r.left - cRect.left);
      }
    }
    if (xs.length === 0) return null;
    xs.sort((a, b) => a - b);
    // Shared musical X-position across simultaneous SATB noteheads (median avoids outlier accidentals/stems)
    const sharedX = xs[Math.floor(xs.length / 2)];
    ev.cachedLeft = sharedX;
    return sharedX;
  };

  const findRenderedEventIndex = (events: RenderedMusicalEvent[], sec: number): number => {
    if (events.length === 0) return -1;
    let lo = 0;
    let hi = events.length - 1;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (events[mid].onsetSec <= sec + 0.004) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  };

  const { sortedPlaybackNotes, maxPlaybackNoteDurSec } = useMemo(() => {
    if (notes.length === 0) {
      return { sortedPlaybackNotes: EMPTY_NOTES, maxPlaybackNoteDurSec: 0 };
    }
    const sorted = [...notes].sort((a, b) => a.onset_sec - b.onset_sec);
    let maxDur = 0;
    for (const n of sorted) {
      const d = n.offset_sec - n.onset_sec;
      if (d > maxDur) maxDur = d;
    }
    return { sortedPlaybackNotes: sorted, maxPlaybackNoteDurSec: maxDur };
  }, [notes]);

  const findSegmentAtSec = (
    segments: ReturnType<typeof buildMusicXmlTimeline>["segments"],
    sec: number,
  ) => {
    if (segments.length === 0) return undefined;
    let lo = 0;
    let hi = segments.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = segments[mid];
      if (sec < seg.secStart - 0.005) {
        hi = mid - 1;
      } else if (sec > seg.secEnd + 0.005) {
        lo = mid + 1;
      } else {
        return seg;
      }
    }
    return undefined;
  };

  const syncCursorToSeconds = useCallback(
    (rawSec: number, allowAutoScroll: boolean, force = false) => {
      const osmd = osmdRef.current;
      if (!osmd) return;
      const sec = playbackSequence ? mapPlaybackSecToPhysicalSec(playbackSequence, rawSec).physicalSec : rawSec;

      // Primary path: drive both SATB notehead highlighting and vertical playhead from canonical rendered events
      const renderedEvents = renderedEventsRef.current;
      if (renderedEvents.length > 0) {
        if (osmd.cursor?.cursorElement) {
          osmd.cursor.cursorElement.style.opacity = "0";
          osmd.cursor.cursorElement.style.pointerEvents = "none";
        }

        // Canonical active notes at `sec` via binary-search window (O(log N + active))
        const activeNoteIds = new Set<string>();
        if (sortedPlaybackNotes.length > 0) {
          const minOnset = sec - maxPlaybackNoteDurSec - 0.05;
          let lo = 0;
          let hi = sortedPlaybackNotes.length - 1;
          let firstIdx = sortedPlaybackNotes.length;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (sortedPlaybackNotes[mid].onset_sec >= minOnset) {
              firstIdx = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          for (let i = firstIdx; i < sortedPlaybackNotes.length; i++) {
            const n = sortedPlaybackNotes[i];
            if (n.onset_sec > sec + 0.004) break;
            if (sec < n.offset_sec) {
              activeNoteIds.add(n.id);
            }
          }
        }

        const evIdx = findRenderedEventIndex(renderedEvents, sec);
        const ev0 = evIdx >= 0 ? renderedEvents[evIdx] : renderedEvents[0];
        const nextSig =
          activeNoteIds.size > 0
            ? Array.from(activeNoteIds).join(",")
            : isPlaying && ev0 && sec < ev0.endSec
              ? `ev:${evIdx}`
              : "";

        if (force || sec <= 0.01 || evIdx !== lastSnapshotIdxRef.current || nextSig !== lastHighlightedSignatureRef.current) {
          if (nextSig !== lastHighlightedSignatureRef.current || force || sec <= 0.01) {
            clearNoteheadHighlights();
            if (activeNoteIds.size > 0) {
              // Binary search starting event for active sustained noteheads
              const startEvIdx = Math.max(
                0,
                findRenderedEventIndex(renderedEvents, sec - maxPlaybackNoteDurSec - 0.05),
              );
              const highlightedEls = new Set<Element>();
              for (let i = startEvIdx; i < renderedEvents.length; i++) {
                const ev = renderedEvents[i];
                if (ev.onsetSec > sec + 0.02) break;
                if (ev.endSec < sec - 0.02) continue;
                for (const nh of ev.noteheads) {
                  if (nh.noteId && activeNoteIds.has(nh.noteId) && !highlightedEls.has(nh.svgEl)) {
                    highlightedEls.add(nh.svgEl);
                    const track = tracks[nh.trackIndex];
                    const isMuted =
                      nh.role !== "other" ? Boolean(satbMutedVoices[nh.role]) : Boolean(track?.muted);
                    highlightNoteheadElement(nh.svgEl, nh.role, isMuted);
                  }
                }
              }
            } else if (isPlaying && ev0 && sec < ev0.endSec) {
              for (const nh of ev0.noteheads) {
                const track = tracks[nh.trackIndex];
                const isMuted =
                  nh.role !== "other" ? Boolean(satbMutedVoices[nh.role]) : Boolean(track?.muted);
                highlightNoteheadElement(nh.svgEl, nh.role, isMuted);
              }
            }
            lastHighlightedSignatureRef.current = nextSig;
          }
          lastSnapshotIdxRef.current = evIdx;
        }

        const activeSeg = findSegmentAtSec(timeline.segments, sec);
        const matchingMeasureRect = activeSeg
          ? measureRectByNumberRef.current.get(activeSeg.measureNumber) ??
          measureRectsRef.current.find((r) => r.measureIndex === activeSeg.measureIndex)
          : undefined;
        const ev0InActiveMeasure =
          !activeSeg ||
          (ev0.onsetSec >= activeSeg.secStart - 0.05 && ev0.onsetSec <= activeSeg.secEnd + 0.05);

        if (matchingMeasureRect && !ev0InActiveMeasure) {
          const geom: PlayheadRect = {
            visible: true,
            left: matchingMeasureRect.left + 8,
            top: matchingMeasureRect.top,
            height: matchingMeasureRect.height,
            systemIndex: matchingMeasureRect.measureIndex,
          };
          setPlayheadRect((prev) =>
            prev.visible === geom.visible &&
              prev.left === geom.left &&
              prev.top === geom.top &&
              prev.height === geom.height &&
              prev.systemIndex === geom.systemIndex
              ? prev
              : geom,
          );
          if (allowAutoScroll) {
            maybeAutoScroll(geom);
          }
          return;
        }

        const baseLeft = resolveEventLeft(ev0);
        if (baseLeft !== null) {
          let displayLeft = baseLeft;
          if (isPlaying && evIdx >= 0 && evIdx + 1 < renderedEvents.length) {
            const ev1 = renderedEvents[evIdx + 1];
            const nextLeft = resolveEventLeft(ev1);
            if (
              nextLeft !== null &&
              ev1.systemIndex === ev0.systemIndex &&
              nextLeft > baseLeft &&
              ev1.onsetSec > ev0.onsetSec + 1e-4
            ) {
              const frac = Math.max(0, Math.min(1, (sec - ev0.onsetSec) / (ev1.onsetSec - ev0.onsetSec)));
              displayLeft = baseLeft + frac * (nextLeft - baseLeft);
            }
          }

          const geom: PlayheadRect = {
            visible: true,
            left: displayLeft,
            top: ev0.top,
            height: ev0.height,
            systemIndex: ev0.systemIndex,
          };
          setPlayheadRect((prev) =>
            prev.visible === geom.visible &&
              prev.left === geom.left &&
              prev.top === geom.top &&
              prev.height === geom.height &&
              prev.systemIndex === geom.systemIndex
              ? prev
              : geom,
          );
          if (allowAutoScroll) {
            maybeAutoScroll(geom);
          }
          return;
        }
      }

      if (timeline.segments.length > 0 && measureRectsRef.current.length > 0) {
        const activeSeg = findSegmentAtSec(timeline.segments, sec);
        const matchingMeasureRect = activeSeg
          ? measureRectByNumberRef.current.get(activeSeg.measureNumber) ??
          measureRectsRef.current.find((r) => r.measureIndex === activeSeg.measureIndex)
          : undefined;
        if (matchingMeasureRect && sec > 0.01) {
          const segDur = Math.max(0.01, activeSeg!.secEnd - activeSeg!.secStart);
          const frac = Math.max(0, Math.min(0.9, (sec - activeSeg!.secStart) / segDur));
          const geom: PlayheadRect = {
            visible: true,
            left: matchingMeasureRect.left + 8 + frac * Math.max(8, matchingMeasureRect.width - 16),
            top: matchingMeasureRect.top,
            height: matchingMeasureRect.height,
            systemIndex: matchingMeasureRect.measureIndex,
          };
          setPlayheadRect((prev) =>
            prev.visible === geom.visible &&
              prev.left === geom.left &&
              prev.top === geom.top &&
              prev.height === geom.height &&
              prev.systemIndex === geom.systemIndex
              ? prev
              : geom,
          );
          if (allowAutoScroll) {
            maybeAutoScroll(geom);
          }
          return;
        }
      }

      // Fallback path when GraphicSheet.MeasureList has no rendered SVG entries (e.g. lightweight mocked OSMD tests)
      if (!osmd.cursor) return;
      const cursor = osmd.cursor;

      const snapshots = cursorSnapshotsRef.current;
      let targetWhole = timeSecToWholeNotes(timeline, sec, tempoBpm);
      let snapIdx = -1;
      if (snapshots.length > 1) {
        snapIdx = findCursorSnapshotIndex(snapshots, sec);
        if (snapIdx >= 0) {
          targetWhole = snapshots[snapIdx].osmdRealValue ?? snapshots[snapIdx].wholeNote;
        }
      }

      const stepChanged =
        force ||
        sec <= 0.01 ||
        snapIdx !== lastSnapshotIdxRef.current ||
        Math.abs(targetWhole - lastCursorWholeRef.current) >= 0.002;

      try {
        if (stepChanged) {
          if (!cursor.iterator) return;
          cursor.show();
          if (cursor.cursorElement) {
            cursor.cursorElement.style.opacity = "0";
            cursor.cursorElement.style.pointerEvents = "none";
          }

          const curReal = cursor.iterator.currentTimeStamp?.RealValue ?? 0;
          if (sec <= 0.01 || targetWhole < curReal - 0.001) {
            cursor.reset();
            if (sec <= 0.01) {
              lastFollowedSystemRef.current = -1;
            }
          }

          let guard = 0;
          while (
            !cursor.iterator.EndReached &&
            (cursor.iterator.currentTimeStamp?.RealValue ?? 0) < targetWhole - 0.004 &&
            guard < 4000
          ) {
            cursor.next();
            guard++;
          }
          cursor.update();
          lastCursorWholeRef.current = targetWhole;
          lastSnapshotIdxRef.current = snapIdx;

          clearNoteheadHighlights();
          const gNotes = typeof cursor.GNotesUnderCursor === "function" ? cursor.GNotesUnderCursor() : [];
          for (const gn of gNotes) {
            const svgEl =
              typeof (gn as unknown as { getSVGGElement?: () => Element | null }).getSVGGElement === "function"
                ? (gn as unknown as { getSVGGElement: () => Element | null }).getSVGGElement()
                : null;
            if (!svgEl) continue;

            const staffIdx =
              (gn as unknown as { sourceNote?: { ParentStaffEntry?: { ParentStaff?: { idInMusicSheet?: number } } } })
                .sourceNote?.ParentStaffEntry?.ParentStaff?.idInMusicSheet ?? 0;
            const track = tracks[staffIdx];
            const role = resolveTrackVoiceRole(track);
            const isMuted = role !== "other" ? Boolean(satbMutedVoices[role]) : Boolean(track?.muted);
            highlightNoteheadElement(svgEl, role, isMuted);
          }

          const baseGeom = computePlayheadGeometry(osmd);
          baseGeomRef.current = baseGeom;
          nextGeomRef.current = null;

          if (
            isPlaying &&
            snapIdx >= 0 &&
            snapIdx + 1 < snapshots.length &&
            typeof cursor.previous === "function" &&
            !cursor.iterator.EndReached
          ) {
            cursor.next();
            if (!cursor.iterator.EndReached) {
              cursor.update();
              nextGeomRef.current = computePlayheadGeometry(osmd);
            }
            cursor.previous();
            cursor.update();
          }
        }

        let displayGeom = baseGeomRef.current ?? computePlayheadGeometry(osmd);
        if (
          isPlaying &&
          allowAutoScroll &&
          snapIdx >= 0 &&
          snapIdx + 1 < snapshots.length &&
          baseGeomRef.current?.visible &&
          nextGeomRef.current?.visible
        ) {
          const s0 = snapshots[snapIdx];
          const s1 = snapshots[snapIdx + 1];
          const baseG = baseGeomRef.current;
          const nextG = nextGeomRef.current;
          if (s1.sec > s0.sec + 1e-4 && nextG.systemIndex === baseG.systemIndex && nextG.left > baseG.left) {
            const frac = Math.max(0, Math.min(1, (sec - s0.sec) / (s1.sec - s0.sec)));
            displayGeom = { ...baseG, left: baseG.left + frac * (nextG.left - baseG.left) };
          }
        }

        setPlayheadRect((prev) =>
          prev.visible === displayGeom.visible &&
            prev.left === displayGeom.left &&
            prev.top === displayGeom.top &&
            prev.height === displayGeom.height &&
            prev.systemIndex === displayGeom.systemIndex
            ? prev
            : displayGeom,
        );
        if (allowAutoScroll && stepChanged) {
          maybeAutoScroll(displayGeom);
        }
      } catch {
        // Ignore OSMD cursor boundary exceptions during re-render
      }
    },
    [
      sortedPlaybackNotes,
      maxPlaybackNoteDurSec,
      timeline,
      tempoBpm,
      tracks,
      satbMutedVoices,
      satbSoloVoice,
      followCursor,
      isPlaying,
      playbackSequence,
    ],
  );

  // Build OSMD iterator timeline & SVG notehead -> XmlNoteTarget map after render
  const indexRenderedScore = (osmd: OpenSheetMusicDisplay, activeTimeline: ReturnType<typeof buildMusicXmlTimeline>) => {
    const snapshots: OsmdCursorSnapshot[] = [];

    // Map each measure index and measure number to its actual start in whole notes on the audio timeline
    const measureStartByIndex = new Map<number, number>();
    const measureStartByNumber = new Map<number, number>();
    for (const seg of activeTimeline.segments) {
      if (typeof seg.measureIndex === "number" && !measureStartByIndex.has(seg.measureIndex)) {
        measureStartByIndex.set(seg.measureIndex, seg.wholeNoteStart);
      }
      if (!measureStartByNumber.has(seg.measureNumber)) {
        measureStartByNumber.set(seg.measureNumber, seg.wholeNoteStart);
      }
    }

    // Sorted unique MIDI note onset_sec values for direct audio timeline alignment
    const sortedOnsets = Array.from(
      new Set(notes.map((n) => n.onset_sec).filter((v) => Number.isFinite(v) && v >= 0)),
    ).sort((a, b) => a - b);

    const findNearestOnset = (sec: number): number | null => {
      if (sortedOnsets.length === 0) return null;
      let lo = 0;
      let hi = sortedOnsets.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sortedOnsets[mid] < sec) lo = mid + 1;
        else hi = mid;
      }
      let best = sortedOnsets[lo];
      if (lo > 0 && Math.abs(sortedOnsets[lo - 1] - sec) < Math.abs(best - sec)) {
        best = sortedOnsets[lo - 1];
      }
      return Math.abs(best - sec) <= 0.025 ? best : null;
    };

    if (osmd.cursor?.iterator) {
      try {
        osmd.cursor.reset();
        let prevReal = -1;
        let step = 0;
        let lastMeasureKey = "";
        let measureOriginRaw = 0;
        let firstSoundingIdx: number | null = null;

        while (!osmd.cursor.iterator.EndReached && step < 4000) {
          const iter = osmd.cursor.iterator as unknown as {
            currentTimeStamp?: { RealValue?: number };
            CurrentMeasureIndex?: number;
            CurrentMeasure?: {
              MeasureNumber?: number;
              AbsoluteTimestamp?: { RealValue?: number };
            };
            CurrentSourceMeasure?: {
              MeasureNumber?: number;
              AbsoluteTimestamp?: { RealValue?: number };
            };
            CurrentVoiceEntries?: Array<{
              Timestamp?: { RealValue?: number };
              ParentSourceStaffEntry?: {
                VerticalContainerParent?: {
                  ParentMeasure?: {
                    MeasureNumber?: number;
                    AbsoluteTimestamp?: { RealValue?: number };
                  };
                };
              };
            }>;
          };

          const rawReal = iter.currentTimeStamp?.RealValue ?? 0;
          if (step > 0 && rawReal <= prevReal) break; // Guard against mocked/non-advancing iterator

          const measureObj =
            iter.CurrentMeasure ??
            iter.CurrentSourceMeasure ??
            iter.CurrentVoiceEntries?.[0]?.ParentSourceStaffEntry?.VerticalContainerParent?.ParentMeasure;

          const mIdx = typeof iter.CurrentMeasureIndex === "number" ? iter.CurrentMeasureIndex : undefined;
          const mNum = typeof measureObj?.MeasureNumber === "number" ? measureObj.MeasureNumber : undefined;
          const measureKey = mNum !== undefined ? `n:${mNum}` : `i:${mIdx ?? ""}`;
          if (measureKey !== lastMeasureKey) {
            lastMeasureKey = measureKey;
            const absReal = measureObj?.AbsoluteTimestamp?.RealValue;
            // OSMD right-aligns Measure 0 pickup notes inside a full bar (e.g. rawReal=0.75 while absReal=0.0);
            // anchoring Measure 0 to its first cursor rawReal avoids a phantom 3-beat lead-in offset.
            measureOriginRaw =
              (mNum === 0 || mIdx === 0) && typeof absReal === "number"
                ? Math.max(absReal, rawReal)
                : typeof absReal === "number"
                  ? absReal
                  : rawReal;
          }

          const beatOffsetWhole = Math.max(0, rawReal - measureOriginRaw);

          const measureWholeStart =
            (mNum !== undefined ? measureStartByNumber.get(mNum) : undefined) ??
            (mIdx !== undefined ? measureStartByIndex.get(mIdx) : undefined) ??
            activeTimeline.totalWholeNotes;

          const scoreQuarter = wholeNotesToQuarterNotes(measureWholeStart + beatOffsetWhole);
          const scoreWhole = quarterNotesToWholeNotes(scoreQuarter);
          let sec = wholeNotesToTimeSec(activeTimeline, scoreWhole, tempoBpm);

          let hasSounding = true;
          if (typeof osmd.cursor.NotesUnderCursor === "function") {
            const notesUnder = osmd.cursor.NotesUnderCursor() as Array<{ isRest?: () => boolean; IsRest?: boolean }>;
            if (Array.isArray(notesUnder) && notesUnder.length > 0) {
              hasSounding = notesUnder.some((n) =>
                typeof n.isRest === "function" ? !n.isRest() : !n.IsRest,
              );
            }
          }
          if (hasSounding) {
            if (firstSoundingIdx === null) {
              firstSoundingIdx = snapshots.length;
            }
            const matchedOnset = findNearestOnset(sec);
            if (matchedOnset !== null) {
              sec = matchedOnset;
            }
          }

          snapshots.push({
            wholeNote: scoreWhole,
            osmdRealValue: rawReal,
            sec,
            stepIndex: step,
          });
          prevReal = rawReal;
          osmd.cursor.next();
          step++;
        }
        osmd.cursor.reset();

        // Normalize both sec and wholeNote against the first sounding note so playback starts at 0.0s
        if (snapshots.length > 0) {
          const anchor = snapshots[firstSoundingIdx ?? 0] ?? snapshots[0];
          const leadInSec = anchor.sec;
          const leadInWhole = anchor.wholeNote;
          if (leadInSec > 0 || leadInWhole > 0) {
            for (const snap of snapshots) {
              snap.sec = Math.max(0, snap.sec - leadInSec);
              snap.wholeNote = Math.max(0, snap.wholeNote - leadInWhole);
            }
          }
        }
      } catch {
        // Ignore iterator indexing errors
      }
    }
    cursorSnapshotsRef.current = snapshots;

    // Map rendered SVG notehead elements to XmlNoteTarget AND build canonical event -> SVG notehead index
    const newMap = new WeakMap<Element, XmlNoteTarget>();
    const newChordGroupMap = new WeakMap<Element, RenderedNoteHitbox[]>();
    const newHitboxes: RenderedNoteHitbox[] = [];
    const newChordHitboxes: ChordHitbox[] = [];
    const newLyricHitboxes: LyricHitbox[] = [];
    const newSpacingMap = new Map<string, number>();
    const containerRect = containerRef.current?.getBoundingClientRect();
    const xmlForMeasureMapping =
      authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxmlRef.current;
    const {
      measureRects,
      measureIdentityByRow,
      pageTransforms,
    } = computeOsmdMeasureRects(osmd, containerRef.current, xmlForMeasureMapping, zoom);
    const measureRectByNumber = new Map<number, MeasureBoundingRect>();
    for (const r of measureRects) {
      if (!measureRectByNumber.has(r.measureNumber)) {
        measureRectByNumber.set(r.measureNumber, r);
      }
    }
    const staffMapping = buildStaffIndexMapping(resolvedXml ?? musicxml);
    const eventBuckets = new Map<number, RenderedMusicalEvent>();
    const usedNoteIds = new Set<string>();
    const notesByPitch = new Map<number, ScoreNote[]>();
    for (const n of notes) {
      if (!notesByPitch.has(n.pitch_midi)) notesByPitch.set(n.pitch_midi, []);
      notesByPitch.get(n.pitch_midi)!.push(n);
    }
    for (const list of notesByPitch.values()) {
      list.sort((a, b) => a.onset_sec - b.onset_sec || a.track_index - b.track_index);
    }

    try {
      const measureList = osmd.GraphicSheet?.MeasureList;
      if (Array.isArray(measureList)) {
        const scale = 10 * zoom;
        for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
          const row = measureList[mIdx];
          if (!Array.isArray(row)) continue;

          // Compute measure's first staffEntry timestamp across all staves to anchor Measure 0 pickups cleanly
          let firstSeWholeInMeasure: number | null = null;
          let measureAbsWhole: number | null = null;
          for (let sIdx = 0; sIdx < row.length; sIdx++) {
            const gm = row[sIdx] as unknown as {
              parentSourceMeasure?: { AbsoluteTimestamp?: { RealValue?: number } };
              staffEntries?: Array<{ getAbsoluteTimestamp?: () => { RealValue?: number } }>;
            };
            if (measureAbsWhole === null && typeof gm?.parentSourceMeasure?.AbsoluteTimestamp?.RealValue === "number") {
              measureAbsWhole = gm.parentSourceMeasure.AbsoluteTimestamp.RealValue;
            }
            for (const se of gm?.staffEntries || []) {
              const t = se.getAbsoluteTimestamp?.()?.RealValue;
              if (typeof t === "number" && (firstSeWholeInMeasure === null || t < firstSeWholeInMeasure)) {
                firstSeWholeInMeasure = t;
              }
            }
          }
          const measureOriginWhole =
            mIdx === 0 && activeTimeline.hasPickup && firstSeWholeInMeasure !== null
              ? firstSeWholeInMeasure
              : measureAbsWhole ?? firstSeWholeInMeasure ?? 0;

          for (let sIdx = 0; sIdx < row.length; sIdx++) {
            const gm = row[sIdx] as unknown as {
              MeasureNumber?: number;
              parentSourceMeasure?: { MeasureNumber?: number };
              ParentMusicSystem?: {
                Id?: number;
                PositionAndShape?: { AbsolutePosition?: { y: number }; Size?: { height: number } };
              };
              staffEntries?: Array<{
                getAbsoluteTimestamp?: () => { RealValue?: number };
                graphicalVoiceEntries?: Array<{
                  notes?: Array<{
                    getSVGGElement?: () => Element | null;
                    sourceNote?: {
                      Pitch?: { halfTone?: number };
                      isRest?: () => boolean;
                      ParentStaffEntry?: { ParentStaff?: { idInMusicSheet?: number } };
                    };
                  }>;
                }>;
              }>;
            };
            if (!gm) continue;
            const identity = measureIdentityByRow[mIdx];
            const mNum =
              identity?.measureNumber ??
              gm.MeasureNumber ??
              gm.parentSourceMeasure?.MeasureNumber ??
              mIdx + 1;
            const resolvedMeasureIndex = identity?.measureIndex ?? mIdx;
            const staffLoc = staffMapping[sIdx] ?? { partIndex: sIdx, staffNumber: 1 };
            const gmShape = (gm as unknown as {
              PositionAndShape?: {
                AbsolutePosition?: { x?: number; y?: number };
                Size?: { width?: number; height?: number };
              };
              ParentMusicSystem?: {
                Id?: number;
                Parent?: { PageNumber?: number };
                PositionAndShape?: { AbsolutePosition?: { y: number }; Size?: { height: number } };
              };
              ParentStaffLine?: {
                ParentMusicSystem?: { Parent?: { PageNumber?: number } };
              };
              staffLines?: Array<{ PositionAndShape?: { AbsolutePosition?: { y: number } } }>;
            });
            if (!Array.isArray(gm.staffEntries)) continue;
            let detectedSpacingPx = 10 * zoom;
            const staffLines = gmShape?.staffLines;
            if (Array.isArray(staffLines) && staffLines.length >= 2) {
              const y0 = staffLines[0]?.PositionAndShape?.AbsolutePosition?.y;
              const y1 = staffLines[1]?.PositionAndShape?.AbsolutePosition?.y;
              if (typeof y0 === "number" && typeof y1 === "number" && Math.abs(y1 - y0) > 0.1) {
                detectedSpacingPx = Math.abs(y1 - y0) * scale;
              }
            } else if (typeof gmShape?.PositionAndShape?.Size?.height === "number" && gmShape.PositionAndShape.Size.height > 1) {
              detectedSpacingPx = (gmShape.PositionAndShape.Size.height / 4) * scale;
            }
            newSpacingMap.set(
              `${staffLoc.partIndex}:${staffLoc.staffNumber}`,
              Math.max(6, Math.min(24, detectedSpacingPx)),
            );

            const mWholeStart =
              measureStartByIndex.get(resolvedMeasureIndex) ?? measureStartByNumber.get(mNum) ?? 0;
            const sys = gmShape.ParentMusicSystem;
            const gmPageNum =
              sys?.Parent?.PageNumber ?? gmShape.ParentStaffLine?.ParentMusicSystem?.Parent?.PageNumber ?? 1;
            const pageTx = pageTransforms.get(gmPageNum);
            const sysTopUnits = sys?.PositionAndShape?.AbsolutePosition?.y;
            const sysHeightUnits = sys?.PositionAndShape?.Size?.height;
            const sysTop =
              typeof sysTopUnits === "number"
                ? pageTx?.hasSvgMapping
                  ? pageTx.toLocalY(sysTopUnits * 10)
                  : sysTopUnits * scale
                : 0;
            const sysHeight =
              typeof sysHeightUnits === "number"
                ? Math.max(40, sysHeightUnits * 10 * (pageTx?.hasSvgMapping ? pageTx.scaleY : zoom))
                : 120;
            const sysIdx = typeof sys?.Id === "number" ? sys.Id : mIdx;

            for (const se of gm.staffEntries) {
              const rawOnsetWhole = se.getAbsoluteTimestamp?.()?.RealValue ?? 0;
              const beatOffsetWhole = Math.max(0, rawOnsetWhole - measureOriginWhole);
              const scoreWhole = mWholeStart + beatOffsetWhole;
              const timelineSec = wholeNotesToTimeSec(activeTimeline, scoreWhole, tempoBpm);

              const seGraphicalExt = se as unknown as {
                graphicalChordContainers?: Array<{
                  GraphicalLabel?: {
                    Label?: { text?: string };
                    PositionAndShape?: { AbsolutePosition?: { x?: number; y?: number }; Size?: { width?: number; height?: number } };
                    SVGNode?: Element;
                  };
                }>;
                LyricsEntries?: Array<{
                  LyricsEntry?: { Text?: string; VerseNumber?: number };
                  GraphicalLabel?: {
                    Label?: { text?: string };
                    PositionAndShape?: { AbsolutePosition?: { x?: number; y?: number }; Size?: { width?: number; height?: number } };
                    SVGNode?: Element;
                  };
                }>;
              };

              for (const gChord of seGraphicalExt.graphicalChordContainers || []) {
                const gl = gChord?.GraphicalLabel;
                const symText = (gl?.Label?.text || "").trim();
                const svgNode = gl?.SVGNode ?? null;
                let left = (gl?.PositionAndShape?.AbsolutePosition?.x ?? 0) * scale;
                let top = (gl?.PositionAndShape?.AbsolutePosition?.y ?? 0) * scale;
                let width = Math.max(16, (gl?.PositionAndShape?.Size?.width ?? 2.4) * scale);
                let height = Math.max(14, (gl?.PositionAndShape?.Size?.height ?? 1.6) * scale);
                if (svgNode && containerRect && typeof svgNode.getBoundingClientRect === "function") {
                  const r = svgNode.getBoundingClientRect();
                  if (r.width > 0 || r.height > 0) {
                    left = r.left - containerRect.left;
                    top = r.top - containerRect.top;
                    width = Math.max(16, r.width);
                    height = Math.max(14, r.height);
                  }
                }
                if (svgNode instanceof SVGElement || svgNode instanceof HTMLElement) {
                  svgNode.setAttribute("data-mxml-chord", symText);
                  svgNode.style.pointerEvents = "all";
                  svgNode.style.cursor = "pointer";
                }
                if (symText) {
                  newChordHitboxes.push({
                    el: svgNode,
                    measureNumber: mNum,
                    onsetWhole: scoreWhole,
                    partIndex: staffLoc.partIndex,
                    symbol: symText,
                    left,
                    top,
                    width,
                    height,
                  });
                }
              }

              let firstPitchedMidi: number | null = null;
              for (const gve of se.graphicalVoiceEntries || []) {
                for (const gn of gve.notes || []) {
                  const isR = typeof gn.sourceNote?.isRest === "function" ? gn.sourceNote.isRest() : false;
                  const ht = gn.sourceNote?.Pitch?.halfTone;
                  if (!isR && typeof ht === "number") {
                    firstPitchedMidi = ht + 12;
                    break;
                  }
                }
                if (firstPitchedMidi !== null) break;
              }
              const fallbackSeTarget: XmlNoteTarget = {
                partIndex: staffLoc.partIndex,
                measureNumber: mNum,
                onsetWhole: scoreWhole,
                pitchMidi: firstPitchedMidi,
                staffNumber: staffLoc.staffNumber,
              };
              for (const gLyr of seGraphicalExt.LyricsEntries || []) {
                const gl = gLyr?.GraphicalLabel;
                const lyrText = (gLyr?.LyricsEntry?.Text ?? gl?.Label?.text ?? "").trim();
                const rawVerse = gLyr?.LyricsEntry?.VerseNumber ?? 1;
                const verse = (rawVerse === 2 || rawVerse === 3 ? rawVerse : 1) as LyricVerseNumber;
                const svgNode = gl?.SVGNode ?? null;
                let left = (gl?.PositionAndShape?.AbsolutePosition?.x ?? 0) * scale;
                let top = (gl?.PositionAndShape?.AbsolutePosition?.y ?? 0) * scale;
                let width = Math.max(16, (gl?.PositionAndShape?.Size?.width ?? 2.4) * scale);
                let height = Math.max(14, (gl?.PositionAndShape?.Size?.height ?? 1.6) * scale);
                if (svgNode && containerRect && typeof svgNode.getBoundingClientRect === "function") {
                  const r = svgNode.getBoundingClientRect();
                  if (r.width > 0 || r.height > 0) {
                    left = r.left - containerRect.left;
                    top = r.top - containerRect.top;
                    width = Math.max(16, r.width);
                    height = Math.max(14, r.height);
                  }
                }
                if (svgNode instanceof SVGElement || svgNode instanceof HTMLElement) {
                  svgNode.setAttribute("data-mxml-lyric", lyrText);
                  svgNode.style.pointerEvents = "all";
                  svgNode.style.cursor = "pointer";
                }
                if (lyrText) {
                  newLyricHitboxes.push({
                    el: svgNode,
                    target: fallbackSeTarget,
                    verse,
                    text: lyrText,
                    left,
                    top,
                    width,
                    height,
                  });
                }
              }

              let gveIdx = 0;
              for (const gve of se.graphicalVoiceEntries || []) {
                const voiceEntryIndex = gveIdx++;
                let gveNoteIdx = 0;
                for (const gn of gve.notes || []) {
                  const noteIdxInEntry = gveNoteIdx++;
                  const svgEl = gn.getSVGGElement?.();
                  if (!svgEl) continue;
                  const isRest = typeof gn.sourceNote?.isRest === "function" ? gn.sourceNote.isRest() : false;
                  const halfTone = gn.sourceNote?.Pitch?.halfTone;
                  const midi = typeof halfTone === "number" ? halfTone + 12 : null;

                  const gnExt = gn as unknown as {
                    getNoteheadSVGs?: () => Element[];
                    vfnoteIndex?: number;
                    sourceNote?: {
                      ParentVoiceEntry?: { ParentVoice?: { VoiceId?: number } };
                    };
                  };
                  const rawVoiceId = gnExt.sourceNote?.ParentVoiceEntry?.ParentVoice?.VoiceId;
                  const voiceStr =
                    typeof rawVoiceId === "number" && Number.isFinite(rawVoiceId)
                      ? String(rawVoiceId)
                      : undefined;
                  const headIdx =
                    typeof gnExt.vfnoteIndex === "number" && gnExt.vfnoteIndex >= 0
                      ? gnExt.vfnoteIndex
                      : noteIdxInEntry;
                  const voiceEntryKey = `p${staffLoc.partIndex}:m${mNum}:s${staffLoc.staffNumber}:ve${voiceEntryIndex}:o${Math.round(scoreWhole * 1000)}`;
                  const stableId = `${voiceEntryKey}:n${headIdx}:p${midi ?? "rest"}`;
                  const target: XmlNoteTarget = {
                    partIndex: staffLoc.partIndex,
                    measureNumber: mNum,
                    onsetWhole: scoreWhole,
                    pitchMidi: midi,
                    staffNumber: staffLoc.staffNumber,
                    ...(voiceStr ? { voice: voiceStr } : {}),
                    noteId: stableId,
                  };

                  const explicitHeads =
                    typeof gnExt.getNoteheadSVGs === "function" ? gnExt.getNoteheadSVGs() : [];
                  const fallbackHeads = Array.from(svgEl.querySelectorAll("g.vf-notehead"));
                  let specificHeadEl: Element | null = null;
                  if (explicitHeads.length === 1) {
                    specificHeadEl = explicitHeads[0] ?? null;
                  } else if (explicitHeads.length > 1) {
                    specificHeadEl =
                      explicitHeads[headIdx] ?? explicitHeads[noteIdxInEntry] ?? null;
                  } else if (fallbackHeads.length > 0) {
                    specificHeadEl =
                      fallbackHeads[headIdx] ??
                      fallbackHeads[noteIdxInEntry] ??
                      (!isRest && fallbackHeads.length === 1 ? fallbackHeads[0] : null);
                  }
                  if (specificHeadEl && newMap.has(specificHeadEl)) {
                    const candidatePool =
                      explicitHeads.length > 0 ? explicitHeads : fallbackHeads;
                    specificHeadEl =
                      candidatePool.find((h) => !newMap.has(h)) ?? null;
                  }

                  if (specificHeadEl) {
                    newMap.set(specificHeadEl, target);
                    specificHeadEl.setAttribute("data-mxml-note", "true");
                    specificHeadEl.setAttribute("data-mxml-note-id", stableId);
                    specificHeadEl.setAttribute("data-mxml-measure", String(mNum));
                    specificHeadEl.setAttribute("data-mxml-voice-entry", voiceEntryKey);
                    specificHeadEl.setAttribute("data-mxml-note-index", String(headIdx));
                    specificHeadEl.setAttribute("data-mxml-pitch", midi !== null ? String(midi) : "rest");
                    specificHeadEl.setAttribute("data-mxml-staff", String(staffLoc.staffNumber));
                    if (specificHeadEl instanceof SVGElement || specificHeadEl instanceof HTMLElement) {
                      specificHeadEl.style.pointerEvents = "all";
                      specificHeadEl.style.cursor = "pointer";
                    }
                    const hb: RenderedNoteHitbox = {
                      el: specificHeadEl,
                      target,
                      parentStaveNoteEl: svgEl,
                      voiceEntryKey,
                      headIndex: headIdx,
                      isRest,
                    };
                    newHitboxes.push(hb);
                    const group = newChordGroupMap.get(svgEl) ?? [];
                    group.push(hb);
                    newChordGroupMap.set(svgEl, group);
                  }
                  if (!newMap.has(svgEl)) {
                    newMap.set(svgEl, target);
                    svgEl.setAttribute("data-mxml-note", "true");
                    if (svgEl instanceof SVGElement || svgEl instanceof HTMLElement) {
                      svgEl.style.pointerEvents = "all";
                      svgEl.style.cursor = "pointer";
                    }
                    if (!specificHeadEl) {
                      const hb: RenderedNoteHitbox = {
                        el: svgEl,
                        target,
                        parentStaveNoteEl: svgEl,
                        voiceEntryKey,
                        headIndex: headIdx,
                        isRest,
                      };
                      newHitboxes.push(hb);
                      const group = newChordGroupMap.get(svgEl) ?? [];
                      group.push(hb);
                      newChordGroupMap.set(svgEl, group);
                    }
                  }

                  if (isRest) continue;

                  // Match rendered SVG notehead to canonical ScoreNote
                  let matchedNote: ScoreNote | null = null;
                  if (midi !== null) {
                    const candidates = notesByPitch.get(midi) || [];
                    let bestDist = Infinity;
                    for (const cand of candidates) {
                      if (usedNoteIds.has(cand.id)) continue;
                      const d = Math.abs(cand.onset_sec - timelineSec);
                      const trackPenalty = cand.track_index === sIdx ? 0 : 0.005;
                      if (d <= 0.35 && d + trackPenalty < bestDist) {
                        bestDist = d + trackPenalty;
                        matchedNote = cand;
                      }
                    }
                    if (matchedNote) {
                      usedNoteIds.add(matchedNote.id);
                    }
                  }

                  const canonicalOnset = matchedNote ? matchedNote.onset_sec : timelineSec;
                  const canonicalEnd = matchedNote ? matchedNote.offset_sec : timelineSec + 0.25;
                  const bucketKey = Math.round(canonicalOnset * 1000);
                  const staffId = gn.sourceNote?.ParentStaffEntry?.ParentStaff?.idInMusicSheet ?? sIdx;
                  const track = tracks[matchedNote ? matchedNote.track_index : staffId] ?? tracks[staffId];
                  const role = resolveTrackVoiceRole(track);

                  if (!eventBuckets.has(bucketKey)) {
                    eventBuckets.set(bucketKey, {
                      onsetSec: canonicalOnset,
                      endSec: canonicalEnd,
                      systemIndex: sysIdx,
                      top: sysTop,
                      height: sysHeight,
                      noteheads: [],
                      noteIds: new Set<string>(),
                      cachedLeft: null,
                    });
                  }
                  const bucket = eventBuckets.get(bucketKey)!;
                  bucket.endSec = Math.max(bucket.endSec, canonicalEnd);
                  if (matchedNote) bucket.noteIds.add(matchedNote.id);
                  bucket.noteheads.push({
                    svgEl,
                    role,
                    trackIndex: matchedNote ? matchedNote.track_index : staffId,
                    pitchMidi: midi,
                    noteId: matchedNote ? matchedNote.id : null,
                  });
                }
              }
            }
          }
        }
      }
    } catch {
      // Ignore graphic indexing errors
    }
    // Index explicit SVG chord / lyric markers rendered in DOM (used by tests & SVG text fallbacks)
    if (containerRef.current && containerRect) {
      for (const el of Array.from(containerRef.current.querySelectorAll("[data-chord-symbol]"))) {
        if (newChordHitboxes.some((c) => c.el === el)) continue;
        const r = el.getBoundingClientRect();
        const mNum = Number.parseInt(el.getAttribute("data-measure") || "1", 10) || 1;
        const onsetWhole = Number.parseFloat(el.getAttribute("data-onset-whole") || "");
        const measureSeg = activeTimeline.segments.find((s) => s.measureNumber === mNum);
        newChordHitboxes.push({
          el,
          measureNumber: mNum,
          onsetWhole: Number.isFinite(onsetWhole) ? onsetWhole : measureSeg?.wholeNoteStart ?? 0,
          partIndex: Number.parseInt(el.getAttribute("data-part-index") || "0", 10) || 0,
          symbol: (el.getAttribute("data-chord-symbol") || el.textContent || "").trim(),
          left: r.left - containerRect.left,
          top: r.top - containerRect.top,
          width: Math.max(16, r.width),
          height: Math.max(14, r.height),
        });
      }
      for (const el of Array.from(containerRef.current.querySelectorAll("[data-lyric-text]"))) {
        if (newLyricHitboxes.some((l) => l.el === el)) continue;
        const r = el.getBoundingClientRect();
        const mNum = Number.parseInt(el.getAttribute("data-measure") || "1", 10) || 1;
        const onsetWhole = Number.parseFloat(el.getAttribute("data-onset-whole") || "0") || 0;
        const pitchMidiRaw = Number.parseInt(el.getAttribute("data-pitch-midi") || "", 10);
        const verseRaw = Number.parseInt(el.getAttribute("data-lyric-verse") || "1", 10);
        const verse = (verseRaw === 2 || verseRaw === 3 ? verseRaw : 1) as LyricVerseNumber;
        newLyricHitboxes.push({
          el,
          target: {
            partIndex: Number.parseInt(el.getAttribute("data-part-index") || "0", 10) || 0,
            measureNumber: mNum,
            onsetWhole,
            pitchMidi: Number.isFinite(pitchMidiRaw) ? pitchMidiRaw : null,
            staffNumber: Number.parseInt(el.getAttribute("data-staff") || "1", 10) || 1,
          },
          verse,
          text: (el.getAttribute("data-lyric-text") || el.textContent || "").trim(),
          left: r.left - containerRect.left,
          top: r.top - containerRect.top,
          width: Math.max(16, r.width),
          height: Math.max(14, r.height),
        });
      }
    }

    // Index rendered OSMD tempo / metronome markings (StaveTempo & GraphicalInstantaneousTempoExpression)
    const newTempoHitboxes: TempoHitbox[] = [];
    if (containerRef.current) {
      const xmlTempos = extractTempoMarkingsFromXml(
        lastEditedXmlRef.current ?? musicxml ?? resolvedXml,
      );
      const seenTempoEls = new Set<Element>();
      const registerTempoElement = (
        el: Element,
        fallbackIndex: number,
        explicitMeasure?: number,
        explicitBpm?: number,
      ) => {
        if (seenTempoEls.has(el)) return;
        seenTempoEls.add(el);
        const xmlMatch =
          (explicitMeasure !== undefined
            ? xmlTempos.find((t) => t.measureNumber === explicitMeasure)
            : undefined) ?? xmlTempos[fallbackIndex];
        const attrMeasure = Number.parseInt(el.getAttribute("data-tempo-measure") || "", 10);
        const attrBpm = Number.parseFloat(el.getAttribute("data-tempo-bpm") || "");
        const resolvedMeasure =
          explicitMeasure ??
          (Number.isFinite(attrMeasure) ? attrMeasure : undefined) ??
          xmlMatch?.measureNumber ??
          1;
        const resolvedBpm = clampTempoBpm(
          explicitBpm ??
          (Number.isFinite(attrBpm) ? attrBpm : undefined) ??
          xmlMatch?.bpm ??
          tempoBpm,
          tempoBpm,
        );

        const mBounds = measureRectByNumber.get(resolvedMeasure);
        let left = mBounds ? mBounds.left : 18;
        let top = mBounds ? Math.max(8, mBounds.top - 28) : 14;
        let width = 64;
        let height = 22;

        if (containerRect && typeof el.getBoundingClientRect === "function") {
          const r = el.getBoundingClientRect();
          if (r.width > 0 || r.height > 0) {
            left = r.left - containerRect.left;
            top = r.top - containerRect.top;
            width = Math.max(36, r.width);
            height = Math.max(18, r.height);
          }
        }

        el.setAttribute("data-tempo-marking", "true");
        el.setAttribute("data-tempo-measure", String(resolvedMeasure));
        el.setAttribute("data-tempo-bpm", String(resolvedBpm));
        if (el instanceof SVGElement || el instanceof HTMLElement) {
          el.style.pointerEvents = "all";
          el.style.cursor = "pointer";
        }
        newTempoHitboxes.push({
          el,
          measureNumber: resolvedMeasure,
          bpm: resolvedBpm,
          left,
          top,
          width,
          height,
        });
      };

      const graphicPages = (
        osmd.GraphicSheet as unknown as {
          MusicPages?: Array<{
            MusicSystems?: Array<{
              StaffLines?: Array<{
                AbstractExpressions?: Array<{
                  GraphicalLabel?: { SVGNode?: Element };
                  Label?: { SVGNode?: Element };
                  SourceExpression?: { TempoInBpm?: number };
                  parentMeasure?: { MeasureNumber?: number };
                }>;
              }>;
            }>;
          }>;
        }
      )?.MusicPages;

      if (Array.isArray(graphicPages)) {
        for (const page of graphicPages) {
          for (const sys of page?.MusicSystems || []) {
            for (const sl of sys?.StaffLines || []) {
              for (const expr of sl?.AbstractExpressions || []) {
                const svgNode = expr?.GraphicalLabel?.SVGNode ?? expr?.Label?.SVGNode;
                const exprBpm = expr?.SourceExpression?.TempoInBpm;
                const exprMeasure = expr?.parentMeasure?.MeasureNumber;
                if (
                  svgNode instanceof Element &&
                  (typeof exprBpm === "number" ||
                    svgNode.classList?.contains("vf-stavetempo") ||
                    svgNode.hasAttribute("data-tempo-marking"))
                ) {
                  registerTempoElement(svgNode, newTempoHitboxes.length, exprMeasure, exprBpm);
                }
              }
            }
          }
        }
      }

      for (const el of Array.from(
        containerRef.current.querySelectorAll("g.vf-stavetempo, [data-tempo-marking]"),
      )) {
        registerTempoElement(el, newTempoHitboxes.length);
      }
    }

    svgNoteTargetMapRef.current = newMap;
    chordGroupMapRef.current = newChordGroupMap;
    renderedNoteHitboxesRef.current = newHitboxes;
    chordHitboxesRef.current = newChordHitboxes;
    lyricHitboxesRef.current = newLyricHitboxes;
    tempoHitboxesRef.current = newTempoHitboxes;
    staffLineSpacingMapRef.current = newSpacingMap;
    measureRectsRef.current = measureRects;
    measureRectByNumberRef.current = measureRectByNumber;
    const activeMeasuresSet = new Set(selectedMeasuresRef.current);
    if (activeMeasuresSet.size > 0) {
      setSelectedMeasureRects(
        measureRects.filter((r) => activeMeasuresSet.has(r.measureNumber)),
      );
    } else {
      setSelectedMeasureRects([]);
    }
    renderedEventsRef.current = Array.from(eventBuckets.values()).sort(
      (a, b) => a.onsetSec - b.onsetSec,
    );

    const activeSel = selectedTargetRef.current;
    if (activeSel && containerRef.current) {
      const candidates: RenderedNoteHitbox[] =
        newHitboxes.length > 0
          ? newHitboxes
          : Array.from(containerRef.current.querySelectorAll('[data-mxml-note="true"]'))
            .map((el) => {
              const t = newMap.get(el);
              if (!t) return null;
              return {
                el,
                target: t,
                parentStaveNoteEl: el.closest("g.vf-stavenote"),
                voiceEntryKey: el.getAttribute("data-mxml-voice-entry") || "",
                headIndex: Number.parseInt(el.getAttribute("data-mxml-note-index") || "0", 10) || 0,
                isRest: t.pitchMidi === null,
              };
            })
            .filter((item): item is RenderedNoteHitbox => Boolean(item));
      const matched = findRenderedHitboxForTarget(activeSel, candidates);
      if (matched) {
        applySelectedHighlight(matched.el);
      }
    }
  };

  const indexRenderedScoreRef = useRef(indexRenderedScore);
  indexRenderedScoreRef.current = indexRenderedScore;

  const disposeOsmdInstance = useCallback((preserveMeasureSelection = false) => {
    clearNoteheadHighlights();
    clearSelectedHighlight();
    try {
      (osmdRef.current as unknown as { Dispose?: () => void } | null)?.Dispose?.();
    } catch {
      // Ignore dispose errors
    }
    osmdRef.current = null;
    osmdContainerElRef.current = null;
    if (containerRef.current) {
      containerRef.current.innerHTML = "";
    }
    renderedEventsRef.current = [];
    svgNoteTargetMapRef.current = new WeakMap();
    chordGroupMapRef.current = new WeakMap();
    renderedNoteHitboxesRef.current = [];
    chordHitboxesRef.current = [];
    lyricHitboxesRef.current = [];
    tempoHitboxesRef.current = [];
    staffLineSpacingMapRef.current = new Map();
    measureRectsRef.current = [];
    if (!preserveMeasureSelection) {
      setMeasureSelection([], null, null);
    }
    setMarqueeRect(null);
    setInlineChordSession(null);
    setInlineLyricSession(null);
    setInlineTempoSession(null);
    cursorSnapshotsRef.current = [];
    baseGeomRef.current = null;
    nextGeomRef.current = null;
    lastCursorWholeRef.current = -1;
    lastSnapshotIdxRef.current = -1;
    lastFollowedSystemRef.current = -1;
  }, [setMeasureSelection]);

  useEffect(() => {
    const gen = ++osmdRenderGenRef.current;

    if (engine === "alphatab") {
      disposeOsmdInstance(true);
      setIsRendering(false);
      return;
    }

    const normalized = normalizeScorePayload(musicxml, effectiveShowChords, { scoreTitle });
    if (normalized.kind === "empty") {
      disposeOsmdInstance();
      setResolvedXml(null);
      setRenderError(null);
      setPayloadStatus("empty");
      setIsRendering(false);
      return;
    }
    if (normalized.kind === "compressed_mxl" || normalized.kind === "invalid") {
      console.warn("[SheetMusicViewer] Unsupported score payload:", normalized.kind);
      disposeOsmdInstance();
      setResolvedXml(null);
      setRenderError(normalized.message);
      setPayloadStatus("error");
      setIsRendering(false);
      return;
    }

    let cancelled = false;
    setRenderError(null);
    setIsRendering(true);
    setPayloadStatus("loading");

    const isStale = () => cancelled || gen !== osmdRenderGenRef.current;

    const renderScore = async () => {
      try {
        let displayXml: string;
        if (normalized.kind === "url") {
          const { accessToken } = getStoredTokens();
          const headers: Record<string, string> = {};
          if (accessToken && normalized.url.startsWith("/")) {
            headers.Authorization = `Bearer ${accessToken}`;
          }
          const resp = await fetch(normalized.url, { headers });
          if (!resp.ok) {
            throw new Error(`Failed to retrieve sheet music (${resp.status}).`);
          }
          const contentType = (resp.headers.get("content-type") || "").toLowerCase();
          if (contentType.includes("application/vnd.recordare.musicxml") && !contentType.includes("+xml")) {
            throw new Error("Compressed .mxl score cannot be loaded directly in browser notation.");
          }
          const fetchedText = await resp.text();
          const reNormalized = normalizeScorePayload(fetchedText, effectiveShowChords, { scoreTitle });
          if (reNormalized.kind !== "xml") {
            throw new Error(
              reNormalized.kind === "empty"
                ? "Retrieved score file is empty."
                : "Retrieved score file is not valid MusicXML.",
            );
          }
          displayXml = reNormalized.xml;
        } else {
          displayXml = normalized.xml;
        }

        if (isStale() || !containerRef.current) return;

        // Wait briefly for mounted container to acquire a nonzero layout width after engine toggle
        const isJsdom = typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent);
        if (!isJsdom && containerRef.current.clientWidth === 0) {
          await new Promise<void>((resolve) => {
            let frames = 0;
            const waitWidth = () => {
              if (isStale() || !containerRef.current) {
                resolve();
                return;
              }
              if (containerRef.current.clientWidth > 0 || frames >= 10) {
                resolve();
                return;
              }
              frames += 1;
              requestAnimationFrame(waitWidth);
            };
            requestAnimationFrame(waitWidth);
          });
        }

        if (isStale() || !containerRef.current) return;
        const containerEl = containerRef.current;

        const enrichedXml = effectiveShowChords
          ? injectChordsIntoMusicXml(displayXml, chordsRef.current, notesRef.current, tempoBpm, {
            skipAutoInfer: skipAutoChordInferRef.current,
          })
          : displayXml;

        setResolvedXml(enrichedXml);
        setPayloadStatus("ready");

        // If OSMD was previously bound to a different/unmounted DOM node, dispose & recreate
        if (osmdRef.current && osmdContainerElRef.current !== containerEl) {
          disposeOsmdInstance();
        }

        if (!osmdRef.current) {
          containerEl.innerHTML = "";
          osmdRef.current = new OpenSheetMusicDisplay(containerEl, {
            autoResize: false,
            backend: "svg",
            drawTitle: true,
            drawSubtitle: false,
            drawComposer: true,
            drawCredits: false,
            drawMeasureNumbers: true,
            measureNumberInterval: 4,
            drawingParameters: "default",
            pageBackgroundColor: "#F8FAFC",
            followCursor: false, // Controlled manually to prevent scroll shivering
          });
          osmdContainerElRef.current = containerEl;
        }
        const osmd = osmdRef.current;
        if (!osmd) return;
        const rules = osmd.EngravingRules as unknown as Record<string, unknown> | undefined;
        if (rules && "RenderChordSymbols" in rules) {
          rules.RenderChordSymbols = effectiveShowChords;
        }
        await osmd.load(enrichedXml);
        if (isStale()) return;
        osmd.Zoom = zoom;
        osmd.render();

        const localTimeline = buildMusicXmlTimeline(enrichedXml, tempoBpm);
        indexRenderedScore(osmd, localTimeline);
        lastIndexedScoreKeyRef.current = `${timeline.totalWholeNotes}:${timeline.segments.length}:${tempoBpm}:${notes.length}`;

        lastCursorWholeRef.current = -1;
        lastSnapshotIdxRef.current = -1;
        baseGeomRef.current = null;
        nextGeomRef.current = null;
        lastFollowedSystemRef.current = -1;
        osmd.cursor?.reset();
        if (osmd.cursor?.cursorElement) {
          osmd.cursor.cursorElement.style.opacity = "0";
          osmd.cursor.cursorElement.style.pointerEvents = "none";
        }
        syncCursorToSeconds(playheadSecRef.current, false);

        if (savedScrollRef.current && scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = savedScrollRef.current.top;
          scrollContainerRef.current.scrollLeft = savedScrollRef.current.left;
          savedScrollRef.current = null;
        }

        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => {
            if (!isStale()) {
              refreshMeasureGeometryFromDom();
            }
          });
        }
      } catch (err) {
        if (!isStale()) {
          console.warn("[SheetMusicViewer] Notation load failed:", err instanceof Error ? err.message : "unknown");
          setRenderError(err instanceof Error ? err.message : "Could not render MusicXML notation.");
          setPayloadStatus("error");
        }
      } finally {
        if (!isStale()) setIsRendering(false);
      }
    };

    void renderScore();
    return () => {
      cancelled = true;
      osmdRenderGenRef.current += 1;
      clearNoteheadHighlights();
      clearSelectedHighlight();
    };
  }, [
    engine,
    musicxml,
    scoreTitle,
    zoom,
    effectiveShowChords,
    effectiveShowChords ? chords : null,
    effectiveShowChords ? notes : null,
    tempoBpm,
    effectiveShowChords ? skipAutoChordInfer : false,
    disposeOsmdInstance,
  ]);

  // Clean up OSMD instance and listeners on unmount
  useEffect(() => {
    return () => {
      osmdRenderGenRef.current += 1;
      disposeOsmdInstance();
    };
  }, [disposeOsmdInstance]);

  const syncCursorToSecondsRef = useRef(syncCursorToSeconds);
  syncCursorToSecondsRef.current = syncCursorToSeconds;

  // Re-index cursor timeline snapshots if notes or tempo change without re-rendering OSMD SVG
  useEffect(() => {
    if (isRendering || !osmdRef.current) return;
    const nextKey = `${timeline.totalWholeNotes}:${timeline.segments.length}:${tempoBpm}:${notes.length}`;
    if (lastIndexedScoreKeyRef.current === nextKey) return;
    lastIndexedScoreKeyRef.current = nextKey;
    indexRenderedScore(osmdRef.current, timeline);
    syncCursorToSecondsRef.current(playheadSecRef.current, false, true);
  }, [timeline, notes, tempoBpm, isRendering]);

  // Keep cursor synced to playheadSec when paused/seeking/stopped
  useEffect(() => {
    if (isRendering) return;
    if (!isPlaying) {
      syncCursorToSeconds(playheadSec, false, true);
      if (playheadSec === 0) {
        clearNoteheadHighlights();
      }
    }
  }, [playheadSec, isPlaying, isRendering, syncCursorToSeconds]);

  // Smooth, uninterrupted rAF cursor tracking synced to authoritative playback clock while playing
  useEffect(() => {
    if (!isPlaying || isRendering) return;

    // Immediately initialize playhead & notehead highlights at the current/first sounding position
    const initClock = midiSynth.getPlaybackClock();
    const initSec = initClock.isPlaying ? initClock.currentSec : playheadSecRef.current;
    lastCursorWholeRef.current = -1;
    syncCursorToSecondsRef.current(initSec, true, true);

    let rafId: number | null = null;
    const tick = () => {
      const clock = midiSynth.getPlaybackClock();
      const sec = clock.isPlaying ? clock.currentSec : playheadSecRef.current;
      syncCursorToSecondsRef.current(sec, true);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, isRendering]);

  const applyXmlEdit = useCallback(
    (
      resultXml: string | null,
      nextTarget?: XmlNoteTarget | null,
      statusMsg?: string | null,
      meta?: { chordsModified?: boolean; lyricsModified?: boolean },
    ) => {
      if (!resultXml || !onMusicXmlChange) return;
      if (isPlaying) {
        onTogglePlay?.();
        return;
      }
      if (scrollContainerRef.current) {
        savedScrollRef.current = {
          top: scrollContainerRef.current.scrollTop,
          left: scrollContainerRef.current.scrollLeft,
        };
      }
      if (nextTarget !== undefined) {
        selectedTargetRef.current = nextTarget;
        setSelectedTarget(nextTarget);
      }
      setPaletteStatusMsg(statusMsg ?? null);
      lastEditedXmlRef.current = resultXml;
      setResolvedXml(resultXml);
      onMusicXmlChange(resultXml, meta);
    },
    [isPlaying, onMusicXmlChange, onTogglePlay],
  );

  const restoreScoreContainerFocus = useCallback(() => {
    const focusWorkspace = () => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        activeEl?.isContentEditable ||
        activeEl?.closest?.('[data-inline-score-editor="true"], [role="dialog"]') ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      scrollContainerRef.current?.focus?.({ preventScroll: true });
    };
    focusWorkspace();
    window.requestAnimationFrame(focusWorkspace);
  }, []);

  const prevHistoryTickRef = useRef(historyActionTick);
  useEffect(() => {
    if (historyActionTick === prevHistoryTickRef.current) return;
    prevHistoryTickRef.current = historyActionTick;
    setPopoverResetTick((n) => n + 1);
    if (isActiveTab) {
      restoreScoreContainerFocus();
    }
  }, [historyActionTick, isActiveTab, restoreScoreContainerFocus]);

  const commitBatchMeasureClear = useCallback(
    (targetMeasures: number[]): boolean => {
      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
      if (!currentXml || !onMusicXmlChange || targetMeasures.length === 0) return false;
      const validNums = getMusicXmlMeasureNumbers(currentXml);
      const normalized = normalizeMeasureSelectionOrder(validNums, targetMeasures);
      if (normalized.length === 0) return false;
      const nextXml = clearMeasuresInAllParts(currentXml, normalized);
      if (!nextXml) return false;
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setMeasureSelection(normalized, selectionAnchorMeasureRef.current ?? normalized[0], selectionFocusMeasureRef.current ?? normalized[normalized.length - 1]);
      const meta = {
        chordsModified: /<harmony\b/i.test(currentXml),
        lyricsModified: /<lyric\b/i.test(currentXml),
      };
      const statusMsg =
        normalized.length > 1
          ? `Cleared Measures ${formatMeasureRanges(normalized)} (${normalized.length} bars)`
          : `Cleared Measure ${normalized[0]}`;
      applyXmlEdit(nextXml, null, statusMsg, meta);
      return true;
    },
    [applyXmlEdit, musicxml, onMusicXmlChange, setMeasureSelection],
  );

  const commitBatchMeasureRemove = useCallback(
    (targetMeasures: number[]): boolean => {
      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
      if (!currentXml || !onMusicXmlChange || targetMeasures.length === 0) return false;
      const validNums = getMusicXmlMeasureNumbers(currentXml);
      const normalized = normalizeMeasureSelectionOrder(validNums, targetMeasures);
      if (normalized.length === 0) return false;
      const prevCount = validNums.length;
      const nextXml = deleteMeasuresFromAllParts(currentXml, normalized);
      if (!nextXml) return false;
      const fallbackPivot = Math.min(...normalized);
      const nextMeasure = clampMeasureNumberToXml(nextXml, fallbackPivot);
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      if (nextMeasure !== null) {
        setMeasureSelection([nextMeasure], nextMeasure, nextMeasure);
      } else {
        setMeasureSelection([], null, null);
      }
      const meta = {
        chordsModified: /<harmony\b/i.test(currentXml),
        lyricsModified: /<lyric\b/i.test(currentXml),
      };
      const statusMsg =
        prevCount <= normalized.length
          ? "Cleared score to empty Measure 1"
          : normalized.length > 1
            ? `Removed Measures ${formatMeasureRanges(normalized)} (${normalized.length} bars)`
            : prevCount <= 1
              ? `Cleared Measure ${normalized[0]}`
              : `Deleted Measure ${normalized[0]}`;
      applyXmlEdit(nextXml, null, statusMsg, meta);
      return true;
    },
    [applyXmlEdit, musicxml, onMusicXmlChange, setMeasureSelection],
  );

  const commitMeasureDeleteOrClear = useCallback(
    (targetMeasure: number): boolean => commitBatchMeasureRemove([targetMeasure]),
    [commitBatchMeasureRemove],
  );

  const activeXmlValue = authoritativeXml ?? resolvedXml ?? musicxml ?? "";

  const extractedTempoMarkings = useMemo(
    () => extractTempoMarkingsFromXml(activeXmlValue),
    [activeXmlValue],
  );
  const extractedScoreStructure = useMemo(
    () => (activeXmlValue ? extractScoreStructure(activeXmlValue, timeSignature) : null),
    [activeXmlValue, timeSignature],
  );
  const targetTempoMeasureNum = selectedTarget?.measureNumber ?? selectedMeasureNumber ?? null;
  const effectiveScoreTimeSignature = useMemo(() => {
    if (extractedScoreStructure?.measures.length) {
      const matched =
        targetTempoMeasureNum !== null
          ? extractedScoreStructure.measures.find((m) => m.measureNumber === targetTempoMeasureNum)
          : extractedScoreStructure.measures[0];
      const info = matched ?? extractedScoreStructure.measures[0];
      if (info && info.timeBeats > 0 && info.timeBeatType > 0) {
        return `${info.timeBeats}/${info.timeBeatType}`;
      }
    }
    return timeSignature;
  }, [extractedScoreStructure, targetTempoMeasureNum, timeSignature]);
  const activeTempoInfo = useMemo(() => {
    if (extractedTempoMarkings.length === 0) return null;
    if (targetTempoMeasureNum !== null) {
      const exact = extractedTempoMarkings.find((m) => m.measureNumber === targetTempoMeasureNum);
      if (exact) return exact;
    }
    return extractedTempoMarkings[0];
  }, [extractedTempoMarkings, targetTempoMeasureNum]);
  const effectiveTempoBpm = onTempoChange
    ? clampTempoBpm(tempoBpm, 120)
    : clampTempoBpm(activeTempoInfo?.bpm ?? tempoBpm, 120);
  const activeTempoExpression = activeTempoInfo?.expression ?? null;

  const handleApplyTempo = useCallback(
    (nextBpm: number, options?: { expression?: string | null; measureNumber?: number }) => {
      const clamped = clampTempoBpm(nextBpm, effectiveTempoBpm);
      const targetMeasure =
        options?.measureNumber ??
        selectedTargetRef.current?.measureNumber ??
        selectedMeasureNumberRef.current ??
        undefined;
      if (onTempoChange) {
        if (options?.expression !== undefined) {
          onTempoChange(clamped, targetMeasure, { expression: options.expression });
        } else if (targetMeasure !== undefined) {
          onTempoChange(clamped, targetMeasure);
        } else {
          onTempoChange(clamped);
        }
        return;
      }
      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
      if (!currentXml || !onMusicXmlChange) return;
      const nextXml = updateXmlTempoMarking(currentXml, clamped, {
        measureNumber: targetMeasure,
        expression: options?.expression,
      });
      if (nextXml) {
        const label =
          options?.expression && options.expression.trim()
            ? `${options.expression.trim()} (♩ = ${clamped})`
            : `Tempo: ${clamped} BPM`;
        applyXmlEdit(nextXml, selectedTargetRef.current, label);
      }
    },
    [applyXmlEdit, effectiveTempoBpm, musicxml, onMusicXmlChange, onTempoChange],
  );

  const midiController = useNotationMidiController({
    isActiveTab,
    activeXml: activeXmlValue,
    tempoBpm: effectiveTempoBpm,
    timeSignature: effectiveScoreTimeSignature,
    clefMode,
    activeDuration,
    activeDotted,
    activeVoice,
    restInputMode,
    autoDurationEnabled,
    onAutoDurationChange: setAutoDurationEnabled,
    onAutoDetectedDuration: (dur, dotted) => {
      setActiveDuration(dur);
      setActiveDotted(dotted);
    },
    selectedTarget,
    metronomeSettings: effectiveMetronomeSettings,
    onMetronomeSettingsChange: effectiveOnMetronomeSettingsChange,
    onTempoChange: (nextBpm: number) => handleApplyTempo(nextBpm),
    onCommitXml: (nextXml, nextTarget) => {
      setLiveRecordingPreviewXml(null);
      applyXmlEdit(nextXml, nextTarget);
    },
    onPreviewRecordingXml: (previewXml) => setLiveRecordingPreviewXml(previewXml),
  });

  const handleCopySelectedMeasure = useCallback(() => {
    const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
    const targetMeasure = selectedTargetRef.current?.measureNumber ?? selectedMeasureNumberRef.current;
    if (!currentXml || targetMeasure === null || targetMeasure === undefined) return;
    const clip = extractMeasureMusicalClipboard(currentXml, targetMeasure);
    if (!clip) {
      setPaletteStatusMsg(`Nothing to copy in measure ${targetMeasure}.`);
      return;
    }
    setCopiedMeasureXml(clip);
    setPaletteStatusMsg(`Copied measure ${targetMeasure}.`);
  }, [musicxml]);

  const handlePasteSelectedMeasure = useCallback(() => {
    if (!copiedMeasureXml) return;
    const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
    const targetMeasure = selectedTargetRef.current?.measureNumber ?? selectedMeasureNumberRef.current;
    if (!currentXml || targetMeasure === null || targetMeasure === undefined) return;
    const nextXml = pasteMeasureMusicalClipboard(currentXml, targetMeasure, copiedMeasureXml);
    if (!nextXml) return;
    applyXmlEdit(nextXml, selectedTargetRef.current, `Pasted into measure ${targetMeasure}.`, {
      chordsModified: /<harmony\b/i.test(copiedMeasureXml),
    });
  }, [applyXmlEdit, copiedMeasureXml, musicxml]);

  const handleSelectAllMeasures = useCallback(() => {
    const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
    if (!currentXml) return;
    const nums = getMusicXmlMeasureNumbers(currentXml);
    if (nums.length === 0) return;
    clearSelectedHighlight();
    selectedTargetRef.current = null;
    setSelectedTarget(null);
    setMeasureSelection(nums, nums[0], nums[nums.length - 1]);
    setPaletteStatusMsg(
      nums.length > 1
        ? `Selected: Measures ${formatMeasureRanges(nums)} (${nums.length} bars)`
        : `Selected: Measure ${nums[0]}`,
    );
  }, [musicxml, setMeasureSelection]);

  const handleClearSelectedMeasures = useCallback(() => {
    const measures =
      selectedMeasuresRef.current.length > 0
        ? selectedMeasuresRef.current
        : selectedTargetRef.current
          ? [selectedTargetRef.current.measureNumber]
          : selectedMeasureNumberRef.current !== null
            ? [selectedMeasureNumberRef.current]
            : [];
    if (measures.length === 0) return;
    if (commitBatchMeasureClear(measures)) {
      restoreScoreContainerFocus();
    }
  }, [commitBatchMeasureClear, restoreScoreContainerFocus]);

  const handleRemoveSelectedMeasures = useCallback(() => {
    const measures =
      selectedMeasuresRef.current.length > 0
        ? selectedMeasuresRef.current
        : selectedTargetRef.current
          ? [selectedTargetRef.current.measureNumber]
          : selectedMeasureNumberRef.current !== null
            ? [selectedMeasureNumberRef.current]
            : [];
    if (measures.length === 0) return;
    if (commitBatchMeasureRemove(measures)) {
      restoreScoreContainerFocus();
    }
  }, [commitBatchMeasureRemove, restoreScoreContainerFocus]);

  const handleDeleteCurrentSelection = useCallback(() => {
    const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
    if (!currentXml) return;
    if (selectedMeasuresRef.current.length > 1) {
      if (commitBatchMeasureClear(selectedMeasuresRef.current)) {
        restoreScoreContainerFocus();
      }
      return;
    }
    const curTarget = selectedTargetRef.current;
    const curMeasure = selectedMeasuresRef.current[0] ?? selectedMeasureNumberRef.current;
    if (curTarget) {
      const revalidated = revalidateSelectionForXml(currentXml, curTarget, null);
      const effectiveTarget = revalidated.target;
      if (effectiveTarget) {
        const res = deleteXmlNote(currentXml, effectiveTarget);
        if (res) applyXmlEdit(res.xml, res.nextTarget);
        return;
      }
      if (revalidated.measureNumber !== null) {
        commitMeasureDeleteOrClear(revalidated.measureNumber);
      }
      return;
    }
    if (curMeasure !== null && curMeasure !== undefined) {
      const clampedMeasure = clampMeasureNumberToXml(currentXml, curMeasure);
      if (clampedMeasure !== null) {
        commitMeasureDeleteOrClear(clampedMeasure);
      }
    }
  }, [
    applyXmlEdit,
    commitBatchMeasureClear,
    commitMeasureDeleteOrClear,
    musicxml,
    restoreScoreContainerFocus,
  ]);

  const handleAddTempoMarking = useCallback(() => {
    const measureNum =
      selectedTargetRef.current?.measureNumber ?? selectedMeasureNumberRef.current ?? 1;
    setInlineChordSession(null);
    setInlineLyricSession(null);
    setInlineTempoSession({
      measureNumber: measureNum,
      initialBpm: clampTempoBpm(tempoBpm, 120),
      draft: String(clampTempoBpm(tempoBpm, 120)),
      error: null,
      anchor: { left: 48, top: 24 },
    });
  }, [tempoBpm]);

  const computeInlineAnchor = useCallback(
    (
      mode: "chord" | "lyric",
      measureNumber: number,
      onsetWhole: number,
      noteTarget?: XmlNoteTarget | null,
    ): { x: number; y: number } => {
      const containerRect = containerRef.current?.getBoundingClientRect();
      const matchedMeasure = measureRectsRef.current.find((r) => r.measureNumber === measureNumber);

      let noteRect: { left: number; top: number; bottom: number } | null = null;
      if (containerRect) {
        const hitboxes = renderedNoteHitboxesRef.current;
        const matchedHb =
          (noteTarget?.noteId
            ? hitboxes.find((hb) => hb.target.noteId === noteTarget.noteId)
            : undefined) ??
          hitboxes.find(
            (hb) =>
              hb.target.measureNumber === measureNumber &&
              Math.abs(hb.target.onsetWhole - onsetWhole) < 0.025 &&
              (noteTarget?.pitchMidi === null ||
                noteTarget?.pitchMidi === undefined ||
                hb.target.pitchMidi === noteTarget.pitchMidi),
          );
        if (matchedHb && typeof matchedHb.el.getBoundingClientRect === "function") {
          const r = matchedHb.el.getBoundingClientRect();
          if (r.width > 0 || r.height > 0 || r.left > 0) {
            noteRect = {
              left: r.left - containerRect.left,
              top: r.top - containerRect.top,
              bottom: r.bottom - containerRect.top,
            };
          }
        }
      }

      if (mode === "chord") {
        const x = noteRect?.left ?? (matchedMeasure ? matchedMeasure.left + 14 : 40);
        const y = matchedMeasure
          ? Math.max(8, matchedMeasure.top - 52)
          : noteRect
            ? Math.max(8, noteRect.top - 64)
            : 12;
        return { x, y };
      }

      const x = noteRect?.left ?? (matchedMeasure ? matchedMeasure.left + 14 : 40);
      const y = noteRect
        ? noteRect.bottom + 14
        : matchedMeasure
          ? matchedMeasure.top + Math.max(28, matchedMeasure.height - 26)
          : 96;
      return { x, y };
    },
    [],
  );

  const openChordEditor = useCallback(
    (explicit?: {
      measureNumber: number;
      onsetWhole: number;
      partIndex?: number;
      existingHarmonyIndex?: number;
      existingSymbol?: string;
    }): boolean => {
      const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
      if (!currentXml || !onMusicXmlChange) return false;

      let measureNumber: number | null = explicit?.measureNumber ?? null;
      let onsetWhole: number | null = explicit?.onsetWhole ?? null;
      let partIndex = explicit?.partIndex ?? 0;

      if (measureNumber === null || onsetWhole === null) {
        if (selectedTarget) {
          measureNumber = selectedTarget.measureNumber;
          onsetWhole = selectedTarget.onsetWhole;
          partIndex = selectedTarget.partIndex;
        } else if (selectedMeasureNumber !== null) {
          measureNumber = selectedMeasureNumber;
          const mSeg = timeline.segments.find((s) => s.measureNumber === selectedMeasureNumber);
          onsetWhole = mSeg?.wholeNoteStart ?? 0;
        }
      }

      if (measureNumber === null || onsetWhole === null) {
        setPaletteStatusMsg("Select a note, beat, or measure first to add a chord symbol (Ctrl+K).");
        return false;
      }

      if (isPlaying) {
        onTogglePlay?.();
      }
      if (!effectiveShowChords) {
        if (onToggleChordSymbols) onToggleChordSymbols(true);
        else setLocalShowChords(true);
      }
      setEditMode(true);
      setInlineLyricSession(null);

      const existing = getXmlHarmonyAtPosition(currentXml, { measureNumber, onsetWhole });
      const symbol = existing?.symbol ?? explicit?.existingSymbol ?? "";
      setInlineChordSession({
        measureNumber,
        onsetWhole,
        partIndex,
        existingHarmonyIndex: explicit?.existingHarmonyIndex ?? existing?.harmonyIndexInMeasure,
        hasExisting: Boolean(existing || explicit?.existingSymbol),
        draft: symbol,
        error: null,
        anchor: computeInlineAnchor("chord", measureNumber, onsetWhole, selectedTarget),
      });
      return true;
    },
    [
      resolvedXml,
      musicxml,
      onMusicXmlChange,
      selectedTarget,
      selectedMeasureNumber,
      timeline.segments,
      isPlaying,
      onTogglePlay,
      effectiveShowChords,
      onToggleChordSymbols,
      computeInlineAnchor,
    ],
  );

  const openLyricEditor = useCallback(
    (explicitTarget?: XmlNoteTarget | null, explicitVerse?: LyricVerseNumber): boolean => {
      const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
      if (!currentXml || !onMusicXmlChange) return false;

      const resolved = resolveLyricAnchorTarget(currentXml, explicitTarget ?? selectedTarget);
      if (!resolved.eligible) {
        setPaletteStatusMsg(resolved.reason);
        return false;
      }

      if (isPlaying) {
        onTogglePlay?.();
      }
      const verse = explicitVerse ?? activeLyricVerse;
      if (explicitVerse) setActiveLyricVerse(explicitVerse);
      setEditMode(true);
      setInlineChordSession(null);
      setSelectedTarget(resolved.target);

      const existing = getXmlNoteLyric(currentXml, resolved.target, verse);
      setInlineLyricSession({
        target: resolved.target,
        verse,
        draft: existing?.text ?? "",
        inWord: existing?.syllabic === "middle" || existing?.syllabic === "end",
        hasExisting: Boolean(existing && (existing.text || existing.hasExtend)),
        existingSyllabic: existing?.syllabic ?? null,
        error: null,
        anchor: computeInlineAnchor(
          "lyric",
          resolved.target.measureNumber,
          resolved.target.onsetWhole,
          resolved.target,
        ),
      });
      return true;
    },
    [
      resolvedXml,
      musicxml,
      onMusicXmlChange,
      selectedTarget,
      isPlaying,
      onTogglePlay,
      activeLyricVerse,
      computeInlineAnchor,
    ],
  );

  const handleCommitChord = useCallback(
    (mode: "close" | "tab" | "space") => {
      if (!inlineChordSession) return;
      const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
      if (!currentXml) return;

      const trimmed = inlineChordSession.draft.trim();
      if (!trimmed && !inlineChordSession.hasExisting) {
        if (mode === "close") {
          setInlineChordSession(null);
          restoreScoreContainerFocus();
          return;
        }
        const nextBeat = advanceChordBeatPosition(currentXml, {
          measureNumber: inlineChordSession.measureNumber,
          onsetWhole: inlineChordSession.onsetWhole,
          partIndex: inlineChordSession.partIndex,
        });
        if (!nextBeat) {
          setInlineChordSession(null);
          restoreScoreContainerFocus();
          return;
        }
        const nextExisting = getXmlHarmonyAtPosition(currentXml, nextBeat);
        setInlineChordSession({
          measureNumber: nextBeat.measureNumber,
          onsetWhole: nextBeat.onsetWhole,
          partIndex: nextBeat.partIndex,
          existingHarmonyIndex: nextExisting?.harmonyIndexInMeasure,
          hasExisting: Boolean(nextExisting),
          draft: nextExisting?.symbol ?? "",
          error: null,
          anchor: computeInlineAnchor("chord", nextBeat.measureNumber, nextBeat.onsetWhole),
        });
        return;
      }

      const res = upsertXmlHarmony(
        currentXml,
        {
          measureNumber: inlineChordSession.measureNumber,
          onsetWhole: inlineChordSession.onsetWhole,
          existingHarmonyIndex: inlineChordSession.existingHarmonyIndex,
        },
        trimmed || null,
      );
      if (!res) return;
      if (res.error) {
        setInlineChordSession((prev) => (prev ? { ...prev, error: res.error! } : prev));
        return;
      }

      applyXmlEdit(
        res.xml,
        selectedTarget,
        res.symbol ? `Chord: ${res.symbol}` : "Removed chord symbol",
        { chordsModified: true },
      );

      if (mode === "close") {
        setInlineChordSession(null);
        restoreScoreContainerFocus();
        return;
      }

      const nextBeat = advanceChordBeatPosition(res.xml, {
        measureNumber: inlineChordSession.measureNumber,
        onsetWhole: inlineChordSession.onsetWhole,
        partIndex: inlineChordSession.partIndex,
      });
      if (!nextBeat) {
        setInlineChordSession(null);
        restoreScoreContainerFocus();
        return;
      }
      const nextExisting = getXmlHarmonyAtPosition(res.xml, nextBeat);
      setInlineChordSession({
        measureNumber: nextBeat.measureNumber,
        onsetWhole: nextBeat.onsetWhole,
        partIndex: nextBeat.partIndex,
        existingHarmonyIndex: nextExisting?.harmonyIndexInMeasure,
        hasExisting: Boolean(nextExisting),
        draft: nextExisting?.symbol ?? "",
        error: null,
        anchor: computeInlineAnchor("chord", nextBeat.measureNumber, nextBeat.onsetWhole),
      });
    },
    [
      inlineChordSession,
      resolvedXml,
      musicxml,
      applyXmlEdit,
      selectedTarget,
      computeInlineAnchor,
      restoreScoreContainerFocus,
    ],
  );

  const handleDeleteInlineChord = useCallback(() => {
    if (!inlineChordSession) return;
    const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
    if (!currentXml) return;
    const res = upsertXmlHarmony(
      currentXml,
      {
        measureNumber: inlineChordSession.measureNumber,
        onsetWhole: inlineChordSession.onsetWhole,
        existingHarmonyIndex: inlineChordSession.existingHarmonyIndex,
      },
      null,
    );
    if (res && !res.error) {
      applyXmlEdit(res.xml, selectedTarget, "Removed chord symbol", { chordsModified: true });
    }
    setInlineChordSession(null);
    restoreScoreContainerFocus();
  }, [inlineChordSession, resolvedXml, musicxml, applyXmlEdit, selectedTarget, restoreScoreContainerFocus]);

  const handleCommitLyricClose = useCallback(() => {
    if (!inlineLyricSession) return;
    const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
    const trimmed = inlineLyricSession.draft.replace(/-+$/, "").trim();
    if (currentXml && trimmed) {
      const syllabic: LyricSyllabic =
        inlineLyricSession.existingSyllabic ?? (inlineLyricSession.inWord ? "end" : "single");
      const res = setXmlNoteLyric(currentXml, inlineLyricSession.target, inlineLyricSession.verse, {
        text: trimmed,
        syllabic,
      });
      if (res?.changed) {
        applyXmlEdit(res.xml, res.nextTarget, `Lyric (V${inlineLyricSession.verse}): ${trimmed}`, {
          lyricsModified: true,
        });
      }
    }
    setInlineLyricSession(null);
    restoreScoreContainerFocus();
  }, [inlineLyricSession, resolvedXml, musicxml, applyXmlEdit, restoreScoreContainerFocus]);

  const handleAdvanceLyric = useCallback(
    (trigger: "tab" | "space" | "hyphen" | "underscore") => {
      if (!inlineLyricSession) return;
      const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
      if (!currentXml) return;

      const { target, verse, draft, inWord } = inlineLyricSession;

      if (trigger === "underscore") {
        const res = extendXmlNoteMelisma(currentXml, target, verse, draft, inWord);
        if (!res) {
          setInlineLyricSession((prev) =>
            prev ? { ...prev, error: "Type a syllable or select a note with an existing syllable to extend." } : prev,
          );
          return;
        }
        applyXmlEdit(res.xml, res.nextTarget ?? res.appliedTarget, `Extended melisma (V${verse})`, {
          lyricsModified: true,
        });
        if (!res.nextTarget) {
          setInlineLyricSession(null);
          restoreScoreContainerFocus();
          return;
        }
        const nextExisting = getXmlNoteLyric(res.xml, res.nextTarget, verse);
        setInlineLyricSession({
          target: res.nextTarget,
          verse,
          draft: nextExisting?.text ?? "",
          inWord: false,
          hasExisting: Boolean(nextExisting && (nextExisting.text || nextExisting.hasExtend)),
          existingSyllabic: nextExisting?.syllabic ?? null,
          error: null,
          anchor: computeInlineAnchor("lyric", res.nextTarget.measureNumber, res.nextTarget.onsetWhole, res.nextTarget),
        });
        return;
      }

      const cleanedDraft = draft.replace(/-+$/, "").trim();
      let latestXml = currentXml;
      let latestTarget = target;

      if (trigger === "hyphen") {
        if (!cleanedDraft) {
          setInlineLyricSession((prev) =>
            prev ? { ...prev, error: "Type a syllable before '-' to continue the word." } : prev,
          );
          return;
        }
        const syllabic: LyricSyllabic = inWord ? "middle" : "begin";
        const res = setXmlNoteLyric(latestXml, latestTarget, verse, {
          text: cleanedDraft,
          syllabic,
        });
        if (res?.changed) {
          latestXml = res.xml;
          latestTarget = res.nextTarget;
          applyXmlEdit(latestXml, latestTarget, `Lyric (V${verse}): ${cleanedDraft}-`, {
            lyricsModified: true,
          });
        }
      } else if (cleanedDraft) {
        const syllabic: LyricSyllabic = inWord ? "end" : "single";
        const res = setXmlNoteLyric(latestXml, latestTarget, verse, {
          text: cleanedDraft,
          syllabic,
        });
        if (res?.changed) {
          latestXml = res.xml;
          latestTarget = res.nextTarget;
          applyXmlEdit(latestXml, latestTarget, `Lyric (V${verse}): ${cleanedDraft}`, {
            lyricsModified: true,
          });
        }
      }

      const nextNoteTarget = findNextLyricNoteTarget(latestXml, latestTarget, "next");
      if (!nextNoteTarget) {
        setInlineLyricSession(null);
        setPaletteStatusMsg("Reached the last note of this voice.");
        restoreScoreContainerFocus();
        return;
      }

      const nextExisting = getXmlNoteLyric(latestXml, nextNoteTarget, verse);
      setSelectedTarget(nextNoteTarget);
      setInlineLyricSession({
        target: nextNoteTarget,
        verse,
        draft: nextExisting?.text ?? "",
        inWord: trigger === "hyphen",
        hasExisting: Boolean(nextExisting && (nextExisting.text || nextExisting.hasExtend)),
        existingSyllabic: nextExisting?.syllabic ?? null,
        error: null,
        anchor: computeInlineAnchor("lyric", nextNoteTarget.measureNumber, nextNoteTarget.onsetWhole, nextNoteTarget),
      });
    },
    [inlineLyricSession, resolvedXml, musicxml, applyXmlEdit, computeInlineAnchor, restoreScoreContainerFocus],
  );

  const handleDeleteInlineLyric = useCallback(() => {
    if (!inlineLyricSession) return;
    const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
    if (!currentXml) return;
    const res = setXmlNoteLyric(currentXml, inlineLyricSession.target, inlineLyricSession.verse, null);
    if (res?.changed) {
      applyXmlEdit(res.xml, res.nextTarget, `Cleared lyric (V${inlineLyricSession.verse})`, {
        lyricsModified: true,
      });
    }
    setInlineLyricSession(null);
    restoreScoreContainerFocus();
  }, [inlineLyricSession, resolvedXml, musicxml, applyXmlEdit, restoreScoreContainerFocus]);

  const handleVerseChange = useCallback(
    (nextVerse: LyricVerseNumber) => {
      setActiveLyricVerse(nextVerse);
      if (!inlineLyricSession) return;
      const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
      const existing = currentXml ? getXmlNoteLyric(currentXml, inlineLyricSession.target, nextVerse) : null;
      setInlineLyricSession((prev) =>
        prev
          ? {
            ...prev,
            verse: nextVerse,
            draft: existing?.text ?? "",
            inWord: existing?.syllabic === "middle" || existing?.syllabic === "end",
            hasExisting: Boolean(existing && (existing.text || existing.hasExtend)),
            existingSyllabic: existing?.syllabic ?? null,
            error: null,
          }
          : prev,
      );
    },
    [inlineLyricSession, resolvedXml, musicxml],
  );

  // Focus-scoped MuseScore keyboard shortcuts when Edit Notation is active (plus Ctrl/Cmd+K and Ctrl/Cmd+L)
  useEffect(() => {
    const activeXmlForShortcuts = authoritativeXml ?? resolvedXml ?? musicxml;
    if (!activeXmlForShortcuts || !isActiveTab) return;
    const shortcutDurMap: Record<string, EditableNoteType> = {
      "1": "64th",
      "2": "32nd",
      "3": "16th",
      "4": "eighth",
      "5": "quarter",
      "6": "half",
      "7": "whole",
      "8": "breve",
      "9": "long",
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (
        inlineChordSession ||
        inlineLyricSession ||
        inlineTempoSession ||
        tag === "INPUT" ||
        tag === "SELECT" ||
        tag === "TEXTAREA" ||
        targetEl?.isContentEditable ||
        targetEl?.closest?.('[role="dialog"], [role="menu"], [role="menubar"], [data-inline-score-editor="true"]') ||
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }

      const lower = e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower === "k") {
        const canExecute =
          Boolean(onMusicXmlChange) &&
          (selectedTarget !== null || selectedMeasureNumber !== null);
        if (canExecute) {
          e.preventDefault();
          openChordEditor();
        } else if (editMode && onMusicXmlChange) {
          e.preventDefault();
          setPaletteStatusMsg("Select a note, beat, or measure first to add a chord symbol (Ctrl+K).");
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower === "l") {
        if (!onMusicXmlChange) return;
        const resolved = resolveLyricAnchorTarget(activeXmlForShortcuts, selectedTarget);
        if (resolved.eligible) {
          e.preventDefault();
          openLyricEditor(resolved.target);
        } else if (editMode || selectedTarget !== null) {
          e.preventDefault();
          setPaletteStatusMsg(resolved.reason);
        }
        return;
      }

      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(1))));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "-") {
        e.preventDefault();
        setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(1))));
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === "Delete" || e.key === "Backspace") &&
        currentXml &&
        onMusicXmlChange
      ) {
        const targetList =
          selectedMeasuresRef.current.length > 0
            ? selectedMeasuresRef.current
            : selectedTargetRef.current
              ? [selectedTargetRef.current.measureNumber]
              : selectedMeasureNumberRef.current !== null
                ? [selectedMeasureNumberRef.current]
                : [];
        if (targetList.length > 0) {
          e.preventDefault();
          commitBatchMeasureRemove(targetList);
          return;
        }
      }
      if (!editMode || !currentXml) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower === "c") {
        const winSel = window.getSelection?.()?.toString();
        if (!winSel && (selectedTargetRef.current || selectedMeasureNumberRef.current !== null)) {
          e.preventDefault();
          handleCopySelectedMeasure();
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower === "v") {
        if (copiedMeasureXml && (selectedTargetRef.current || selectedMeasureNumberRef.current !== null)) {
          e.preventDefault();
          handlePasteSelectedMeasure();
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && lower === "a") {
        if (
          scrollContainerRef.current?.contains(targetEl) ||
          targetEl === scrollContainerRef.current ||
          targetEl === document.body
        ) {
          e.preventDefault();
          handleSelectAllMeasures();
          return;
        }
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === "Delete" || e.key === "Backspace")
      ) {
        const targetList =
          selectedMeasuresRef.current.length > 0
            ? selectedMeasuresRef.current
            : selectedTargetRef.current
              ? [selectedTargetRef.current.measureNumber]
              : selectedMeasureNumberRef.current !== null
                ? [selectedMeasureNumberRef.current]
                : [];
        if (targetList.length > 0) {
          e.preventDefault();
          commitBatchMeasureRemove(targetList);
          return;
        }
      }
      // Preserve standard browser & global undo/redo/print shortcuts
      if ((e.ctrlKey || e.metaKey) && ["p", "r", "s", "c", "v", "x", "z", "y", "a"].includes(lower)) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        const octaveTarget =
          selectedTarget && selectedTarget.pitchMidi !== null
            ? selectedTarget
            : noteInputMode && lastEnteredTargetRef.current && lastEnteredTargetRef.current.pitchMidi !== null
              ? lastEnteredTargetRef.current
              : null;
        if (octaveTarget) {
          e.preventDefault();
          const delta = e.key === "ArrowUp" ? 12 : -12;
          const res = transposeXmlNote(currentXml, octaveTarget, delta);
          if (res) {
            lastEnteredMidiRef.current = res.nextTarget.pitchMidi;
            if (octaveTarget === lastEnteredTargetRef.current) {
              lastEnteredTargetRef.current = res.nextTarget;
              applyXmlEdit(res.xml, selectedTarget);
            } else {
              applyXmlEdit(res.xml, res.nextTarget);
            }
          }
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[2-9]$/.test(e.key)) {
        e.preventDefault();
        const actualNotes = Number.parseInt(e.key, 10);
        if (selectedTarget) {
          const res = toggleXmlNoteTuplet(currentXml, selectedTarget, actualNotes, {
            rebalanceMeasure: true,
          });
          if (res) {
            setActiveTupletActual(res.actualNotes);
            if (res.warning) setPaletteStatusMsg(res.warning);
            else applyXmlEdit(res.xml, res.nextTarget);
          }
        } else {
          setActiveTupletActual((prev) => (prev === actualNotes ? null : actualNotes));
        }
        return;
      }
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        const curTarget = selectedTargetRef.current;
        if (curTarget) {
          const cycled = cycleChordSelectionTarget(
            currentXml,
            curTarget,
            e.key === "ArrowUp" ? "up" : "down",
          );
          if (cycled) {
            e.preventDefault();
            e.stopPropagation();
            selectedTargetRef.current = cycled;
            setSelectedTarget(cycled);
            lastEnteredTargetRef.current = null;
            setMeasureSelection([], null, null);
            if (cycled.pitchMidi !== null) {
              lastEnteredMidiRef.current = cycled.pitchMidi;
              midiSynth.auditionNotes([cycled.pitchMidi]);
            }
            const matchedHb = findRenderedHitboxForTarget(cycled);
            if (matchedHb) {
              applySelectedHighlight(matchedHb.el);
            }
          }
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const canDirectReplaceSelectedRest =
        selectedTarget !== null && selectedTarget.pitchMidi === null && !e.shiftKey;
      if ((noteInputMode || canDirectReplaceSelectedRest) && /^[a-g]$/i.test(e.key)) {
        e.preventDefault();
        const letter = e.key.toUpperCase() as NoteLetter;
        const activeTupletRatio = activeTupletActual ? TUPLET_RATIOS[activeTupletActual] ?? null : null;
        const targetStaffNum: 1 | 2 =
          selectedTarget?.staffNumber === 2 || clefMode === "bass" ? 2 : 1;
        const activeClef: "treble" | "bass" =
          clefMode === "bass" || targetStaffNum === 2 ? "bass" : "treble";
        const prevMidi =
          lastEnteredMidiRef.current ??
          (selectedTarget?.pitchMidi !== null && selectedTarget?.pitchMidi !== undefined
            ? selectedTarget.pitchMidi
            : null);

        if (e.shiftKey) {
          const chordTarget =
            selectedTarget && selectedTarget.pitchMidi !== null
              ? selectedTarget
              : lastEnteredTargetRef.current && lastEnteredTargetRef.current.pitchMidi !== null
                ? lastEnteredTargetRef.current
                : null;
          if (chordTarget) {
            const info = getXmlNoteInfo(currentXml, chordTarget);
            const resolved = resolveLetterNotePitch({
              letter,
              keyFifths: info?.keyFifths ?? keyFifths,
              clef: info?.clef ?? activeClef,
              previousMidi: info?.pitchMidi ?? prevMidi,
            });
            const chordRes = addChordToneToXmlNote(currentXml, chordTarget, {
              step: resolved.step,
              alter: resolved.alter,
              octave: resolved.octave,
            });
            if (chordRes) {
              lastEnteredMidiRef.current = chordRes.midi;
              midiSynth.auditionNotes([chordRes.midi]);
              applyXmlEdit(chordRes.xml, selectedTarget, `Added chord tone ${resolved.label}`);
              return;
            }
          }
        }

        const res = insertLetterNoteIntoXml(currentXml, {
          letter,
          durationType: activeDuration,
          dotted: activeDotted,
          isRest: restInputMode,
          voice: activeVoice,
          staffNumber: targetStaffNum,
          cursorTarget: selectedTarget,
          previousMidi: prevMidi,
          clefOverride: activeClef,
          tupletRatio: activeTupletRatio,
        });
        if (res) {
          lastEnteredTargetRef.current = res.insertedTarget;
          lastEnteredMidiRef.current = res.resolvedPitch.midi;
          if (!restInputMode) {
            midiSynth.auditionNotes([res.resolvedPitch.midi]);
          }
          applyXmlEdit(
            res.xml,
            res.nextCursorTarget,
            restInputMode ? "Inserted rest" : `Entered ${res.resolvedPitch.label}`,
          );
        }
        return;
      }

      if (lower === "n") {
        e.preventDefault();
        toggleNoteInputMode();
        return;
      }
      if (e.key in shortcutDurMap) {
        e.preventDefault();
        const dur = shortcutDurMap[e.key];
        setAutoDurationEnabled(false);
        setActiveDuration(dur);
        if (selectedTarget) {
          const res = setXmlNoteDuration(currentXml, selectedTarget, dur, {
            rebalanceMeasure: true,
          });
          if (res) {
            if (res.changed) applyXmlEdit(res.xml, res.nextTarget);
            else if (res.warning) setPaletteStatusMsg(res.warning);
          }
        }
        return;
      }
      if (lower === "w" || lower === "q") {
        e.preventDefault();
        const dir = lower === "w" ? "double" : "halve";
        if (selectedTarget) {
          const info = getXmlNoteInfo(currentXml, selectedTarget);
          const curDur = info?.durationType ?? activeDuration;
          const nextDur = stepNoteDurationType(curDur, dir);
          setActiveDuration(nextDur);
          const res = setXmlNoteDuration(currentXml, selectedTarget, nextDur, {
            rebalanceMeasure: true,
          });
          if (res) {
            if (res.changed) applyXmlEdit(res.xml, res.nextTarget);
            else if (res.warning) setPaletteStatusMsg(res.warning);
          }
        } else {
          setActiveDuration((prev) => stepNoteDurationType(prev, dir));
        }
        return;
      }
      if (e.key === ".") {
        e.preventDefault();
        if (selectedTarget) {
          const res = toggleXmlNoteDot(currentXml, selectedTarget, { rebalanceMeasure: true });
          if (res) {
            setActiveDotted(res.dotted);
            if (res.changed) applyXmlEdit(res.xml, res.nextTarget);
            else if (res.warning) setPaletteStatusMsg(res.warning);
          }
        } else {
          setActiveDotted((v) => !v);
        }
        return;
      }
      if (e.key === "0") {
        e.preventDefault();
        if (selectedTarget) {
          const info = getXmlNoteInfo(currentXml, selectedTarget);
          if (info && !info.isRest) {
            const res = convertXmlNoteToRest(currentXml, selectedTarget);
            if (res) applyXmlEdit(res.xml, res.nextTarget);
            return;
          }
        }
        setRestInputMode((v) => !v);
        return;
      }
      if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        selectedMeasuresRef.current.length > 0 &&
        !selectedTargetRef.current
      ) {
        const nums = getMusicXmlMeasureNumbers(currentXml);
        if (nums.length > 0) {
          e.preventDefault();
          const curFocus =
            selectionFocusMeasureRef.current ??
            selectedMeasuresRef.current[selectedMeasuresRef.current.length - 1];
          const curAnchor = selectionAnchorMeasureRef.current ?? curFocus;
          const focusIdx = nums.indexOf(curFocus);
          if (focusIdx >= 0) {
            const nextIdx = Math.max(
              0,
              Math.min(nums.length - 1, focusIdx + (e.key === "ArrowRight" ? 1 : -1)),
            );
            const nextFocus = nums[nextIdx];
            const range = computeContiguousMeasureRange(nums, curAnchor, nextFocus);
            setMeasureSelection(range, curAnchor, nextFocus);
          }
        }
        return;
      }
      if (e.key === "Escape") {
        if (dragSessionRef.current) {
          e.preventDefault();
          cleanupDragVisuals(dragSessionRef.current);
          return;
        }
        if (noteInputMode) {
          e.preventDefault();
          setNoteInputMode(false);
          setRestInputMode(false);
        } else if (
          selectedTarget ||
          selectedMeasuresRef.current.length > 0 ||
          selectedMeasureNumber !== null
        ) {
          e.preventDefault();
          clearSelectedHighlight();
          setSelectedTarget(null);
          setMeasureSelection([], null, null);
        }
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        const curTarget = selectedTargetRef.current;
        const curMeasures = selectedMeasuresRef.current;
        if (curTarget) {
          e.preventDefault();
          const revalidated = revalidateSelectionForXml(currentXml, curTarget, null);
          const effectiveTarget = revalidated.target;
          if (effectiveTarget) {
            const res = deleteXmlNote(currentXml, effectiveTarget);
            if (res) applyXmlEdit(res.xml, res.nextTarget);
          } else if (revalidated.measureNumber !== null) {
            commitMeasureDeleteOrClear(revalidated.measureNumber);
          }
        } else if (curMeasures.length > 1) {
          e.preventDefault();
          commitBatchMeasureClear(curMeasures);
        } else if (curMeasures.length === 1 || selectedMeasureNumberRef.current !== null) {
          e.preventDefault();
          const singleNum = curMeasures[0] ?? selectedMeasureNumberRef.current;
          if (singleNum !== null && singleNum !== undefined) {
            const clampedMeasure = clampMeasureNumberToXml(currentXml, singleNum);
            if (clampedMeasure !== null) {
              commitMeasureDeleteOrClear(clampedMeasure);
            }
          }
        }
        return;
      }
      if (!selectedTarget) return;

      if (lower === "t" || e.key === "+") {
        e.preventDefault();
        const res = toggleXmlNoteTie(currentXml, selectedTarget);
        if (res.changed) applyXmlEdit(res.xml, res.nextTarget ?? selectedTarget);
        else if (res.message) setPaletteStatusMsg(res.message);
      } else if (lower === "s") {
        e.preventDefault();
        const res = toggleXmlNoteSlur(currentXml, selectedTarget);
        if (res.changed) applyXmlEdit(res.xml, selectedTarget);
        else if (res.message) setPaletteStatusMsg(res.message);
      } else if (lower === "x") {
        e.preventDefault();
        const res = flipXmlNoteStem(currentXml, selectedTarget);
        if (res) applyXmlEdit(res.xml, selectedTarget);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const res = transposeXmlNote(currentXml, selectedTarget, e.shiftKey ? 12 : 1);
        if (res) applyXmlEdit(res.xml, res.nextTarget);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        const res = transposeXmlNote(currentXml, selectedTarget, e.shiftKey ? -12 : -1);
        if (res) applyXmlEdit(res.xml, res.nextTarget);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editMode,
    selectedTarget,
    selectedMeasureNumber,
    authoritativeXml,
    resolvedXml,
    activeDuration,
    activeDotted,
    activeVoice,
    activeTupletActual,
    restInputMode,
    clefMode,
    keyFifths,
    applyXmlEdit,
    commitBatchMeasureClear,
    commitBatchMeasureRemove,
    commitMeasureDeleteOrClear,
    noteInputMode,
    isActiveTab,
    musicxml,
    onMusicXmlChange,
    inlineChordSession,
    inlineLyricSession,
    inlineTempoSession,
    openChordEditor,
    openLyricEditor,
    copiedMeasureXml,
    handleCopySelectedMeasure,
    handlePasteSelectedMeasure,
    handleSelectAllMeasures,
    setMeasureSelection,
  ]);

  const stopPreviewAudio = useCallback(() => {
    if (activePreviewPitchRef.current !== null) {
      try {
        midiSynth.stopSustainedNote(activePreviewPitchRef.current);
      } catch {
        // Ignore audio preview teardown errors when Web Audio is unavailable
      }
      activePreviewPitchRef.current = null;
    }
  }, []);

  const cleanupDragVisuals = useCallback(
    (session: DragSession | null) => {
      if (session) {
        session.noteEl.style.transform = "";
        session.noteEl.style.cursor = "grab";
      }
      if (scrollContainerRef.current) {
        scrollContainerRef.current.style.cursor = "";
        scrollContainerRef.current.style.userSelect = "";
      }
      stopPreviewAudio();
      setDragTooltip(null);
      dragSessionRef.current = null;
    },
    [stopPreviewAudio],
  );

  const toggleNoteInputMode = useCallback(() => {
    setNoteInputMode((prev) => {
      const next = !prev;
      if (next) {
        setEditMode(true);
        if (!selectedTargetRef.current) {
          const targetMeasure =
            selectedMeasureNumberRef.current ??
            (() => {
              const sec = playheadSecRef.current;
              const seg =
                timelineRef.current.segments.find((s) => sec >= s.secStart && sec < s.secEnd) ??
                timelineRef.current.segments[0];
              return seg?.measureNumber ?? 1;
            })();
          const candidate = renderedNoteHitboxesRef.current.find(
            (hb) => hb.target.measureNumber === targetMeasure && !hb.isRest,
          );
          if (candidate) {
            applySelectedHighlight(candidate.el);
            selectedTargetRef.current = candidate.target;
            setSelectedTarget(candidate.target);
            if (candidate.target.pitchMidi !== null) {
              lastEnteredMidiRef.current = candidate.target.pitchMidi;
            }
            setMeasureSelection([], null, null);
          } else if (alphaTabNoteSelectorRef.current) {
            const atTarget = alphaTabNoteSelectorRef.current(targetMeasure);
            if (atTarget) {
              selectedTargetRef.current = atTarget;
              setSelectedTarget(atTarget);
              if (atTarget.pitchMidi !== null) {
                lastEnteredMidiRef.current = atTarget.pitchMidi;
              }
              setMeasureSelection([], null, null);
            }
          }
        }
      }
      return next;
    });
  }, [setMeasureSelection]);

  useEffect(() => {
    return () => {
      cleanupDragVisuals(dragSessionRef.current);
    };
  }, [cleanupDragVisuals]);

  const resolveNoteTargetAtEvent = useCallback(
    (e: {
      target: EventTarget | null;
      clientX: number;
      clientY: number;
      shiftKey?: boolean;
    }): {
      el: Element;
      target: XmlNoteTarget;
      isChordGroup?: boolean;
      chordElements?: Element[];
    } | null => {
      const targetEl = e.target as Element | null;
      let directHeadMatch: { el: Element; target: XmlNoteTarget } | null = null;
      let sharedStaveNote: {
        el: Element;
        target: XmlNoteTarget;
        members: RenderedNoteHitbox[];
      } | null = null;

      let node: Element | null = targetEl;
      while (node && node !== containerRef.current) {
        const mapped = svgNoteTargetMapRef.current.get(node);
        const mappedMembers = chordGroupMapRef.current.get(node) ?? [];
        const domHeadCount =
          typeof node.querySelectorAll === "function"
            ? node.querySelectorAll("g.vf-notehead").length
            : 0;
        const isSharedChordGroup =
          node.classList?.contains("vf-stavenote") &&
          (mappedMembers.length > 1 || domHeadCount > 1);
        if (mapped) {
          if (isSharedChordGroup) {
            if (!sharedStaveNote) {
              sharedStaveNote = { el: node, target: mapped, members: mappedMembers };
            }
          } else if (!directHeadMatch) {
            directHeadMatch = { el: node, target: mapped };
          }
        } else if (isSharedChordGroup && !sharedStaveNote && mappedMembers.length > 0) {
          sharedStaveNote = { el: node, target: mappedMembers[0].target, members: mappedMembers };
        }
        node = node.parentElement;
      }

      const toResult = (hb: { el: Element; target: XmlNoteTarget; parentStaveNoteEl?: Element | null }) => {
        const staveEl =
          hb.parentStaveNoteEl ??
          (typeof hb.el.closest === "function" ? hb.el.closest("g.vf-stavenote") : null);
        const members = staveEl ? chordGroupMapRef.current.get(staveEl) ?? [] : [];
        if (e.shiftKey && staveEl && members.length > 1) {
          return {
            el: staveEl,
            target: hb.target,
            isChordGroup: true,
            chordElements: members.map((m) => m.el),
          };
        }
        return { el: hb.el, target: hb.target, isChordGroup: false };
      };

      const hasPointerCoords =
        Number.isFinite(e.clientX) &&
        Number.isFinite(e.clientY) &&
        (e.clientX !== 0 || e.clientY !== 0);

      if (hasPointerCoords) {
        const hitboxes = renderedNoteHitboxesRef.current;
        const findClosestHitbox = (pad: number): RenderedNoteHitbox | null => {
          let best: { hb: RenderedNoteHitbox; distSq: number } | null = null;
          for (const hb of hitboxes) {
            if (typeof hb.el.getBoundingClientRect !== "function") continue;
            const rect = hb.el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            if (
              e.clientX >= rect.left - pad &&
              e.clientX <= rect.right + pad &&
              e.clientY >= rect.top - pad &&
              e.clientY <= rect.bottom + pad
            ) {
              const cx = (rect.left + rect.right) / 2;
              const cy = (rect.top + rect.bottom) / 2;
              const distSq = (e.clientX - cx) ** 2 + (e.clientY - cy) ** 2;
              if (!best || distSq < best.distSq) {
                best = { hb, distSq };
              }
            }
          }
          return best?.hb ?? null;
        };

        // Pass 1: exact notehead containment (handles overlapping noteheads such as minor 2nds)
        const strictHit = findClosestHitbox(0);
        if (strictHit) return toResult(strictHit);

        // Pass 2: small boundary tolerance around individual notehead hitboxes
        const paddedHit = findClosestHitbox(6);
        if (paddedHit) return toResult(paddedHit);

        // Pass 3: clicked an accidental or ledger line attached to a stacked chord
        const clickedModifierOrLedger = Boolean(
          targetEl?.closest?.(".vf-modifiers, .vf-accidental, .vf-ledger-line"),
        );
        if (sharedStaveNote && clickedModifierOrLedger && sharedStaveNote.members.length > 0) {
          let closestMember: { hb: RenderedNoteHitbox; dy: number } | null = null;
          for (const m of sharedStaveNote.members) {
            if (typeof m.el.getBoundingClientRect !== "function") continue;
            const rect = m.el.getBoundingClientRect();
            if (rect.width <= 0 && rect.height <= 0) continue;
            const cy = (rect.top + rect.bottom) / 2;
            const dy = Math.abs(e.clientY - cy);
            if (dy <= 24 && (!closestMember || dy < closestMember.dy)) {
              closestMember = { hb: m, dy };
            }
          }
          if (closestMember) return toResult(closestMember.hb);
        }
      }

      if (directHeadMatch) {
        return toResult(directHeadMatch);
      }

      if (sharedStaveNote) {
        return {
          el: sharedStaveNote.el,
          target: sharedStaveNote.target,
          isChordGroup: true,
          chordElements:
            sharedStaveNote.members.length > 0
              ? sharedStaveNote.members.map((m) => m.el)
              : undefined,
        };
      }

      return null;
    },
    [],
  );

  const handleScorePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onMusicXmlChange || (e.button !== undefined && e.button !== 0) || isPlaying) return;
    const pointerTarget = e.target as Element | null;
    if (
      pointerTarget?.closest(
        "input, textarea, select, button, [data-testid='inline-score-text-editor'], [data-testid='inline-tempo-editor']",
      )
    ) {
      return;
    }
    const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
    if (!currentXml) return;

    const hit = resolveNoteTargetAtEvent(e);
    if (hit) {
      if (!editMode) setEditMode(true);
      if (hit.isChordGroup) return;

      const mapped = hit.target;
      const info = getXmlNoteInfo(currentXml, mapped);
      if (!info || info.isRest || !info.step || info.octave === null) return;

      const key = `${mapped.partIndex}:${mapped.staffNumber ?? 1}`;
      const lineSpacingPx = staffLineSpacingMapRef.current.get(key) ?? Math.max(6, 10 * zoom);
      const originLabel = formatPitchLabel(info.step, info.alter, info.octave);
      const initialPitch = computeDiatonicDragPitch(
        { step: info.step, octave: info.octave, alter: info.alter },
        0,
        info.keyFifths,
      );

      dragSessionRef.current = {
        pointerId: e.pointerId,
        noteEl: hit.el as HTMLElement,
        target: mapped,
        originInfo: info,
        originLabel,
        startClientY: e.clientY,
        lineSpacingPx,
        moved: false,
        stepDelta: 0,
        previewPitch: initialPitch,
      };

      applySelectedHighlight(hit.el);
      setSelectedTarget(mapped);
      lastEnteredTargetRef.current = null;
      if (mapped.pitchMidi !== null) lastEnteredMidiRef.current = mapped.pitchMidi;
      setMeasureSelection([], null, null);

      try {
        scrollContainerRef.current?.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore pointer capture restriction in tests/jsdom
      }
      return;
    }

    // Empty staff/measure space -> prepare marquee sweep session
    if (
      Number.isFinite(e.clientX) &&
      Number.isFinite(e.clientY) &&
      containerRef.current &&
      measureRectsRef.current.length > 0 &&
      !resolveTempoMarkingAtEvent(e)
    ) {
      if (!editMode) setEditMode(true);
      const containerRect = containerRef.current.getBoundingClientRect();
      const startX = e.clientX - containerRect.left;
      const startY = e.clientY - containerRect.top;
      const startHit = findMeasureRectAtPoint(measureRectsRef.current, startX, startY);
      measureDragSessionRef.current = {
        pointerId: e.pointerId,
        startX,
        startY,
        startMeasureNumber: startHit?.measureNumber ?? null,
        additive: Boolean(e.ctrlKey || e.metaKey),
        baseMeasures: [...selectedMeasuresRef.current],
        moved: false,
      };
      try {
        scrollContainerRef.current?.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore pointer capture restriction in tests/jsdom
      }
    }
  };

  const handleScorePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const marqueeSession = measureDragSessionRef.current;
    if (marqueeSession && marqueeSession.pointerId === e.pointerId && containerRef.current) {
      if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const curX = e.clientX - containerRect.left;
      const curY = e.clientY - containerRect.top;
      const dx = curX - marqueeSession.startX;
      const dy = curY - marqueeSession.startY;
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (!marqueeSession.moved && Math.hypot(dx, dy) < 6) return;
      marqueeSession.moved = true;
      e.preventDefault();

      const box = {
        left: Math.min(marqueeSession.startX, curX),
        top: Math.min(marqueeSession.startY, curY),
        width: Math.max(2, Math.abs(dx)),
        height: Math.max(2, Math.abs(dy)),
      };
      setMarqueeRect(box);

      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml ?? "";
      const orderedMeasures = currentXml ? getMusicXmlMeasureNumbers(currentXml) : [];
      const sweptSet = new Set<number>();
      for (const r of measureRectsRef.current) {
        if (rectsIntersect(box, r)) {
          if (r.spannedMeasureNumbers && r.spannedMeasureNumbers.length > 1) {
            for (const m of r.spannedMeasureNumbers) sweptSet.add(m);
          } else {
            sweptSet.add(r.measureNumber);
          }
        }
      }
      const endHit = findMeasureRectAtPoint(measureRectsRef.current, curX, curY);
      if (
        marqueeSession.startMeasureNumber !== null &&
        endHit &&
        orderedMeasures.length > 0
      ) {
        for (const m of computeContiguousMeasureRange(
          orderedMeasures,
          marqueeSession.startMeasureNumber,
          endHit.measureNumber,
        )) {
          sweptSet.add(m);
        }
      }

      const combined = marqueeSession.additive
        ? [...marqueeSession.baseMeasures, ...sweptSet]
        : Array.from(sweptSet);
      clearSelectedHighlight();
      selectedTargetRef.current = null;
      setSelectedTarget(null);
      const anchor =
        marqueeSession.startMeasureNumber ?? (combined.length > 0 ? combined[0] : null);
      const focus = endHit?.measureNumber ?? (combined.length > 0 ? combined[combined.length - 1] : null);
      setMeasureSelection(combined, anchor, focus);
      return;
    }

    const session = dragSessionRef.current;
    if (!session) {
      // Lightweight hover affordance without React state churn
      const prevHover = hoveredNoteRef.current;
      const hoverHit = onMusicXmlChange && !isPlaying ? resolveNoteTargetAtEvent(e) : null;
      const nextEl = hoverHit && !hoverHit.isChordGroup && hoverHit.target.pitchMidi !== null ? hoverHit.el : null;
      if (prevHover && prevHover.el !== nextEl) {
        prevHover.el.removeAttribute("data-hovered-notehead");
        if (prevHover.el instanceof HTMLElement || prevHover.el instanceof SVGElement) {
          const isSelected = prevHover.el.getAttribute("data-selected-notehead") === "true";
          (prevHover.el as SVGElement).style.filter = isSelected
            ? "drop-shadow(0 0 4px rgba(124, 58, 237, 0.55))"
            : prevHover.origFilter;
          (prevHover.el as SVGElement).style.cursor = isSelected ? "grab" : prevHover.origCursor;
        }
        hoveredNoteRef.current = null;
      }
      if (nextEl && (!prevHover || prevHover.el !== nextEl)) {
        const origFilter =
          nextEl instanceof HTMLElement || nextEl instanceof SVGElement
            ? (nextEl as SVGElement).style.filter
            : "";
        const origCursor =
          nextEl instanceof HTMLElement || nextEl instanceof SVGElement
            ? (nextEl as SVGElement).style.cursor
            : "";
        nextEl.setAttribute("data-hovered-notehead", "true");
        if (nextEl instanceof HTMLElement || nextEl instanceof SVGElement) {
          const isSelected = nextEl.getAttribute("data-selected-notehead") === "true";
          (nextEl as SVGElement).style.filter = "drop-shadow(0 0 4px rgba(124, 58, 237, 0.55))";
          (nextEl as SVGElement).style.cursor = isSelected || noteInputMode ? "grab" : "ns-resize";
        }
        hoveredNoteRef.current = { el: nextEl, origFilter, origCursor };
      }
      if (scrollContainerRef.current) {
        const isSelected = nextEl?.getAttribute("data-selected-notehead") === "true";
        scrollContainerRef.current.style.cursor = nextEl
          ? isSelected || noteInputMode
            ? "grab"
            : "ns-resize"
          : "";
      }
      return;
    }
    if (session.pointerId !== e.pointerId) return;

    const deltaY = session.startClientY - e.clientY;
    if (!Number.isFinite(deltaY)) return;
    if (!session.moved && Math.abs(deltaY) < 4) return;
    const justStartedMoving = !session.moved;
    session.moved = true;
    e.preventDefault();

    const stepPx = Math.max(3, session.lineSpacingPx / 2);
    const stepDelta = Math.round(deltaY / stepPx);
    const stepChanged = stepDelta !== session.stepDelta;
    if (stepChanged) {
      const nextPitch = computeDiatonicDragPitch(
        {
          step: session.originInfo.step!,
          octave: session.originInfo.octave!,
          alter: session.originInfo.alter,
        },
        stepDelta,
        session.originInfo.keyFifths,
      );
      session.stepDelta = stepDelta;
      session.previewPitch = nextPitch;

      if (activePreviewPitchRef.current !== nextPitch.midi) {
        stopPreviewAudio();
        activePreviewPitchRef.current = nextPitch.midi;
        try {
          midiSynth.startSustainedNote(nextPitch.midi, 82, 0.75, 0);
        } catch {
          // Ignore audio preview errors in restricted/headless environments
        }
      }
    }

    const visualDy = -session.stepDelta * stepPx;
    session.noteEl.style.transform = `translateY(${visualDy}px)`;
    session.noteEl.style.cursor = "grabbing";
    if (scrollContainerRef.current) {
      scrollContainerRef.current.style.cursor = "grabbing";
      scrollContainerRef.current.style.userSelect = "none";
    }

    if (justStartedMoving || stepChanged) {
      const scRect = scrollContainerRef.current?.getBoundingClientRect();
      const noteRect = session.noteEl.getBoundingClientRect();
      const tooltipX = scRect ? noteRect.left - scRect.left + (scrollContainerRef.current?.scrollLeft ?? 0) + 8 : e.clientX;
      const tooltipY = scRect ? Math.max(4, noteRect.top - scRect.top + (scrollContainerRef.current?.scrollTop ?? 0) - 28) : e.clientY - 28;
      setDragTooltip({
        text: `${session.originLabel} → ${session.previewPitch.label}`,
        x: tooltipX,
        y: tooltipY,
      });
    }
  };

  const handleScorePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const marqueeSession = measureDragSessionRef.current;
    if (marqueeSession && marqueeSession.pointerId === e.pointerId) {
      try {
        scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
      const { moved } = marqueeSession;
      measureDragSessionRef.current = null;
      setMarqueeRect(null);
      if (moved) {
        suppressNextClickRef.current = true;
        restoreScoreContainerFocus();
      }
      return;
    }

    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;

    try {
      scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }

    const { moved, stepDelta, target, previewPitch } = session;
    cleanupDragVisuals(session);

    if (moved) {
      suppressNextClickRef.current = true;
      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
      if (stepDelta !== 0 && currentXml) {
        const res = setXmlNotePitch(currentXml, target, {
          step: previewPitch.step,
          octave: previewPitch.octave,
          alter: previewPitch.alter,
        });
        if (res) {
          applyXmlEdit(res.xml, res.nextTarget);
        }
      }
    }
  };

  const handleScorePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const marqueeSession = measureDragSessionRef.current;
    if (marqueeSession && marqueeSession.pointerId === e.pointerId) {
      try {
        scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
      measureDragSessionRef.current = null;
      setMarqueeRect(null);
      return;
    }

    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    try {
      scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    cleanupDragVisuals(session);
  };

  const handleManualScrollSignal = () => {
    if (performance.now() - programmaticScrollAtRef.current < 350) return;
    manualScrollPauseUntilRef.current = performance.now() + 3000;
  };

  const resolveAuditionPitchesForHit = useCallback(
    (
      xml: string | null | undefined,
      hit: {
        el: Element;
        target: XmlNoteTarget;
        isChordGroup?: boolean;
        chordElements?: Element[];
      },
    ): number[] => {
      const resolveSingleTargetMidi = (target: XmlNoteTarget): number | null => {
        if (xml) {
          const info = getXmlNoteInfo(xml, target);
          if (info) {
            return !info.isRest && info.pitchMidi !== null ? info.pitchMidi : null;
          }
        }
        return typeof target.pitchMidi === "number" && Number.isFinite(target.pitchMidi)
          ? target.pitchMidi
          : null;
      };

      if (hit.isChordGroup) {
        const memberTargets: XmlNoteTarget[] = [];
        if (hit.chordElements && hit.chordElements.length > 0) {
          for (const el of hit.chordElements) {
            const t = svgNoteTargetMapRef.current.get(el);
            if (t) memberTargets.push(t);
          }
        } else {
          const mappedMembers = chordGroupMapRef.current.get(hit.el) ?? [];
          if (mappedMembers.length > 0) {
            for (const m of mappedMembers) memberTargets.push(m.target);
          } else if (typeof hit.el.querySelectorAll === "function") {
            for (const head of Array.from(hit.el.querySelectorAll("g.vf-notehead"))) {
              const t = svgNoteTargetMapRef.current.get(head);
              if (t) memberTargets.push(t);
            }
          }
        }

        if (memberTargets.length > 0) {
          const chordMidis: number[] = [];
          for (const t of memberTargets) {
            const midi = resolveSingleTargetMidi(t);
            if (midi !== null) chordMidis.push(midi);
          }
          if (chordMidis.length > 0) {
            return Array.from(new Set(chordMidis));
          }
        }
      }

      const singleMidi = resolveSingleTargetMidi(hit.target);
      return singleMidi !== null ? [singleMidi] : [];
    },
    [],
  );

  const resolveTempoMarkingAtEvent = useCallback(
    (e: { target: EventTarget | null; clientX: number; clientY: number }): TempoHitbox | null => {
      const targetEl = e.target as Element | null;
      if (targetEl) {
        const directHit = tempoHitboxesRef.current.find(
          (t) => t.el && (t.el === targetEl || t.el.contains(targetEl)),
        );
        if (directHit) return directHit;

        const ancestorTempo = targetEl.closest("g.vf-stavetempo, [data-tempo-marking]");
        if (ancestorTempo && containerRef.current?.contains(ancestorTempo)) {
          const mAttr = Number.parseInt(ancestorTempo.getAttribute("data-tempo-measure") || "", 10);
          const bpmAttr = Number.parseFloat(ancestorTempo.getAttribute("data-tempo-bpm") || "");
          const r =
            typeof ancestorTempo.getBoundingClientRect === "function"
              ? ancestorTempo.getBoundingClientRect()
              : null;
          const containerRect = containerRef.current.getBoundingClientRect();
          return {
            el: ancestorTempo,
            measureNumber: Number.isFinite(mAttr) ? mAttr : 1,
            bpm: clampTempoBpm(Number.isFinite(bpmAttr) ? bpmAttr : tempoBpm, tempoBpm),
            left: r && (r.width > 0 || r.height > 0) ? r.left - containerRect.left : 18,
            top: r && (r.width > 0 || r.height > 0) ? r.top - containerRect.top : 14,
            width: r && r.width > 0 ? r.width : 64,
            height: r && r.height > 0 ? r.height : 22,
          };
        }
      }

      const containerRect = containerRef.current?.getBoundingClientRect();
      if (containerRect && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
        const clickX = e.clientX - containerRect.left;
        const clickY = e.clientY - containerRect.top;
        const byRect = tempoHitboxesRef.current.find(
          (t) =>
            clickX >= t.left - 6 &&
            clickX <= t.left + t.width + 6 &&
            clickY >= t.top - 6 &&
            clickY <= t.top + t.height + 6,
        );
        if (byRect) return byRect;
      }

      return null;
    },
    [tempoBpm],
  );

  const openInlineTempoEditor = useCallback((hitbox: TempoHitbox) => {
    setInlineChordSession(null);
    setInlineLyricSession(null);
    setInlineTempoSession({
      measureNumber: hitbox.measureNumber,
      initialBpm: clampTempoBpm(hitbox.bpm, tempoBpm),
      draft: String(clampTempoBpm(hitbox.bpm, tempoBpm)),
      error: null,
      anchor: {
        left: Math.max(8, hitbox.left),
        top: Math.max(4, hitbox.top),
      },
    });
  }, [tempoBpm]);

  const commitInlineTempo = useCallback(() => {
    if (!inlineTempoSession) return;
    const parsed = parseTempoInput(inlineTempoSession.draft);
    const { measureNumber } = inlineTempoSession;
    setInlineTempoSession(null);
    restoreScoreContainerFocus();
    if (parsed === null) return;

    if (scrollContainerRef.current) {
      savedScrollRef.current = {
        top: scrollContainerRef.current.scrollTop,
        left: scrollContainerRef.current.scrollLeft,
      };
    }

    if (onTempoChange) {
      onTempoChange(parsed, measureNumber);
      return;
    }

    const currentXml = lastEditedXmlRef.current ?? resolvedXml ?? musicxml;
    if (!currentXml || !onMusicXmlChange) return;
    const nextXml = updateXmlTempoMarking(currentXml, parsed, { measureNumber });
    if (nextXml) {
      applyXmlEdit(nextXml, selectedTarget, `Tempo: ${parsed} BPM`);
    }
  }, [
    applyXmlEdit,
    inlineTempoSession,
    musicxml,
    onMusicXmlChange,
    onTempoChange,
    resolvedXml,
    restoreScoreContainerFocus,
    selectedTarget,
  ]);

  const handleScoreClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }

    const clickedEl = e.target as Element | null;
    if (
      clickedEl?.closest(
        "input, textarea, select, button, [data-testid='inline-score-text-editor'], [data-testid='inline-tempo-editor']",
      )
    ) {
      return;
    }

    // Close open inline editors if user clicks back onto the score surface
    if (inlineChordSession) setInlineChordSession(null);
    if (inlineLyricSession) setInlineLyricSession(null);
    if (inlineTempoSession) setInlineTempoSession(null);

    // 0. Check rendered OSMD metronome / tempo marking first (without disturbing note selection or scroll)
    if (!isPlaying && (onTempoChange || onMusicXmlChange)) {
      const tempoHit = resolveTempoMarkingAtEvent(e);
      if (tempoHit) {
        e.preventDefault();
        e.stopPropagation();
        openInlineTempoEditor(tempoHit);
        return;
      }
    }

    // 1. Check notehead click: seeks to the clicked note's exact beat offset, selects when paused, and auditions pitched notes
    const hit = resolveNoteTargetAtEvent(e);
    if (hit) {
      const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
      if (!isPlaying) {
        const auditionPitches = resolveAuditionPitchesForHit(currentXml, hit);
        if (auditionPitches.length > 0) {
          midiSynth.auditionNotes(auditionPitches);
        }
      }
      if (!isPlaying && onMusicXmlChange) {
        setEditMode(true);
        if (hit.isChordGroup && hit.chordElements && hit.chordElements.length > 0) {
          applySelectedHighlightElements(hit.chordElements);
        } else {
          applySelectedHighlight(hit.el);
        }
        selectedTargetRef.current = hit.target;
        setSelectedTarget(hit.target);
        lastEnteredTargetRef.current = null;
        if (hit.target.pitchMidi !== null) lastEnteredMidiRef.current = hit.target.pitchMidi;
        setMeasureSelection([], null, null);
      }
      if (onSeek) {
        const targetSec = resolveScoreSeekSec({
          timeline,
          playbackSequence,
          measureNumber: hit.target.measureNumber,
          onsetWhole: hit.target.onsetWhole,
          fallbackTempoBpm: tempoBpm,
        });
        if (targetSec !== null) {
          onSeek(targetSec);
        }
      }
      return;
    }

    // 2. Check empty measure area via rendered measure bounding rects
    if (containerRef.current && measureRectsRef.current.length > 0) {
      const containerRect = containerRef.current.getBoundingClientRect();
      const clickX = e.clientX - containerRect.left;
      const clickY = e.clientY - containerRect.top;
      const hitMeasure = findMeasureRectAtPoint(measureRectsRef.current, clickX, clickY);
      if (hitMeasure) {
        if (!isPlaying && onMusicXmlChange) {
          if (!editMode) setEditMode(true);
          clearSelectedHighlight();
          selectedTargetRef.current = null;
          setSelectedTarget(null);
          const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml ?? "";
          const orderedMeasures = currentXml ? getMusicXmlMeasureNumbers(currentXml) : [];
          const hitSpanned =
            hitMeasure.spannedMeasureNumbers && hitMeasure.spannedMeasureNumbers.length > 1
              ? hitMeasure.spannedMeasureNumbers
              : [hitMeasure.measureNumber];
          if (e.shiftKey) {
            const anchor =
              selectionAnchorMeasureRef.current ??
              selectedMeasureNumberRef.current ??
              selectedMeasuresRef.current[0] ??
              hitSpanned[0];
            const endTarget =
              anchor <= hitSpanned[0] ? hitSpanned[hitSpanned.length - 1] : hitSpanned[0];
            const range =
              orderedMeasures.length > 0
                ? computeContiguousMeasureRange(orderedMeasures, anchor, endTarget)
                : hitSpanned;
            setMeasureSelection(range, anchor, endTarget);
          } else if (e.ctrlKey || e.metaKey) {
            let nextSelected = [...selectedMeasuresRef.current];
            for (const m of hitSpanned) {
              nextSelected =
                orderedMeasures.length > 0
                  ? toggleMeasureInSelection(orderedMeasures, nextSelected, m)
                  : nextSelected.includes(m)
                    ? nextSelected.filter((x) => x !== m)
                    : [...nextSelected, m];
            }
            const stillIncluded = hitSpanned.some((m) => nextSelected.includes(m));
            const nextAnchor = stillIncluded
              ? (selectionAnchorMeasureRef.current ?? hitSpanned[0])
              : nextSelected[0] ?? null;
            const nextFocus = stillIncluded
              ? hitSpanned[hitSpanned.length - 1]
              : nextSelected[nextSelected.length - 1] ?? null;
            setMeasureSelection(nextSelected, nextAnchor, nextFocus);
          } else {
            setMeasureSelection(
              hitSpanned,
              hitSpanned[0],
              hitSpanned[hitSpanned.length - 1],
            );
          }
        }
        if (onSeek && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
          const targetSec = resolveScoreSeekSec({
            timeline,
            playbackSequence,
            measureNumber: hitMeasure.measureNumber,
            measureIndex: hitMeasure.measureIndex,
            fallbackTempoBpm: tempoBpm,
          });
          if (targetSec !== null) {
            onSeek(targetSec);
          }
        }
        return;
      }
      // Clicked outside any valid measure: clear selection in edit mode, never corrupt playback position
      if (!isPlaying && editMode) {
        clearSelectedHighlight();
        setSelectedTarget(null);
        setMeasureSelection([], null, null);
      }
      return;
    }

    // 3. Fallback when measureRectsRef is unpopulated (e.g. lightweight mocked OSMD GraphicSheet)
    if (!onSeek || !osmdRef.current || !containerRef.current) return;
    const measureList = osmdRef.current.GraphicSheet?.MeasureList;
    if (!measureList || measureList.length === 0) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const clickX = e.clientX - containerRect.left;
    const clickY = e.clientY - containerRect.top;
    const scale = 10 * zoom;
    const osmdX = clickX / scale;
    const osmdY = clickY / scale;

    for (let rowIdx = 0; rowIdx < measureList.length; rowIdx++) {
      const row = measureList[rowIdx];
      const gm = row?.[0];
      if (!gm || !gm.PositionAndShape) continue;
      const pos = gm.PositionAndShape.AbsolutePosition;
      const size = gm.PositionAndShape.Size;
      if (!pos || !size) continue;
      if (osmdX >= pos.x && osmdX <= pos.x + size.width && osmdY >= pos.y - 2 && osmdY <= pos.y + size.height + 2) {
        const mNum = gm.MeasureNumber ?? gm.parentSourceMeasure?.MeasureNumber;
        const targetSec = resolveScoreSeekSec({
          timeline,
          playbackSequence,
          measureNumber: typeof mNum === "number" ? mNum : rowIdx + 1,
          measureIndex: rowIdx,
          fallbackTempoBpm: tempoBpm,
        });
        if (targetSec !== null) {
          onSeek(targetSec);
        }
        return;
      }
    }
  };

  const handleScoreDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onMusicXmlChange && !onTempoChange) return;
    if (!(resolvedXml ?? musicxml)) return;

    if (!isPlaying) {
      const tempoHit = resolveTempoMarkingAtEvent(e);
      if (tempoHit) {
        e.preventDefault();
        e.stopPropagation();
        openInlineTempoEditor(tempoHit);
        return;
      }
    }
    if (!onMusicXmlChange) return;
    const targetEl = e.target as Element | null;
    const containerRect = containerRef.current?.getBoundingClientRect();
    const clickX = containerRect ? e.clientX - containerRect.left : NaN;
    const clickY = containerRect ? e.clientY - containerRect.top : NaN;

    // 1. Double-clicked a rendered chord symbol
    const chordHit =
      chordHitboxesRef.current.find(
        (c) => c.el && targetEl && (c.el === targetEl || c.el.contains(targetEl)),
      ) ??
      (Number.isFinite(clickX) && Number.isFinite(clickY)
        ? chordHitboxesRef.current.find(
          (c) =>
            clickX >= c.left - 8 &&
            clickX <= c.left + c.width + 8 &&
            clickY >= c.top - 8 &&
            clickY <= c.top + c.height + 8,
        )
        : undefined);
    if (chordHit) {
      e.preventDefault();
      e.stopPropagation();
      openChordEditor({
        measureNumber: chordHit.measureNumber,
        onsetWhole: chordHit.onsetWhole,
        partIndex: chordHit.partIndex,
        existingHarmonyIndex: chordHit.harmonyIndexInMeasure,
        existingSymbol: chordHit.symbol,
      });
      return;
    }

    // 2. Double-clicked a rendered lyric syllable
    const lyricHit =
      lyricHitboxesRef.current.find(
        (l) => l.el && targetEl && (l.el === targetEl || l.el.contains(targetEl)),
      ) ??
      (Number.isFinite(clickX) && Number.isFinite(clickY)
        ? lyricHitboxesRef.current.find(
          (l) =>
            clickX >= l.left - 8 &&
            clickX <= l.left + l.width + 8 &&
            clickY >= l.top - 8 &&
            clickY <= l.top + l.height + 8,
        )
        : undefined);
    if (lyricHit) {
      e.preventDefault();
      e.stopPropagation();
      openLyricEditor(lyricHit.target, lyricHit.verse);
    }
  };

  const activeXml = liveRecordingPreviewXml ?? authoritativeXml ?? resolvedXml ?? musicxml ?? "";
  const effectiveNoteCount =
    notes.length > 0 ? notes.length : activeXml.includes("<pitch>") ? 1 : 0;
  const effectiveMeasureNums = activeXml ? getMusicXmlMeasureNumbers(activeXml) : [];
  const effectiveMeasureCount = effectiveMeasureNums.length;
  const effectiveScoreStructure = extractedScoreStructure;
  const effectiveHasPickup =
    workspaceConfig?.hasPickup ?? effectiveScoreStructure?.hasPickup ?? false;
  const effectivePickupBeats =
    workspaceConfig?.pickupBeats ?? effectiveScoreStructure?.pickupBeatsInUnit ?? 1;

  const canEditScore = Boolean(onMusicXmlChange);

  const commonMenuBarProps = {
    sidebarOpen,
    onToggleSidebar: () => setSidebarOpen((v) => !v),
    onOpenSidebarSection: handleOpenSidebarSection,
    canEdit: canEditScore,
    editMode,
    isPlaying,
    onTogglePlay,
    onStopPlay,
    onToggleEditMode: () => {
      if (!editMode && isPlaying) {
        onTogglePlay?.();
      }
      setEditMode((v) => !v);
      clearSelectedHighlight();
      setSelectedTarget(null);
      setMeasureSelection([], null, null);
    },
    onUndo: onUndo
      ? () => {
        onUndo();
        restoreScoreContainerFocus();
      }
      : undefined,
    canUndo,
    onRedo: onRedo
      ? () => {
        onRedo();
        restoreScoreContainerFocus();
      }
      : undefined,
    canRedo,
    onCopyMeasure: onMusicXmlChange ? handleCopySelectedMeasure : undefined,
    onPasteMeasure: onMusicXmlChange ? handlePasteSelectedMeasure : undefined,
    canPasteMeasure: Boolean(copiedMeasureXml),
    hasSelectedMeasure:
      selectedTarget !== null || selectedMeasures.length > 0 || selectedMeasureNumber !== null,
    hasSelection: selectedTarget !== null || selectedMeasures.length > 0,
    selectedMeasureCount:
      selectedMeasures.length > 0
        ? selectedMeasures.length
        : selectedTarget !== null || selectedMeasureNumber !== null
          ? 1
          : 0,
    onClearSelectedMeasures: onMusicXmlChange ? handleClearSelectedMeasures : undefined,
    onRemoveSelectedMeasures: onMusicXmlChange ? handleRemoveSelectedMeasures : undefined,
    onDeleteSelection: onMusicXmlChange ? handleDeleteCurrentSelection : undefined,
    onSelectAllMeasures: activeXml ? handleSelectAllMeasures : undefined,
    onNewPlayground: workspaceConfig?.onNewPlayground,
    onOpenExportCenter: workspaceConfig?.onOpenExportCenter,
    onQuickExport: workspaceConfig?.onQuickExport,
    onPrintPdf,
    isPrintingPdf,
    canPrintPdf,
    zoom,
    onZoomIn: () => setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(1)))),
    onZoomOut: () => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(1)))),
    onResetZoom: () => setZoom(1.0),
    canZoomIn: zoom < 1.6,
    canZoomOut: zoom > 0.5,
    showReferenceSheet:
      workspaceConfig?.showReferenceSheet ?? referenceSheetSplit?.enabled ?? false,
    onToggleReferenceSheet: workspaceConfig?.onToggleReferenceSheet,
    isFocusMode,
    onToggleFocusMode,
    hasChords: chords.length > 0 || /<harmony\b/i.test(activeXml),
    showChordSymbols: effectiveShowChords,
    onToggleChordSymbols: handleToggleChords,
    canToggleMixer: workspaceConfig?.canToggleMixer,
    mixerOpen: workspaceConfig?.mixerOpen,
    onToggleMixer: workspaceConfig?.onToggleMixer,
    followCursor,
    onToggleFollowCursor: () => setFollowCursor((v) => !v),
    canSwitchEngine: true,
    engine,
    onEngineChange: handleEngineChange,
    scoreDarkMode,
    hasScoreDarkOverride: scoreDarkOverride !== null,
    onToggleScoreDarkMode: handleToggleScoreDarkMode,
    onResetScoreDarkMode: handleResetScoreDarkMode,
    noteInputActive: noteInputMode,
    onToggleNoteInput: onMusicXmlChange ? toggleNoteInputMode : undefined,
    onAddMeasure: onMusicXmlChange
      ? () => {
        if (!editMode) setEditMode(true);
        const nextXml = addMeasureToAllParts(activeXml, selectedTarget?.measureNumber);
        if (nextXml) applyXmlEdit(nextXml);
      }
      : undefined,
    onAddChordSymbol: onMusicXmlChange ? () => openChordEditor() : undefined,
    onAddLyrics: onMusicXmlChange ? () => openLyricEditor() : undefined,
    onAddTempoMarking: onMusicXmlChange ? handleAddTempoMarking : undefined,
    keyFifths,
    keyMode,
    noteCount: effectiveNoteCount,
    onApplyKeyChange: onApplyKeySignature,
    formatAvailable: Boolean(
      workspaceConfig?.onTimeSignatureChange ||
      workspaceConfig?.onPickupChange ||
      workspaceConfig?.onClefModeChange ||
      onApplyKeySignature,
    ),
    midiSupported: midiController.webMidi.isSupported,
    midiConnected: midiController.webMidi.status === "connected",
    onToggleMidiConnection: onMusicXmlChange
      ? () => {
        if (midiController.webMidi.status === "connected") {
          midiController.disconnectMidi();
        } else {
          void midiController.webMidi.connect();
        }
      }
      : undefined,
    micActive: midiController.micActive,
    onToggleMicInput: onMusicXmlChange
      ? () => {
        if (midiController.micActive) {
          midiController.stopMicInput(false);
        } else {
          void midiController.startMicInput();
        }
      }
      : undefined,
    hasMetronome: midiController.hasMetronomeControls,
    metronomeEnabled: Boolean(midiController.metronomeSettings?.enabled),
    metronomePopoverOpen,
    onToggleMetronome: midiController.hasMetronomeControls
      ? midiController.toggleStandaloneMetronome
      : undefined,
    onToggleMetronomePopover: midiController.hasMetronomeControls
      ? () => setMetronomePopoverOpen((v) => !v)
      : undefined,
    hasMultiVoiceInSelection:
      (selectedTarget !== null || selectedMeasures.length > 0 || selectedMeasureNumber !== null) &&
      hasMultiVoiceInXml(activeXml, {
        measureNumber: selectedTarget?.measureNumber ?? selectedMeasureNumber,
        measureNumbers: selectedMeasures.length > 0 ? selectedMeasures : undefined,
        staffNumber: selectedTarget?.staffNumber ?? null,
      }),
    hasMultiVoiceInScore: hasMultiVoiceInXml(activeXml),
    onMergeVoicesSelection: onMusicXmlChange
      ? () => handleMergeVoices("measure")
      : undefined,
    onMergeVoicesScore: onMusicXmlChange
      ? () => handleMergeVoices("score")
      : undefined,
    stringModulatorPreset: midiController.stringModulatorPreset,
    onSelectStringModulatorPreset: midiController.setStringModulatorPreset,
  };

  if (payloadStatus === "empty" && !musicxml?.trim()) {
    return (
      <div
        data-testid="sheet-music-empty"
        className="flex h-64 items-center justify-center rounded-xl border border-[#27273A] bg-[#09090F] px-6 text-center text-sm text-[#A1A1AA]"
      >
        No sheet music XML available for this project. Click Re-Transcribe or Re-Process Score to generate notation.
      </div>
    );
  }

  const focusedMeasureNum = selectedTarget?.measureNumber ?? selectedMeasureNumber;
  const activeMeasureInfo =
    focusedMeasureNum !== null && focusedMeasureNum !== undefined && effectiveScoreStructure
      ? effectiveScoreStructure.measures.find((m) => m.measureNumber === focusedMeasureNum) ?? null
      : null;

  const applyMeterChange = (payload: MeasureMeterChangePayload) => {
    const res = setMeasureBeatsOrMeter(activeXml, {
      measureNumber: payload.measureNumber,
      mode: payload.mode,
      beats: payload.beats,
      beatType: payload.beatType,
      showMeterChange: payload.showMeterChange,
      forceTruncate: payload.forceTruncate,
    });
    if (!res) return;
    if (res.requiresOverflowConfirmation) {
      setPendingOverflow({
        message: res.overflowMessage || "Shortening this measure will truncate notes.",
        onConfirmTruncate: () => {
          setPendingOverflow(null);
          applyMeterChange({ ...payload, forceTruncate: true });
        },
      });
      return;
    }
    setPaletteStatusMsg(null);
    applyXmlEdit(res.xml, selectedTarget);
  };

  const handleApplyTimeSignature = (nextTimeSig: string) => {
    const [bStr, btStr] = nextTimeSig.split("/", 2);
    const parsedBeats = Number.parseInt((bStr || "").trim(), 10);
    const parsedBeatType = Number.parseInt((btStr || "").trim(), 10);
    if (!Number.isFinite(parsedBeats) || !Number.isFinite(parsedBeatType)) return;
    const beats = Math.max(1, Math.min(16, parsedBeats));
    const beatType = [2, 4, 8, 16].includes(parsedBeatType) ? parsedBeatType : 4;
    const normalizedSig = `${beats}/${beatType}`;

    if (effectiveMetronomeSettings.timeSignatureOverride) {
      effectiveOnMetronomeSettingsChange({
        ...effectiveMetronomeSettings,
        timeSignatureOverride: null,
      });
    }

    const firstMeasureNum = effectiveScoreStructure?.measures[0]?.measureNumber ?? 1;
    const targetMeasure =
      selectedTargetRef.current?.measureNumber ?? selectedMeasureNumberRef.current ?? firstMeasureNum;

    if (targetMeasure === firstMeasureNum && workspaceConfig?.onTimeSignatureChange) {
      workspaceConfig.onTimeSignatureChange(normalizedSig);
      return;
    }

    if (!onMusicXmlChange) return;
    applyMeterChange({
      measureNumber: targetMeasure,
      mode: "from_this_measure_onward",
      beats,
      beatType,
      showMeterChange: true,
      forceTruncate: true,
    });
  };

  const handleSelectDuration = (dur: EditableNoteType) => {
    setAutoDurationEnabled(false);
    setActiveDuration(dur);
    if (!selectedTarget) return;
    const res = setXmlNoteDuration(activeXml, selectedTarget, dur, {
      rebalanceMeasure: true,
    });
    if (res) {
      if (res.changed) applyXmlEdit(res.xml, res.nextTarget);
      else if (res.warning) setPaletteStatusMsg(res.warning);
    }
  };

  const handleToggleDot = () => {
    if (selectedTarget) {
      const res = toggleXmlNoteDot(activeXml, selectedTarget, {
        rebalanceMeasure: true,
      });
      if (res) {
        setActiveDotted(res.dotted);
        if (res.changed) applyXmlEdit(res.xml, res.nextTarget);
        else if (res.warning) setPaletteStatusMsg(res.warning);
      }
    } else {
      setActiveDotted((v) => !v);
    }
  };

  const handleToggleRest = () => {
    if (selectedTarget) {
      const info = getXmlNoteInfo(activeXml, selectedTarget);
      if (info && !info.isRest) {
        const res = convertXmlNoteToRest(activeXml, selectedTarget);
        if (res) applyXmlEdit(res.xml, res.nextTarget);
        return;
      }
    }
    setRestInputMode((v) => !v);
  };

  const handleSelectAccidental = (acc: XmlAccidentalType) => {
    if (!selectedTarget) return;
    const res = setXmlNoteAccidental(activeXml, selectedTarget, acc);
    if (res) applyXmlEdit(res.xml, res.nextTarget);
  };

  const handleToggleTie = () => {
    if (!selectedTarget) return;
    const res = toggleXmlNoteTie(activeXml, selectedTarget);
    if (res.changed) applyXmlEdit(res.xml, res.nextTarget ?? selectedTarget);
    else if (res.message) setPaletteStatusMsg(res.message);
  };

  const handleToggleSlur = () => {
    if (!selectedTarget) return;
    const res = toggleXmlNoteSlur(activeXml, selectedTarget);
    if (res.changed) applyXmlEdit(res.xml, selectedTarget);
    else if (res.message) setPaletteStatusMsg(res.message);
  };

  const handleToggleArticulation = (art: XmlArticulationType) => {
    if (!selectedTarget) return;
    const res = toggleXmlNoteArticulation(activeXml, selectedTarget, art);
    if (res) applyXmlEdit(res.xml, selectedTarget);
  };

  const handleToggleTriplet = () => {
    if (!selectedTarget) {
      setActiveTupletActual((prev) => (prev === 3 ? null : 3));
      return;
    }
    const res = toggleXmlNoteTuplet(activeXml, selectedTarget, 3, {
      rebalanceMeasure: true,
    });
    if (res) {
      setActiveTupletActual(res.actualNotes);
      if (res.warning) setPaletteStatusMsg(res.warning);
      else applyXmlEdit(res.xml, res.nextTarget);
    }
  };

  const handleFlipStem = () => {
    if (!selectedTarget) return;
    const res = flipXmlNoteStem(activeXml, selectedTarget);
    if (res) applyXmlEdit(res.xml, selectedTarget);
  };

  const handleSelectVoice = (voice: "1" | "2") => {
    setActiveVoice(voice);
    if (!selectedTarget) return;
    const res = setXmlNoteVoice(activeXml, selectedTarget, voice);
    if (res) applyXmlEdit(res.xml, selectedTarget);
  };

  function handleMergeVoices(scope: "measure" | "staff" | "score") {
    if (!onMusicXmlChange || !activeXml.trim()) return;
    const measureList = selectedMeasures.length > 0 ? selectedMeasures : undefined;
    const targetMeasure = selectedTarget?.measureNumber ?? selectedMeasureNumber;
    const res = mergeVoicesToV1InXml(activeXml, {
      scope,
      measureNumber: scope === "measure" ? targetMeasure : null,
      measureNumbers: scope === "measure" ? measureList : undefined,
      staffNumber: scope !== "score" ? selectedTarget?.staffNumber ?? null : null,
    });
    if (!res.changed) return;
    const nextTarget = selectedTarget ? { ...selectedTarget, voice: "1" } : null;
    const msg =
      res.preservedPolyphonyCount > 0
        ? `Merged ${res.mergedNoteCount} non-overlapping note(s) to Voice 1 (preserved ${res.preservedPolyphonyCount} polyphonic note(s)).`
        : `Merged ${res.mergedNoteCount} note(s) to Voice 1.`;
    applyXmlEdit(res.xml, nextTarget, msg);
  }

  const handleTransposeNote = (semitones: number) => {
    if (!selectedTarget) return;
    const res = transposeXmlNote(activeXml, selectedTarget, semitones);
    if (res) applyXmlEdit(res.xml, res.nextTarget);
  };

  const handleAddMeasure = () => {
    const nextXml = addMeasureToAllParts(activeXml, selectedTarget?.measureNumber);
    if (nextXml) applyXmlEdit(nextXml);
  };

  const handleDeleteMeasure = () => {
    const targetList =
      selectedMeasures.length > 0
        ? selectedMeasures
        : selectedTarget?.measureNumber !== undefined
          ? [selectedTarget.measureNumber]
          : selectedMeasureNumber !== null
            ? [selectedMeasureNumber]
            : [];
    if (targetList.length === 0) return;
    const isSingleMeasure = effectiveMeasureCount <= 1;
    const promptText =
      isSingleMeasure || targetList.length >= effectiveMeasureCount
        ? "Clear score into one empty Measure 1 with full-measure rests?"
        : targetList.length > 1
          ? `Remove ${targetList.length} selected measures (${formatMeasureRanges(targetList)}) across all parts?`
          : `Delete measure ${targetList[0]} across all parts?`;
    if (typeof window.confirm === "function" && !window.confirm(promptText)) {
      return;
    }
    if (commitBatchMeasureRemove(targetList)) {
      restoreScoreContainerFocus();
    }
  };

  return (
    <div
      data-testid="sheet-music-viewer"
      data-focus-mode={isFocusMode ? "true" : "false"}
      className={
        isFocusMode
          ? "fixed inset-0 z-50 flex flex-col gap-1.5 bg-white dark:bg-[#09090F] p-2 sm:p-3 w-screen h-screen overflow-hidden"
          : "flex flex-col gap-1.5 w-full min-w-0 max-w-full rounded-xl border border-stone-200 dark:border-[#27273A] overflow-hidden bg-stone-50/40 dark:bg-[#09090F]"
      }
    >
      {/* Area 1: Slim Top Menu Bar + Floating Metronome Anchor */}
      <div className="relative shrink-0">
        <NotationMenuBar {...commonMenuBarProps} />
        <FloatingMetronomePopover
          open={metronomePopoverOpen}
          onClose={() => setMetronomePopoverOpen(false)}
          anchorRef={metronomeButtonRef}
          tempoBpm={effectiveTempoBpm}
          activeExpression={activeTempoExpression}
          onApplyTempo={handleApplyTempo}
          metronomeSettings={effectiveMetronomeSettings}
          onChangeMetronomeSettings={effectiveOnMetronomeSettingsChange}
          onToggleMetronome={midiController.toggleStandaloneMetronome}
          timeSignature={effectiveScoreTimeSignature}
          onApplyTimeSignature={
            workspaceConfig?.onTimeSignatureChange || onMusicXmlChange
              ? handleApplyTimeSignature
              : undefined
          }
        />
      </div>

      {printError && (
        <div
          role="alert"
          className="mx-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 font-medium dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
        >
          {printError}
        </div>
      )}

      {/* Area 2: Single-Row Note Input & Transport Toolbar + Mic Status */}
      {editMode && (
        <div className="flex flex-col gap-1 shrink-0">
          <NotationCommandPalette
            isPlaying={isPlaying}
            noteInputMode={noteInputMode}
            onToggleNoteInputMode={toggleNoteInputMode}
            restInputMode={restInputMode}
            autoDurationEnabled={autoDurationEnabled}
            activeTupletActual={activeTupletActual}
            activeDuration={activeDuration}
            activeDotted={activeDotted}
            activeVoice={activeVoice}
            keyFifths={keyFifths}
            selectedTarget={selectedTarget}
            selectedMeasureNumber={selectedMeasureNumber}
            selectedMeasures={selectedMeasures}
            noteInfo={noteInfo}
            statusMessage={paletteStatusMsg}
            hideInlineMetaControls={externalToolbarControls}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={
              onUndo
                ? () => {
                  onUndo();
                  restoreScoreContainerFocus();
                }
                : undefined
            }
            onRedo={
              onRedo
                ? () => {
                  onRedo();
                  restoreScoreContainerFocus();
                }
                : undefined
            }
            onSelectDuration={handleSelectDuration}
            onToggleDot={handleToggleDot}
            onToggleRest={handleToggleRest}
            onSelectAccidental={handleSelectAccidental}
            onToggleTie={handleToggleTie}
            onToggleSlur={handleToggleSlur}
            onToggleArticulation={handleToggleArticulation}
            onToggleTriplet={handleToggleTriplet}
            onFlipStem={handleFlipStem}
            onSelectVoice={handleSelectVoice}
            midiController={midiController}
            onTogglePlay={onTogglePlay}
            onStopPlay={onStopPlay}
            metronomePopoverOpen={metronomePopoverOpen}
            onToggleMetronomePopover={() => setMetronomePopoverOpen((v) => !v)}
            metronomeButtonRef={metronomeButtonRef}
          />
          {onMusicXmlChange && <NotationMicStatusStrip controller={midiController} />}
        </div>
      )}

      {renderError && (
        <div className="mx-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
          {renderError}
        </div>
      )}

      {/* Area 3: Left Inspector Sidebar + Score Canvas (with optional Reference Split) */}
      <div className="flex flex-1 min-h-0 min-w-0 items-stretch">
        {sidebarOpen && (
          <NotationInspectorSidebar
            activeTab={sidebarTab}
            onTabChange={setSidebarTab}
            expandedAccordions={expandedAccordions}
            onToggleAccordion={toggleAccordion}
            width={sidebarWidth}
            onWidthChange={setSidebarWidth}
            scoreTitle={scoreTitle || "Untitled Score"}
            measureCount={effectiveMeasureCount}
            tempoBpm={effectiveTempoBpm}
            timeSignature={effectiveScoreTimeSignature}
            clefMode={clefMode}
            keyFifths={keyFifths}
            keyMode={keyMode}
            noteCount={effectiveNoteCount}
            hasPickup={effectiveHasPickup}
            pickupBeats={effectivePickupBeats}
            onApplyKeyChange={onApplyKeySignature}
            onTimeSignatureChange={workspaceConfig?.onTimeSignatureChange}
            onPickupChange={workspaceConfig?.onPickupChange}
            onClefModeChange={workspaceConfig?.onClefModeChange}
            isPlaying={isPlaying}
            editMode={editMode}
            activeDuration={activeDuration}
            activeDotted={activeDotted}
            activeVoice={activeVoice}
            selectedTarget={selectedTarget}
            selectedMeasureNumber={selectedMeasureNumber}
            selectedMeasures={selectedMeasures}
            noteInfo={noteInfo}
            chordSiblings={chordSiblings}
            onSelectTarget={(nextTarget) => {
              selectedTargetRef.current = nextTarget;
              setSelectedTarget(nextTarget);
              if (nextTarget.pitchMidi !== null) {
                midiSynth.auditionNotes([nextTarget.pitchMidi]);
              }
              const matchedHb = findRenderedHitboxForTarget(nextTarget);
              if (matchedHb) {
                applySelectedHighlight(matchedHb.el);
              }
            }}
            activeMeasureInfo={activeMeasureInfo}
            popoverResetTick={popoverResetTick}
            pendingOverflow={pendingOverflow}
            onDismissOverflow={() => setPendingOverflow(null)}
            onSelectAccidental={handleSelectAccidental}
            onToggleTie={handleToggleTie}
            onToggleSlur={handleToggleSlur}
            onToggleArticulation={handleToggleArticulation}
            onFlipStem={handleFlipStem}
            onSelectVoice={handleSelectVoice}
            onTranspose={handleTransposeNote}
            onAddMeasure={handleAddMeasure}
            onDeleteMeasure={handleDeleteMeasure}
            onClearSelectedMeasures={onMusicXmlChange ? handleClearSelectedMeasures : undefined}
            onCopyMeasure={onMusicXmlChange ? handleCopySelectedMeasure : undefined}
            onPasteMeasure={onMusicXmlChange ? handlePasteSelectedMeasure : undefined}
            canPasteMeasure={Boolean(copiedMeasureXml)}
            onApplyMeasureMeter={onMusicXmlChange ? applyMeterChange : undefined}
            onToggleRepeatBarline={
              onMusicXmlChange
                ? (measureNum, kind, count) => {
                  const res = toggleMeasureRepeatBarline(activeXml, measureNum, kind, count);
                  if (!res) return;
                  applyXmlEdit(res.xml, selectedTarget, res.message ?? null);
                }
                : undefined
            }
            onSetRepeatCount={
              onMusicXmlChange
                ? (measureNum, count) => {
                  const next = setMeasureRepeatCount(activeXml, measureNum, count);
                  if (next) applyXmlEdit(next, selectedTarget);
                }
                : undefined
            }
            onSetVoltaEnding={
              onMusicXmlChange
                ? (measureNum, action) => {
                  const res = setMeasureVoltaEnding(activeXml, measureNum, action);
                  if (!res) return;
                  applyXmlEdit(res.xml, selectedTarget, res.warning ?? null);
                }
                : undefined
            }
            onToggleNavigationMarker={
              onMusicXmlChange
                ? (measureNum, marker: NavigationMarkerType) => {
                  const res = toggleMeasureNavigationMarker(activeXml, measureNum, marker);
                  if (!res) return;
                  applyXmlEdit(res.xml, selectedTarget, res.warning ?? null);
                }
                : undefined
            }
            onOpenChordEditor={onMusicXmlChange ? () => openChordEditor() : undefined}
            onOpenLyricEditor={onMusicXmlChange ? () => openLyricEditor() : undefined}
            onAddTempoMarking={onMusicXmlChange ? handleAddTempoMarking : undefined}
            isChordEditorOpen={Boolean(inlineChordSession)}
            isLyricEditorOpen={Boolean(inlineLyricSession)}
            hasMultiVoiceInSelection={commonMenuBarProps.hasMultiVoiceInSelection}
            hasMultiVoiceInScore={commonMenuBarProps.hasMultiVoiceInScore}
            onMergeVoicesSelection={commonMenuBarProps.onMergeVoicesSelection}
            onMergeVoicesScore={commonMenuBarProps.onMergeVoicesScore}
            midiController={midiController}
            onTempoChange={onTempoChange}
            activeTempoExpression={activeTempoExpression}
            onApplyTempo={handleApplyTempo}
          />
        )}

        <div className={`flex-1 min-w-0 flex flex-col ${isFocusMode ? "min-h-0 h-full" : ""}`}>
          {engine === "alphatab" ? (
            <AlphaTabSheetViewer
              musicxml={activeXml || musicxml}
              scoreTitle={scoreTitle}
              notes={notes}
              chords={chords}
              showChordSymbols={effectiveShowChords}
              onToggleChordSymbols={handleToggleChords}
              playheadSec={playheadSec}
              isPlaying={isPlaying}
              tempoBpm={tempoBpm}
              keyFifths={keyFifths}
              keyMode={keyMode}
              onApplyKeySignature={onApplyKeySignature}
              playbackRate={playbackRate}
              tracks={tracks}
              satbSoloVoice={satbSoloVoice}
              satbMutedVoices={satbMutedVoices}
              onTogglePlay={onTogglePlay}
              onStopPlay={onStopPlay}
              onSeek={onSeek}
              isFocusMode={isFocusMode}
              onToggleFocusMode={onToggleFocusMode}
              onPrintPdf={onPrintPdf}
              isPrintingPdf={isPrintingPdf}
              canPrintPdf={canPrintPdf}
              printError={printError}
              playbackSequence={playbackSequence}
              referenceSheetSplit={referenceSheetSplit}
              hideToolbar={true}
              externalZoom={zoom}
              externalFollowCursor={followCursor}
              externalScoreDarkMode={scoreDarkMode}
              canEdit={canEditScore}
              editMode={editMode}
              noteInputMode={noteInputMode}
              selectedTarget={selectedTarget}
              selectedMeasures={selectedMeasures}
              selectionAnchorMeasure={selectionAnchorMeasure}
              onCommitNotePitch={(target, pitch) => {
                const currentXml = authoritativeXmlRef.current ?? resolvedXmlRef.current ?? musicxml;
                if (!currentXml) return;
                const res = setXmlNotePitch(currentXml, target, {
                  step: pitch.step,
                  octave: pitch.octave,
                  alter: pitch.alter ?? 0,
                });
                if (res) {
                  applyXmlEdit(res.xml, res.nextTarget);
                }
              }}
              onRegisterNoteSelector={(fn) => {
                alphaTabNoteSelectorRef.current = fn;
              }}
              onSelectNoteTarget={(nextTarget) => {
                if (!editMode && onMusicXmlChange) setEditMode(true);
                selectedTargetRef.current = nextTarget;
                setSelectedTarget(nextTarget);
                lastEnteredTargetRef.current = null;
                if (nextTarget && nextTarget.pitchMidi !== null) {
                  lastEnteredMidiRef.current = nextTarget.pitchMidi;
                }
              }}
              onSelectMeasures={(measures, anchor, focus) => {
                if (!editMode && onMusicXmlChange) setEditMode(true);
                setMeasureSelection(measures, anchor, focus);
              }}
              onClearAllSelection={() => {
                clearSelectedHighlight();
                selectedTargetRef.current = null;
                setSelectedTarget(null);
                setMeasureSelection([], null, null);
              }}
              scrollContainerExternalRef={scrollContainerRef}
            />
          ) : (
            <ReferenceSplitLayout config={referenceSheetSplit} isFocusMode={isFocusMode}>
              <div
                ref={scrollContainerRef}
                tabIndex={-1}
                data-testid="sheet-music-scroll-container"
                data-editable={onMusicXmlChange ? "true" : "false"}
                data-score-dark={scoreDarkMode ? "true" : "false"}
                onClick={handleScoreClick}
                onDoubleClick={handleScoreDoubleClick}
                onPointerDown={handleScorePointerDown}
                onPointerMove={handleScorePointerMove}
                onPointerUp={handleScorePointerUp}
                onPointerCancel={handleScorePointerCancel}
                onLostPointerCapture={handleScorePointerCancel}
                onWheel={handleManualScrollSignal}
                onTouchMove={handleManualScrollSignal}
                onScroll={handleManualScrollSignal}
                className={`relative w-full max-w-full overflow-auto rounded-xl border border-[#27273A] p-2 sm:p-4 touch-pan-x touch-pan-y focus:outline-none ${scoreDarkMode ? "bg-[#131620] text-[#E2E8F0]" : "bg-[#F8FAFC]"
                  } ${dragTooltip ? "select-none touch-none" : ""
                  } ${isFocusMode ? "flex-1 min-h-0" : "min-h-[280px] max-h-[560px]"
                  } ${onSeek || editMode ? "cursor-pointer" : ""}`}
              >
                {isRendering && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/20 text-xs text-zinc-700 z-30">
                    Rendering notation...
                  </div>
                )}
                {dragTooltip && (
                  <div
                    data-testid="staff-drag-pitch-tooltip"
                    style={{ left: `${dragTooltip.x}px`, top: `${dragTooltip.y}px` }}
                    className="pointer-events-none absolute z-40 rounded-md bg-violet-700 px-2 py-0.5 text-[11px] font-mono font-semibold text-white shadow-lg"
                  >
                    {dragTooltip.text}
                  </div>
                )}
                {!dragTooltip && selectedDragAffordance && (
                  <div
                    data-testid="note-drag-affordance"
                    style={{ left: `${selectedDragAffordance.x}px`, top: `${selectedDragAffordance.y}px` }}
                    className="pointer-events-none absolute z-30 flex items-center gap-1 rounded-md border border-violet-300 bg-violet-600/95 px-2 py-0.5 text-[10px] font-medium text-white shadow-sm"
                  >
                    <span>{selectedDragAffordance.label}</span>
                  </div>
                )}
                <div className="relative min-w-[560px]">
                  <div
                    ref={containerRef}
                    data-testid="osmd-svg-layer"
                    className={scoreDarkMode ? "scriba-dark-notation-svg" : ""}
                  />
                  {selectedMeasureRects.map((rect) => (
                    <div
                      key={`sel-measure-${rect.measureNumber}`}
                      data-testid="selected-measure-highlight"
                      data-measure-number={String(rect.measureNumber)}
                      aria-label={`Selected Measure ${rect.measureNumber}`}
                      style={{
                        position: "absolute",
                        left: `${rect.left}px`,
                        top: `${rect.top}px`,
                        width: `${rect.width}px`,
                        height: `${rect.height}px`,
                        backgroundColor: "rgba(124, 58, 237, 0.12)",
                        border: "2px solid rgba(124, 58, 237, 0.72)",
                        borderRadius: "6px",
                        zIndex: 15,
                        pointerEvents: "none",
                      }}
                    />
                  ))}
                  {marqueeRect && (
                    <div
                      data-testid="measure-marquee-box"
                      style={{
                        position: "absolute",
                        left: `${marqueeRect.left}px`,
                        top: `${marqueeRect.top}px`,
                        width: `${marqueeRect.width}px`,
                        height: `${marqueeRect.height}px`,
                        backgroundColor: "rgba(124, 58, 237, 0.08)",
                        border: "1.5px dashed rgba(124, 58, 237, 0.85)",
                        borderRadius: "4px",
                        zIndex: 16,
                        pointerEvents: "none",
                      }}
                    />
                  )}
                  {playheadRect.visible && (
                    <div
                      data-testid="sheet-music-playhead"
                      style={{
                        position: "absolute",
                        left: `${playheadRect.left}px`,
                        top: `${playheadRect.top}px`,
                        height: `${playheadRect.height}px`,
                        width: "3px",
                        backgroundColor: "#3b82f6",
                        boxShadow: "0 0 8px rgba(59, 130, 246, 0.75)",
                        zIndex: 20,
                        pointerEvents: "none",
                      }}
                    />
                  )}
                  {inlineChordSession && (
                    <InlineScoreTextEditor
                      mode="chord"
                      anchor={inlineChordSession.anchor}
                      targetKey={`chord-${inlineChordSession.measureNumber}-${inlineChordSession.onsetWhole}`}
                      value={inlineChordSession.draft}
                      positionLabel={`m.${inlineChordSession.measureNumber}`}
                      errorMessage={inlineChordSession.error}
                      containerWidth={scrollContainerRef.current?.clientWidth || 760}
                      hasExistingValue={inlineChordSession.hasExisting}
                      onChange={(val) =>
                        setInlineChordSession((prev) => (prev ? { ...prev, draft: val, error: null } : prev))
                      }
                      onCommitAndClose={() => handleCommitChord("close")}
                      onCommitAndAdvance={(trigger) =>
                        handleCommitChord(trigger === "space" ? "space" : "tab")
                      }
                      onDelete={handleDeleteInlineChord}
                      onCancel={() => {
                        setInlineChordSession(null);
                        restoreScoreContainerFocus();
                      }}
                    />
                  )}
                  {inlineLyricSession && (
                    <InlineScoreTextEditor
                      mode="lyric"
                      anchor={inlineLyricSession.anchor}
                      targetKey={`lyric-${inlineLyricSession.target.measureNumber}-${inlineLyricSession.target.onsetWhole}-${inlineLyricSession.target.staffNumber ?? 1}`}
                      value={inlineLyricSession.draft}
                      verse={inlineLyricSession.verse}
                      inWord={inlineLyricSession.inWord}
                      positionLabel={`m.${inlineLyricSession.target.measureNumber}`}
                      errorMessage={inlineLyricSession.error}
                      containerWidth={scrollContainerRef.current?.clientWidth || 760}
                      hasExistingValue={inlineLyricSession.hasExisting}
                      onChange={(val) =>
                        setInlineLyricSession((prev) => (prev ? { ...prev, draft: val, error: null } : prev))
                      }
                      onVerseChange={handleVerseChange}
                      onCommitAndClose={handleCommitLyricClose}
                      onCommitAndAdvance={handleAdvanceLyric}
                      onDelete={handleDeleteInlineLyric}
                      onCancel={() => {
                        setInlineLyricSession(null);
                        restoreScoreContainerFocus();
                      }}
                    />
                  )}
                  {inlineTempoSession && (
                    <div
                      data-testid="inline-tempo-editor"
                      data-inline-score-editor="true"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      style={{
                        position: "absolute",
                        left: `${inlineTempoSession.anchor.left}px`,
                        top: `${inlineTempoSession.anchor.top}px`,
                        zIndex: 45,
                      }}
                      className="flex items-center gap-1.5 rounded-lg border border-violet-500/70 bg-white px-2 py-1 text-xs shadow-xl dark:border-violet-400/60 dark:bg-[#11111B] dark:text-[#F5F3FF]"
                    >
                      <span className="font-semibold text-stone-700 dark:text-[#C4C4D4]">♩ =</span>
                      <input
                        type="number"
                        data-testid="inline-tempo-input"
                        aria-label="Edit score tempo BPM"
                        autoFocus
                        min={MIN_TEMPO_BPM}
                        max={MAX_TEMPO_BPM}
                        value={inlineTempoSession.draft}
                        onFocus={(e) => e.currentTarget.select()}
                        onChange={(e) =>
                          setInlineTempoSession((prev) =>
                            prev ? { ...prev, draft: e.target.value, error: null } : prev,
                          )
                        }
                        onBlur={commitInlineTempo}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitInlineTempo();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setInlineTempoSession(null);
                            restoreScoreContainerFocus();
                          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                            e.preventDefault();
                            const delta = (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 5 : 1);
                            setInlineTempoSession((prev) => {
                              if (!prev) return prev;
                              const base = parseTempoInput(prev.draft) ?? prev.initialBpm;
                              const nextBpm = clampTempoBpm(base + delta, prev.initialBpm);
                              return { ...prev, draft: String(nextBpm) };
                            });
                          }
                        }}
                        onWheel={(e) => {
                          if (document.activeElement === e.currentTarget) {
                            e.preventDefault();
                            const delta = e.deltaY < 0 ? 1 : -1;
                            setInlineTempoSession((prev) => {
                              if (!prev) return prev;
                              const base = parseTempoInput(prev.draft) ?? prev.initialBpm;
                              const nextBpm = clampTempoBpm(base + delta, prev.initialBpm);
                              return { ...prev, draft: String(nextBpm) };
                            });
                          }
                        }}
                        className="h-6 w-14 rounded border border-stone-300 bg-white px-1 font-mono text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-violet-500/40 dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#F5F3FF]"
                      />
                      <span className="text-[10px] text-stone-500 dark:text-[#A1A1AA]">BPM</span>
                    </div>
                  )}
                </div>
              </div>
            </ReferenceSplitLayout>
          )}
        </div>
      </div>
    </div>
  );
});
