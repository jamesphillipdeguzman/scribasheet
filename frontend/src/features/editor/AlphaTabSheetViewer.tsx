import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import * as alphaTab from "@coderline/alphatab";
import { Loader2, Maximize2, Minimize2, Pause, Play, Printer, Square, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  extractAlphaTabGeometry,
  findAlphaTabNoteAtPoint,
  findMeasureRectAtPoint,
  type AlphaTabCursorSnapshot,
  type AlphaTabNoteHitbox,
} from "@/features/editor/alphaTabCoordinateUtils";
import { resolveTrackVoiceRole } from "@/features/editor/cascadeUtils";
import { type KeyChangeAction, KeySignatureControl } from "@/features/editor/KeySignatureControl";
import {
  computeContiguousMeasureRange,
  rectsIntersect,
  toggleMeasureInSelection,
} from "@/features/editor/measureSelectionUtils";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  computeDiatonicDragPitch,
  getMusicXmlMeasureNumbers,
  getXmlNoteInfo,
  type DiatonicPitchResult,
  type XmlNoteInfo,
  type XmlNoteTarget,
} from "@/features/editor/musicXmlEditor";
import { type MeasureBoundingRect } from "@/features/editor/osmdCoordinateUtils";
import { ReferenceSplitLayout, type ReferenceSheetSplitConfig } from "@/features/editor/ReferenceSplitLayout";
import { useTheme } from "@/features/theme/ThemeContext";
import { injectChordsIntoMusicXml } from "@/features/editor/musicXmlChords";
import { normalizeScorePayload } from "@/features/editor/musicXmlNormalization";
import {
  buildMusicXmlTimeline,
  getMeasureTimeRange,
  resolveScoreSeekSec,
} from "@/features/editor/musicXmlTimeline";
import { mapPlaybackSecToPhysicalSec, type PlaybackSequence } from "@/features/editor/playbackSequence";
import {
  formatPitchLabel,
  type KeyMode,
} from "@/lib/keySignature";
import { getStoredTokens } from "@/services/api";
import type { ScoreChord, ScoreNote, ScoreTrack } from "@/types/api";

export interface AlphaTabSheetViewerProps {
  musicxml: string | null;
  scoreTitle?: string | null;
  notes?: ScoreNote[];
  chords?: ScoreChord[];
  showChordSymbols?: boolean;
  onToggleChordSymbols?: (value: boolean) => void;
  playheadSec?: number;
  isPlaying?: boolean;
  tempoBpm?: number;
  playbackRate?: number;
  tracks?: ScoreTrack[];
  satbSoloVoice?: string | null;
  satbMutedVoices?: Record<string, boolean>;
  onTogglePlay?: () => void;
  onStopPlay?: () => void;
  onSeek?: (sec: number) => void;
  isFocusMode?: boolean;
  onToggleFocusMode?: () => void;
  engineSwitcher?: React.ReactNode;
  onPrintPdf?: () => void;
  isPrintingPdf?: boolean;
  canPrintPdf?: boolean;
  printError?: string | null;
  keyFifths?: number;
  keyMode?: KeyMode;
  onApplyKeySignature?: (targetFifths: number, targetMode: KeyMode, action: KeyChangeAction) => void;
  playbackSequence?: PlaybackSequence | null;
  referenceSheetSplit?: ReferenceSheetSplitConfig;
  hideToolbar?: boolean;
  externalZoom?: number;
  externalFollowCursor?: boolean;
  externalScoreDarkMode?: boolean;
  canEdit?: boolean;
  editMode?: boolean;
  noteInputMode?: boolean;
  selectedTarget?: XmlNoteTarget | null;
  selectedMeasures?: number[];
  selectionAnchorMeasure?: number | null;
  onSelectNoteTarget?: (target: XmlNoteTarget | null) => void;
  onSelectMeasures?: (measures: number[], anchor: number | null, focus?: number | null) => void;
  onClearAllSelection?: () => void;
  onCommitNotePitch?: (
    target: XmlNoteTarget,
    pitch: { step: string; octave: number; alter?: number },
  ) => void;
  onRegisterNoteSelector?: (fn: ((measureNumber: number) => XmlNoteTarget | null) | null) => void;
  scrollContainerExternalRef?: MutableRefObject<HTMLDivElement | null>;
}

const SATB_COLORS: Record<string, string> = {
  soprano: "#3b82f6", // Sky blue
  alto: "#10b981", // Emerald
  tenor: "#f59e0b", // Gold
  bass: "#8b5cf6", // Purple
  other: "#3b82f6",
};

const EMPTY_NOTES: ScoreNote[] = [];
const EMPTY_CHORDS: ScoreChord[] = [];
const EMPTY_TRACKS: ScoreTrack[] = [];
const EMPTY_MUTED: Record<string, boolean> = {};

/**
 * Resolve an AlphaTab Track's SATB role from its explicit source metadata
 * (or matching ScribaSheet ScoreTrack), never guessing solely from pitch.
 */
export function resolveAlphaTabTrackRole(
  atTrack: { index: number; name?: string | null },
  scoreTracks: ScoreTrack[],
): string {
  const byName = resolveTrackVoiceRole({
    index: atTrack.index,
    name: atTrack.name || "",
    instrument: "",
    clef: "treble",
    program: 0,
    muted: false,
  });
  if (byName !== "other") return byName;
  const matched = scoreTracks.find((t) => t.index === atTrack.index) ?? scoreTracks[atTrack.index];
  return resolveTrackVoiceRole(matched);
}

export function AlphaTabSheetViewer({
  musicxml,
  scoreTitle,
  notes = EMPTY_NOTES,
  chords = EMPTY_CHORDS,
  showChordSymbols = true,
  onToggleChordSymbols,
  playheadSec = 0,
  isPlaying = false,
  tempoBpm = 120,
  playbackRate = 1.0,
  tracks = EMPTY_TRACKS,
  satbSoloVoice = null,
  satbMutedVoices = EMPTY_MUTED,
  onTogglePlay,
  onStopPlay,
  onSeek,
  isFocusMode = false,
  onToggleFocusMode,
  engineSwitcher,
  onPrintPdf,
  isPrintingPdf = false,
  canPrintPdf = false,
  printError = null,
  keyFifths = 0,
  keyMode = "major",
  onApplyKeySignature,
  playbackSequence = null,
  referenceSheetSplit,
  hideToolbar = false,
  externalZoom,
  externalFollowCursor,
  externalScoreDarkMode,
  canEdit = false,
  editMode = false,
  noteInputMode = false,
  selectedTarget = null,
  selectedMeasures = [],
  selectionAnchorMeasure = null,
  onSelectNoteTarget,
  onSelectMeasures,
  onClearAllSelection,
  onCommitNotePitch,
  onRegisterNoteSelector,
  scrollContainerExternalRef,
}: AlphaTabSheetViewerProps) {
  const { theme } = useTheme();
  const scoreDarkMode = externalScoreDarkMode ?? (theme === "dark");
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const setScrollContainerRef = useCallback(
    (node: HTMLDivElement | null) => {
      (scrollContainerRef as MutableRefObject<HTMLDivElement | null>).current = node;
      if (scrollContainerExternalRef) {
        scrollContainerExternalRef.current = node;
      }
    },
    [scrollContainerExternalRef],
  );
  const surfaceRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<alphaTab.AlphaTabApi | null>(null);
  const loadedTracksRef = useRef<alphaTab.model.Track[]>([]);
  const lastLoadedXmlRef = useRef<string | null>(null);
  const pendingXmlRef = useRef<string | null>(null);
  const safetyTimerRef = useRef<number | null>(null);
  const safetyRetriedRef = useRef<boolean>(false);
  const savedScrollRef = useRef<{ top: number; left: number } | null>(null);
  const noteHitboxesRef = useRef<AlphaTabNoteHitbox[]>([]);
  const measureRectsRef = useRef<MeasureBoundingRect[]>([]);
  const cursorSnapshotsRef = useRef<AlphaTabCursorSnapshot[]>([]);
  const lastFollowedSystemRef = useRef<number>(-1);
  const manualScrollPauseUntilRef = useRef<number>(0);
  const programmaticScrollAtRef = useRef<number>(0);
  const lastSyncedSecRef = useRef<number>(0);
  const playheadElRef = useRef<HTMLDivElement | null>(null);
  const playheadGeomRef = useRef({
    visible: false,
    left: 0,
    top: 0,
    height: 80,
    systemIndex: 0,
  });
  const suppressNextClickRef = useRef(false);
  const hoveredNoteIdRef = useRef<string | null>(null);
  const activePreviewPitchRef = useRef<number | null>(null);
  const noteDragSessionRef = useRef<{
    pointerId: number;
    target: XmlNoteTarget;
    originRect: { left: number; top: number; width: number; height: number };
    originInfo: XmlNoteInfo;
    originLabel: string;
    startClientY: number;
    lineSpacingPx: number;
    moved: boolean;
    stepDelta: number;
    previewPitch: DiatonicPitchResult;
  } | null>(null);
  const marqueeSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startMeasureNumber: number | null;
    additive: boolean;
    baseMeasures: number[];
    moved: boolean;
  } | null>(null);

  const [localZoom, setLocalZoom] = useState(0.95);
  const [localFollowCursor, setLocalFollowCursor] = useState(true);
  const zoom = externalZoom ?? localZoom;
  const followCursor = externalFollowCursor ?? localFollowCursor;
  const setZoom = setLocalZoom;
  const setFollowCursor = setLocalFollowCursor;
  const [selectedMeasureRects, setSelectedMeasureRects] = useState<MeasureBoundingRect[]>([]);
  const [selectedNoteRect, setSelectedNoteRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [hoveredNoteRect, setHoveredNoteRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [dragPreviewRect, setDragPreviewRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    translateY: number;
  } | null>(null);
  const [dragTooltip, setDragTooltip] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [playheadRect, setPlayheadRect] = useState<{
    visible: boolean;
    left: number;
    top: number;
    height: number;
    systemIndex: number;
  }>({
    visible: false,
    left: 0,
    top: 0,
    height: 80,
    systemIndex: 0,
  });
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const [localShowChords, setLocalShowChords] = useState(true);
  const [isRendering, setIsRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [payloadStatus, setPayloadStatus] = useState<"empty" | "loading" | "ready" | "error">("empty");
  const [activeBeatInfo, setActiveBeatInfo] = useState<{
    measureNumber: number;
    beatIndex: number;
    voiceRoles: string[];
  } | null>(null);

  const hasMusicXml = Boolean(musicxml?.trim());

  const effectiveShowChords = onToggleChordSymbols ? showChordSymbols : localShowChords;
  const handleToggleChords = () => {
    const next = !effectiveShowChords;
    if (onToggleChordSymbols) onToggleChordSymbols(next);
    else setLocalShowChords(next);
  };

  const playheadSecRef = useRef(playheadSec);
  playheadSecRef.current = playheadSec;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const onTogglePlayRef = useRef(onTogglePlay);
  onTogglePlayRef.current = onTogglePlay;
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const tracksRef = useRef(tracks);
  tracksRef.current = tracks;
  const soloRef = useRef(satbSoloVoice);
  soloRef.current = satbSoloVoice;
  const mutedRef = useRef(satbMutedVoices);
  mutedRef.current = satbMutedVoices;
  const tempoBpmRef = useRef(tempoBpm);
  tempoBpmRef.current = tempoBpm;
  const playbackSequenceRef = useRef(playbackSequence);
  playbackSequenceRef.current = playbackSequence;
  const musicxmlRef = useRef(musicxml);
  musicxmlRef.current = musicxml;
  const selectedTargetRef = useRef(selectedTarget);
  selectedTargetRef.current = selectedTarget;
  const selectedMeasuresRef = useRef(selectedMeasures);
  selectedMeasuresRef.current = selectedMeasures;
  const selectionAnchorMeasureRef = useRef(selectionAnchorMeasure);
  selectionAnchorMeasureRef.current = selectionAnchorMeasure;
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const onSelectNoteTargetRef = useRef(onSelectNoteTarget);
  onSelectNoteTargetRef.current = onSelectNoteTarget;
  const onSelectMeasuresRef = useRef(onSelectMeasures);
  onSelectMeasuresRef.current = onSelectMeasures;
  const timeline = useMemo(
    () => buildMusicXmlTimeline(musicxml, tempoBpm),
    [musicxml, tempoBpm],
  );
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const syncSelectionOverlays = useCallback(() => {
    const activeMeasures = selectedMeasuresRef.current;
    if (activeMeasures.length === 0) {
      setSelectedMeasureRects((prev) => (prev.length === 0 ? prev : []));
    } else {
      const mSet = new Set(activeMeasures);
      setSelectedMeasureRects(measureRectsRef.current.filter((r) => mSet.has(r.measureNumber)));
    }

    const curTarget = selectedTargetRef.current;
    if (!curTarget) {
      setSelectedNoteRect(null);
      return;
    }
    const matched =
      (curTarget.noteId
        ? noteHitboxesRef.current.find((hb) => hb.noteId === curTarget.noteId)
        : undefined) ??
      noteHitboxesRef.current.find(
        (hb) =>
          hb.target.partIndex === curTarget.partIndex &&
          hb.target.measureNumber === curTarget.measureNumber &&
          Math.abs(hb.target.onsetWhole - curTarget.onsetWhole) < 0.03 &&
          hb.target.pitchMidi === curTarget.pitchMidi &&
          (curTarget.staffNumber === undefined || hb.target.staffNumber === curTarget.staffNumber),
      );
    setSelectedNoteRect(
      matched
        ? {
          left: matched.left,
          top: matched.top,
          width: matched.width,
          height: matched.height,
        }
        : null,
    );
  }, []);

  const followCursorRef = useRef(followCursor);
  followCursorRef.current = followCursor;

  const maybeAutoScroll = useCallback((geom: {
    visible: boolean;
    top: number;
    height: number;
    systemIndex: number;
  }, force = false) => {
    const scroller = scrollContainerRef.current;
    if (!scroller || !followCursorRef.current || !geom.visible) return;
    if (!isPlayingRef.current && !force) return;
    const now = performance.now();
    if (isPlayingRef.current && !force && now < manualScrollPauseUntilRef.current) return;

    const enteredNewSystem = geom.systemIndex !== lastFollowedSystemRef.current;
    if (!enteredNewSystem && !force && now - programmaticScrollAtRef.current < 300) {
      return;
    }
    const clientHeight = scroller.clientHeight;
    if (clientHeight <= 0) return;

    const viewTop = scroller.scrollTop;
    const viewBottom = viewTop + clientHeight;
    const sysTop = geom.top;
    const sysBottom = geom.top + geom.height;
    const outsideComfortZone = sysTop < viewTop + 16 || sysBottom > viewBottom - 16;

    if ((isPlayingRef.current && (enteredNewSystem || outsideComfortZone)) || (force && outsideComfortZone)) {
      lastFollowedSystemRef.current = geom.systemIndex;
      programmaticScrollAtRef.current = now;
      const targetTop = Math.max(0, sysTop - 36);
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ top: targetTop, behavior: "smooth" });
      } else {
        scroller.scrollTop = targetTop;
      }
    }
  }, []);

  const syncCursorToSeconds = useCallback((sec: number, forceScroll = false) => {
    const snaps = cursorSnapshotsRef.current;
    if (snaps.length === 0) {
      setPlayheadRect((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    let scoreSec = Math.max(0, sec);
    const seq = playbackSequenceRef.current;
    if (seq && seq.visits.length > 0) {
      scoreSec = mapPlaybackSecToPhysicalSec(seq, scoreSec).physicalSec;
    }

    // Binary search for last snapshot with snap.sec <= scoreSec
    let lo = 0;
    let hi = snaps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (snaps[mid].sec <= scoreSec + 1e-4) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const base = snaps[lo];
    const next = lo + 1 < snaps.length && snaps[lo + 1].systemIndex === base.systemIndex
      ? snaps[lo + 1]
      : null;

    let left = base.left;
    if (next && next.sec > base.sec + 1e-4) {
      const ratio = Math.max(0, Math.min(1, (scoreSec - base.sec) / (next.sec - base.sec)));
      left = base.left + (next.left - base.left) * ratio;
    }

    const geom = {
      visible: true,
      left,
      top: base.top,
      height: base.height,
      systemIndex: base.systemIndex,
    };

    playheadGeomRef.current = geom;
    if (playheadElRef.current) {
      playheadElRef.current.style.transform = `translate3d(${geom.left}px, ${geom.top}px, 0)`;
      playheadElRef.current.style.height = `${geom.height}px`;
    }

    // Avoid React re-renders on every animation frame during playback; only toggle visibility or sync static state when paused
    setPlayheadRect((prev) => {
      if (isPlayingRef.current && prev.visible === geom.visible) {
        return prev;
      }
      if (
        prev.visible === geom.visible &&
        prev.systemIndex === geom.systemIndex &&
        Math.abs(prev.left - geom.left) < 0.5 &&
        Math.abs(prev.top - geom.top) < 0.5 &&
        Math.abs(prev.height - geom.height) < 0.5
      ) {
        return prev;
      }
      return geom;
    });

    maybeAutoScroll(geom, forceScroll);
  }, [maybeAutoScroll]);

  const syncCursorToSecondsRef = useRef(syncCursorToSeconds);
  syncCursorToSecondsRef.current = syncCursorToSeconds;

  const refreshAlphaTabGeometry = useCallback(() => {
    const api = apiRef.current;
    if (!api || !surfaceRef.current) return;
    const xmlForMapping = lastLoadedXmlRef.current ?? musicxmlRef.current;
    const { noteHitboxes, measureRects, cursorSnapshots } = extractAlphaTabGeometry(
      api,
      surfaceRef.current,
      xmlForMapping,
      timelineRef.current,
    );
    noteHitboxesRef.current = noteHitboxes;
    measureRectsRef.current = measureRects;
    cursorSnapshotsRef.current = cursorSnapshots;
    syncSelectionOverlays();
    syncCursorToSecondsRef.current(playheadSecRef.current, false);
  }, [syncSelectionOverlays]);

  useEffect(() => {
    syncSelectionOverlays();
  }, [selectedTarget, selectedMeasures, syncSelectionOverlays]);

  const stopPreviewAudio = useCallback(() => {
    if (activePreviewPitchRef.current !== null) {
      try {
        midiSynth.stopSustainedNote(activePreviewPitchRef.current);
      } catch {
        // Ignore audio preview teardown errors
      }
      activePreviewPitchRef.current = null;
    }
  }, []);

  const cleanupNoteDragVisuals = useCallback(() => {
    noteDragSessionRef.current = null;
    setDragPreviewRect(null);
    setDragTooltip(null);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.style.cursor = "";
      scrollContainerRef.current.style.userSelect = "";
    }
    stopPreviewAudio();
  }, [stopPreviewAudio]);

  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && noteDragSessionRef.current) {
        e.preventDefault();
        cleanupNoteDragVisuals();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      cleanupNoteDragVisuals();
    };
  }, [cleanupNoteDragVisuals]);

  useEffect(() => {
    if (!onRegisterNoteSelector) return;
    onRegisterNoteSelector((measureNumber: number) => {
      const hit =
        noteHitboxesRef.current.find(
          (hb) => hb.target.measureNumber === measureNumber && hb.target.pitchMidi !== null,
        ) ?? noteHitboxesRef.current.find((hb) => hb.target.measureNumber === measureNumber);
      return hit?.target ?? null;
    });
    return () => onRegisterNoteSelector(null);
  }, [onRegisterNoteSelector]);

  const durationMs = useMemo(() => {
    const maxNote = notes.reduce((m, n) => Math.max(m, n.offset_sec), 0);
    return Math.max(1000, Math.round(maxNote * 1000));
  }, [notes]);
  const durationMsRef = useRef(durationMs);
  durationMsRef.current = durationMs;

  const pushExternalPosition = useCallback((sec: number) => {
    const api = apiRef.current;
    if (!api?.player?.output) return;
    const output = api.player.output as unknown as alphaTab.synth.IExternalMediaSynthOutput;
    if (typeof output.updatePosition === "function") {
      output.updatePosition(Math.max(0, sec * 1000));
    }
  }, []);

  const clearSafetyTimer = useCallback(() => {
    if (safetyTimerRef.current !== null) {
      window.clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
  }, []);

  const loadXmlIntoApi = useCallback(
    (api: alphaTab.AlphaTabApi, xml: string) => {
      clearSafetyTimer();
      safetyRetriedRef.current = false;
      lastLoadedXmlRef.current = xml;
      pendingXmlRef.current = null;
      setRenderError(null);
      setIsRendering(true);
      setPayloadStatus("ready");
      if (scrollContainerRef.current) {
        savedScrollRef.current = {
          top: scrollContainerRef.current.scrollTop,
          left: scrollContainerRef.current.scrollLeft,
        };
      }
      const bytes = new TextEncoder().encode(xml);
      const loaded = api.load(bytes);
      if (!loaded) {
        setIsRendering(false);
        setRenderError("AlphaTab could not parse the MusicXML score.");
        setPayloadStatus("error");
      }
    },
    [clearSafetyTimer],
  );

  // Initialize AlphaTabApi once the surface container is mounted and has usable width
  useEffect(() => {
    if (!hasMusicXml) return;
    const surfaceEl = surfaceRef.current;
    if (!surfaceEl || apiRef.current) return;

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let svgMutationObserver: MutationObserver | null = null;
    let unsubs: Array<() => void> = [];

    const hasRenderedSvg = () =>
      Boolean(
        surfaceRef.current?.querySelector("svg, .at-surface svg, .at-main svg") ||
        scrollContainerRef.current?.querySelector(".at-surface svg, .at-main svg, svg"),
      );

    const initApi = () => {
      if (disposed || apiRef.current) return;

      const settings = new alphaTab.Settings();
      settings.core.useWorkers = false;
      settings.core.engine = "svg";
      settings.core.fontDirectory = "/alphatab/font/";
      settings.core.includeNoteBounds = true;
      settings.display.layoutMode = alphaTab.LayoutMode.Page;
      settings.display.scale = zoom;
      settings.notation.elements.set(alphaTab.NotationElement.EffectChordNames, effectiveShowChords);
      settings.notation.elements.set(alphaTab.NotationElement.ChordDiagrams, false);
      settings.player.playerMode = alphaTab.PlayerMode.EnabledExternalMedia;
      settings.player.enableCursor = true;
      settings.player.enableUserInteraction = true;
      if (scrollContainerRef.current) {
        settings.player.scrollElement = scrollContainerRef.current;
      }
      settings.player.scrollMode = alphaTab.ScrollMode.Off;

      const api = new alphaTab.AlphaTabApi(surfaceEl, settings);
      apiRef.current = api;

      unsubs = [];

      unsubs.push(
        api.playerReady.on(() => {
          const output = api.player?.output as unknown as alphaTab.synth.IExternalMediaSynthOutput | undefined;
          if (!output) return;
          output.handler = {
            get backingTrackDuration() {
              return durationMsRef.current;
            },
            get playbackRate() {
              return playbackRateRef.current;
            },
            set playbackRate(_val: number) {
              // Controlled by ScribaSheet WaveformPlayer
            },
            get masterVolume() {
              return 1;
            },
            set masterVolume(_val: number) {
              // Controlled by ScribaSheet WaveformPlayer
            },
            seekTo(timeMs: number) {
              onSeekRef.current?.(Math.max(0, timeMs / 1000));
            },
            play() {
              if (!isPlayingRef.current) {
                onTogglePlayRef.current?.();
              }
            },
            pause() {
              if (isPlayingRef.current) {
                onTogglePlayRef.current?.();
              }
            },
          };
          pushExternalPosition(playheadSecRef.current);
        }),
      );

      unsubs.push(
        api.scoreLoaded.on((score) => {
          if (
            score.subTitle &&
            score.title &&
            score.subTitle.trim().toLowerCase() === score.title.trim().toLowerCase()
          ) {
            score.subTitle = "";
          }
          loadedTracksRef.current = score.tracks || [];
          if (score.tracks && score.tracks.length > 0) {
            api.renderTracks(score.tracks);
          }
        }),
      );

      unsubs.push(
        api.renderFinished.on(() => {
          clearSafetyTimer();
          if (hasRenderedSvg()) {
            safetyRetriedRef.current = false;
            setRenderError(null);
            setIsRendering(false);
            setPayloadStatus("ready");
            refreshAlphaTabGeometry();
            if (savedScrollRef.current && scrollContainerRef.current) {
              scrollContainerRef.current.scrollTop = savedScrollRef.current.top;
              scrollContainerRef.current.scrollLeft = savedScrollRef.current.left;
              savedScrollRef.current = null;
            }
            pushExternalPosition(playheadSecRef.current);
            return;
          }

          // Bounded 4-second safety check if renderFinished fired before SVG appeared
          safetyTimerRef.current = window.setTimeout(() => {
            if (disposed) return;
            if (hasRenderedSvg()) {
              safetyRetriedRef.current = false;
              setRenderError(null);
              setIsRendering(false);
              setPayloadStatus("ready");
              pushExternalPosition(playheadSecRef.current);
              return;
            }
            if (!safetyRetriedRef.current && apiRef.current && lastLoadedXmlRef.current) {
              safetyRetriedRef.current = true;
              try {
                apiRef.current.render();
              } catch {
                // fall through to second bounded check
              }
              safetyTimerRef.current = window.setTimeout(() => {
                if (disposed) return;
                setIsRendering(false);
                if (hasRenderedSvg()) {
                  setRenderError(null);
                  setPayloadStatus("ready");
                  pushExternalPosition(playheadSecRef.current);
                } else {
                  setRenderError("AlphaTab finished rendering without producing notation SVG.");
                  setPayloadStatus("error");
                }
              }, 4000);
            } else {
              setIsRendering(false);
              setRenderError("AlphaTab finished rendering without producing notation SVG.");
              setPayloadStatus("error");
            }
          }, 4000);
        }),
      );

      unsubs.push(
        api.activeBeatsChanged.on((args) => {
          const activeBeats = args.activeBeats || [];
          if (activeBeats.length === 0) {
            setActiveBeatInfo(null);
            return;
          }
          const roles = new Set<string>();
          let mNum = 1;
          let bIdx = 0;
          for (const beat of activeBeats) {
            const track = beat.voice?.bar?.staff?.track;
            if (track) {
              const role = resolveAlphaTabTrackRole(track, tracksRef.current);
              const isMuted = role !== "other" ? Boolean(mutedRef.current[role]) : false;
              const isSoloHidden = Boolean(soloRef.current && role !== soloRef.current);
              if (!isMuted && !isSoloHidden) {
                roles.add(role);
              }
            }
            if (beat.voice?.bar?.index !== undefined) {
              mNum = beat.voice.bar.index + 1;
            }
            if (beat.index !== undefined) {
              bIdx = beat.index;
            }
          }
          setActiveBeatInfo({
            measureNumber: mNum,
            beatIndex: bIdx,
            voiceRoles: Array.from(roles),
          });
        }),
      );

      unsubs.push(
        api.beatMouseDown.on((beat) => {
          if (!onSeekRef.current) return;
          const barIdx = beat.voice?.bar?.index;
          if (typeof barIdx === "number" && timelineRef.current.segments.length > 0) {
            const range = getMeasureTimeRange(timelineRef.current, -1, barIdx);
            if (range) {
              const beatOffsetWhole =
                typeof beat.playbackStart === "number" && Number.isFinite(beat.playbackStart)
                  ? Math.max(0, beat.playbackStart / (960 * 4))
                  : 0;
              const targetSec = resolveScoreSeekSec({
                timeline: timelineRef.current,
                playbackSequence: playbackSequenceRef.current,
                measureIndex: barIdx,
                onsetWhole: Math.min(range.wholeEnd, range.wholeStart + beatOffsetWhole),
                fallbackTempoBpm: tempoBpmRef.current,
              });
              if (targetSec !== null) {
                onSeekRef.current(targetSec);
                return;
              }
            }
          }
          const startMs = beat.playbackStart;
          if (typeof startMs === "number" && Number.isFinite(startMs)) {
            onSeekRef.current(Math.max(0, startMs / 1000));
          }
        }),
      );

      unsubs.push(
        api.error.on((err) => {
          clearSafetyTimer();
          setIsRendering(false);
          setRenderError(err instanceof Error ? err.message : "AlphaTab failed to render MusicXML.");
          setPayloadStatus("error");
        }),
      );

      if (typeof MutationObserver !== "undefined") {
        svgMutationObserver = new MutationObserver(() => {
          if (disposed) return;
          if (hasRenderedSvg()) {
            clearSafetyTimer();
            safetyRetriedRef.current = false;
            setRenderError(null);
            setIsRendering(false);
            setPayloadStatus("ready");
            refreshAlphaTabGeometry();
          }
        });
        svgMutationObserver.observe(surfaceEl, { childList: true, subtree: true });
      }

      if (pendingXmlRef.current) {
        loadXmlIntoApi(api, pendingXmlRef.current);
      }
    };

    const isNoopJsdomObserver =
      typeof navigator !== "undefined" &&
      /jsdom/i.test(navigator.userAgent) &&
      typeof ResizeObserver !== "undefined" &&
      !ResizeObserver.toString().includes("MockResizeObserver");

    if (surfaceEl.clientWidth > 0 || typeof ResizeObserver === "undefined" || isNoopJsdomObserver) {
      initApi();
    } else {
      resizeObserver = new ResizeObserver((entries) => {
        const hasWidth =
          surfaceEl.clientWidth > 0 ||
          entries.some((entry) => entry.contentRect.width > 0);
        if (hasWidth) {
          resizeObserver?.disconnect();
          resizeObserver = null;
          initApi();
        }
      });
      resizeObserver.observe(surfaceEl);
    }

    return () => {
      disposed = true;
      clearSafetyTimer();
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      if (svgMutationObserver) {
        svgMutationObserver.disconnect();
        svgMutationObserver = null;
      }
      for (const u of unsubs) {
        try {
          u();
        } catch {
          // ignore
        }
      }
      loadedTracksRef.current = [];
      lastLoadedXmlRef.current = null;
      if (apiRef.current) {
        try {
          apiRef.current.destroy();
        } catch {
          // ignore
        }
        apiRef.current = null;
      }
    };
  }, [hasMusicXml, pushExternalPosition, clearSafetyTimer, loadXmlIntoApi]);

  // Update zoom / chord-display settings without destroying AlphaTab instance
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    api.settings.display.scale = zoom;
    api.settings.notation.elements.set(alphaTab.NotationElement.EffectChordNames, effectiveShowChords);
    api.settings.notation.elements.set(alphaTab.NotationElement.ChordDiagrams, false);
    api.settings.player.scrollMode = alphaTab.ScrollMode.Off;
    api.updateSettings();
    if (loadedTracksRef.current.length > 0) {
      api.render();
    }
    refreshAlphaTabGeometry();
  }, [zoom, effectiveShowChords, refreshAlphaTabGeometry]);

  useEffect(() => {
    let rafId: number | null = null;
    const handleResize = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        refreshAlphaTabGeometry();
      });
    };
    window.addEventListener("resize", handleResize);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
    };
  }, [refreshAlphaTabGeometry]);

  // Load and normalize MusicXML / MXL / URL payloads into AlphaTab
  useEffect(() => {
    const normalized = normalizeScorePayload(musicxml, effectiveShowChords, { scoreTitle });
    if (normalized.kind === "empty") {
      clearSafetyTimer();
      lastLoadedXmlRef.current = null;
      pendingXmlRef.current = null;
      safetyRetriedRef.current = false;
      setIsRendering(false);
      setRenderError(null);
      setPayloadStatus("empty");
      return;
    }
    if (normalized.kind === "compressed_mxl" || normalized.kind === "invalid") {
      clearSafetyTimer();
      lastLoadedXmlRef.current = null;
      pendingXmlRef.current = null;
      setIsRendering(false);
      setRenderError(normalized.message);
      setPayloadStatus("error");
      return;
    }

    let cancelled = false;
    setRenderError(null);
    setPayloadStatus("loading");

    const loadPayload = async () => {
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
          const fetchedText = await resp.text();
          const reNormalized = normalizeScorePayload(fetchedText, effectiveShowChords, { scoreTitle });
          if (reNormalized.kind !== "xml") {
            throw new Error("Retrieved score file is not valid MusicXML.");
          }
          displayXml = reNormalized.xml;
        } else {
          displayXml = normalized.xml;
        }

        if (cancelled) return;
        const enrichedXml = effectiveShowChords
          ? injectChordsIntoMusicXml(displayXml, chords, notes, tempoBpm)
          : displayXml;

        if (enrichedXml === lastLoadedXmlRef.current) {
          setPayloadStatus("ready");
          setIsRendering(false);
          return;
        }

        if (apiRef.current) {
          loadXmlIntoApi(apiRef.current, enrichedXml);
        } else {
          pendingXmlRef.current = enrichedXml;
          setIsRendering(true);
          setPayloadStatus("ready");
        }
      } catch (err) {
        if (!cancelled) {
          clearSafetyTimer();
          setIsRendering(false);
          setRenderError(err instanceof Error ? err.message : "Could not render MusicXML in AlphaTab.");
          setPayloadStatus("error");
        }
      }
    };

    void loadPayload();
    return () => {
      cancelled = true;
    };
  }, [musicxml, scoreTitle, effectiveShowChords, chords, notes, tempoBpm, clearSafetyTimer, loadXmlIntoApi]);

  // Sync AlphaTab cursor when paused/seeking/stopped or Follow Cursor is re-enabled
  useEffect(() => {
    pushExternalPosition(playheadSec);
    const jumped = Math.abs(playheadSec - lastSyncedSecRef.current) >= 0.25;
    lastSyncedSecRef.current = playheadSec;
    if (!isPlaying || jumped) {
      syncCursorToSeconds(playheadSec, jumped || !isPlaying);
    }
  }, [playheadSec, isPlaying, followCursor, pushExternalPosition, syncCursorToSeconds]);

  // Smooth rAF sync to authoritative playback clock during active playback
  useEffect(() => {
    if (!isPlaying) return;
    const initClock = midiSynth.getPlaybackClock();
    const initSec = initClock.isPlaying ? initClock.currentSec : playheadSecRef.current;
    pushExternalPosition(initSec);
    syncCursorToSeconds(initSec, true);

    let rafId: number | null = null;
    const tick = () => {
      const clock = midiSynth.getPlaybackClock();
      const sec = clock.isPlaying ? clock.currentSec : playheadSecRef.current;
      pushExternalPosition(sec);
      syncCursorToSeconds(sec, false);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlaying, pushExternalPosition, syncCursorToSeconds]);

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

  return (
    <div
      data-testid="alphatab-sheet-music-viewer"
      data-focus-mode={isFocusMode ? "true" : "false"}
      className={
        isFocusMode
          ? hideToolbar
            ? "flex-1 h-full min-h-0 flex flex-col w-full min-w-0 overflow-hidden"
            : "fixed inset-0 z-50 flex flex-col gap-3 bg-[#09090F] p-3 sm:p-4 w-screen h-screen overflow-hidden"
          : "space-y-3 w-full min-w-0"
      }
    >
      <style>{`
        .at-cursor-bar, .at-cursor-beat {
          display: none !important;
          opacity: 0 !important;
          pointer-events: none !important;
        }
        .at-highlight * { fill: ${activeBeatInfo?.voiceRoles?.[0] ? SATB_COLORS[activeBeatInfo.voiceRoles[0]] || "#3b82f6" : "#3b82f6"
        } !important; stroke: ${activeBeatInfo?.voiceRoles?.[0] ? SATB_COLORS[activeBeatInfo.voiceRoles[0]] || "#3b82f6" : "#3b82f6"
        } !important; }
      `}</style>

      <div className={hideToolbar ? "hidden" : "flex flex-wrap items-center justify-between gap-2 shrink-0"}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[#A1A1AA]">
            Sheet Music Notation (AlphaTab • {Math.round(tempoBpm * playbackRate)} BPM)
          </span>
          {onTogglePlay && (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                onClick={onTogglePlay}
                title="Play / Stop (Space)"
                aria-label={isPlaying ? "Pause sheet music" : "Play sheet music"}
              >
                {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                {isPlaying ? "Pause" : "Play"}
              </Button>
              {onStopPlay && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={onStopPlay}
                  aria-label="Stop sheet music"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop
                </Button>
              )}
            </div>
          )}
          {activeBeatInfo && activeBeatInfo.voiceRoles.length > 0 && (
            <div className="flex items-center gap-1" data-testid="alphatab-active-voices">
              {activeBeatInfo.voiceRoles.map((role) => (
                <span
                  key={role}
                  className="inline-block h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: SATB_COLORS[role] || SATB_COLORS.other }}
                  title={role}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {engineSwitcher}
          <button
            type="button"
            aria-label="Follow cursor"
            aria-pressed={followCursor}
            onClick={() => setFollowCursor((v) => !v)}
            className={`h-8 rounded-lg border px-2.5 text-xs transition-colors ${followCursor
                ? "bg-emerald-100 text-emerald-900 border-emerald-400 font-semibold dark:border-emerald-500/40 dark:bg-emerald-500/20 dark:text-emerald-300 dark:font-medium"
                : "bg-white hover:bg-stone-100 text-stone-800 border-stone-300 font-medium dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#A1A1AA] dark:hover:text-[#F5F3FF]"
              }`}
          >
            Follow Cursor
          </button>
          <button
            type="button"
            aria-label="Show chord symbols"
            aria-pressed={effectiveShowChords}
            onClick={handleToggleChords}
            className={`h-8 rounded-lg border px-2.5 text-xs transition-colors focus:outline-none focus:ring-2 focus:ring-violet-500/40 ${effectiveShowChords
                ? "bg-violet-100 text-violet-900 border-violet-400 font-semibold dark:border-[#A78BFA]/60 dark:bg-[#7C3AED]/20 dark:text-[#F5F3FF] dark:font-medium"
                : "bg-white hover:bg-stone-100 text-stone-800 border-stone-300 font-medium dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#A1A1AA] dark:hover:text-[#F5F3FF]"
              }`}
          >
            Chords
          </button>
          {onApplyKeySignature && (
            <KeySignatureControl
              compact
              fifths={keyFifths}
              mode={keyMode}
              noteCount={notes.length}
              onApplyKeyChange={onApplyKeySignature}
            />
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.1).toFixed(2))))}
            aria-label="Zoom out notation"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <span className="w-12 text-center font-mono text-xs text-[#A1A1AA]">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.1).toFixed(2))))}
            aria-label="Zoom in notation"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          {onPrintPdf && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onPrintPdf}
              disabled={!canPrintPdf || isPrintingPdf}
              title="Print Sheet Music (Ctrl+P / Cmd+P)"
              aria-label="Print Sheet Music"
              data-testid="sheet-print-button"
            >
              {isPrintingPdf ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{isPrintingPdf ? "Preparing..." : "Print"}</span>
            </Button>
          )}
          {onToggleFocusMode && (
            <Button
              size="sm"
              variant="secondary"
              onClick={onToggleFocusMode}
              title={isFocusMode ? "Exit Focus" : "Maximize"}
              aria-label={isFocusMode ? "Exit Focus" : "Maximize"}
            >
              {isFocusMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </Button>
          )}
        </div>
      </div>

      {isRendering && (
        <div className="rounded-lg border border-[#27273A] bg-[#09090F] px-3 py-2 text-xs text-[#A1A1AA]">
          Rendering sheet music notation with AlphaTab...
        </div>
      )}

      {printError && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-900 font-medium dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
        >
          {printError}
        </div>
      )}

      {renderError && (
        <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          {renderError}
        </div>
      )}

      <ReferenceSplitLayout config={referenceSheetSplit} isFocusMode={isFocusMode}>
        <div
          ref={setScrollContainerRef}
          tabIndex={-1}
          data-testid="alphatab-scroll-container"
          data-editable={canEdit ? "true" : "false"}
          onClick={(e) => {
            if (suppressNextClickRef.current) {
              suppressNextClickRef.current = false;
              return;
            }
            const surfaceEl = surfaceRef.current;
            if (!surfaceEl || (noteHitboxesRef.current.length === 0 && measureRectsRef.current.length === 0)) {
              return;
            }
            const sRect = surfaceEl.getBoundingClientRect();
            const clickX = e.clientX - sRect.left;
            const clickY = e.clientY - sRect.top;

            // 1. Priority: individual notehead selection + auditioning
            const noteHit = findAlphaTabNoteAtPoint(noteHitboxesRef.current, clickX, clickY);
            if (noteHit) {
              if (!isPlaying && noteHit.target.pitchMidi !== null) {
                midiSynth.auditionNotes([noteHit.target.pitchMidi]);
              }
              if (!isPlaying && canEdit) {
                onSelectNoteTarget?.(noteHit.target);
                onSelectMeasures?.([], null, null);
              }
              if (onSeek) {
                const targetSec = resolveScoreSeekSec({
                  timeline: timelineRef.current,
                  playbackSequence: playbackSequenceRef.current,
                  measureNumber: noteHit.target.measureNumber,
                  onsetWhole: noteHit.target.onsetWhole,
                  fallbackTempoBpm: tempoBpmRef.current,
                });
                if (targetSec !== null) {
                  onSeek(targetSec);
                }
              }
              return;
            }

            // 2. Priority: empty measure selection
            const hitMeasure = findMeasureRectAtPoint(measureRectsRef.current, clickX, clickY);
            if (hitMeasure) {
              if (!isPlaying && canEdit) {
                onSelectNoteTarget?.(null);
                const curXml = lastLoadedXmlRef.current ?? musicxmlRef.current ?? "";
                const orderedMeasures = curXml ? getMusicXmlMeasureNumbers(curXml) : [];
                if (e.shiftKey) {
                  const anchor =
                    selectionAnchorMeasureRef.current ??
                    selectedMeasuresRef.current[0] ??
                    hitMeasure.measureNumber;
                  const range =
                    orderedMeasures.length > 0
                      ? computeContiguousMeasureRange(orderedMeasures, anchor, hitMeasure.measureNumber)
                      : [hitMeasure.measureNumber];
                  onSelectMeasures?.(range, anchor, hitMeasure.measureNumber);
                } else if (e.ctrlKey || e.metaKey) {
                  const toggled =
                    orderedMeasures.length > 0
                      ? toggleMeasureInSelection(
                        orderedMeasures,
                        selectedMeasuresRef.current,
                        hitMeasure.measureNumber,
                      )
                      : selectedMeasuresRef.current.includes(hitMeasure.measureNumber)
                        ? selectedMeasuresRef.current.filter((m) => m !== hitMeasure.measureNumber)
                        : [...selectedMeasuresRef.current, hitMeasure.measureNumber];
                  const stillIn = toggled.includes(hitMeasure.measureNumber);
                  onSelectMeasures?.(
                    toggled,
                    stillIn ? (selectionAnchorMeasureRef.current ?? hitMeasure.measureNumber) : toggled[0] ?? null,
                    stillIn ? hitMeasure.measureNumber : toggled[toggled.length - 1] ?? null,
                  );
                } else {
                  onSelectMeasures?.([hitMeasure.measureNumber], hitMeasure.measureNumber, hitMeasure.measureNumber);
                }
              }
              if (onSeek && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                const targetSec = resolveScoreSeekSec({
                  timeline: timelineRef.current,
                  playbackSequence: playbackSequenceRef.current,
                  measureNumber: hitMeasure.measureNumber,
                  measureIndex: hitMeasure.measureIndex,
                  fallbackTempoBpm: tempoBpmRef.current,
                });
                if (targetSec !== null) {
                  onSeek(targetSec);
                }
              }
              return;
            }

            if (!isPlaying && editMode) {
              onClearAllSelection?.();
            }
          }}
          onPointerDown={(e) => {
            if (!canEdit || isPlaying || (e.button !== undefined && e.button !== 0)) return;
            const surfaceEl = surfaceRef.current;
            if (!surfaceEl) return;
            if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
            const sRect = surfaceEl.getBoundingClientRect();
            const startX = e.clientX - sRect.left;
            const startY = e.clientY - sRect.top;
            const noteHit = findAlphaTabNoteAtPoint(noteHitboxesRef.current, startX, startY);
            if (noteHit) {
              if (noteHit.target.pitchMidi !== null) {
                const curXml = lastLoadedXmlRef.current ?? musicxmlRef.current ?? "";
                const info = curXml ? getXmlNoteInfo(curXml, noteHit.target) : null;
                if (info && !info.isRest && info.step && info.octave !== null) {
                  const lineSpacingPx = Math.max(6, Math.min(14, (noteHit.height || 10) * zoom));
                  const originLabel = formatPitchLabel(info.step, info.alter, info.octave);
                  const initialPitch = computeDiatonicDragPitch(
                    { step: info.step, octave: info.octave, alter: info.alter },
                    0,
                    info.keyFifths,
                  );
                  noteDragSessionRef.current = {
                    pointerId: e.pointerId,
                    target: noteHit.target,
                    originRect: {
                      left: noteHit.left,
                      top: noteHit.top,
                      width: noteHit.width,
                      height: noteHit.height,
                    },
                    originInfo: info,
                    originLabel,
                    startClientY: e.clientY,
                    lineSpacingPx,
                    moved: false,
                    stepDelta: 0,
                    previewPitch: initialPitch,
                  };
                  onSelectNoteTarget?.(noteHit.target);
                  onSelectMeasures?.([], null, null);
                  try {
                    scrollContainerRef.current?.setPointerCapture?.(e.pointerId);
                  } catch {
                    // ignore in jsdom
                  }
                }
              }
              return;
            }
            if (measureRectsRef.current.length === 0) return;
            const startHit = findMeasureRectAtPoint(measureRectsRef.current, startX, startY);
            marqueeSessionRef.current = {
              pointerId: e.pointerId,
              startX,
              startY,
              startMeasureNumber: startHit?.measureNumber ?? null,
              additive: Boolean(e.ctrlKey || e.metaKey),
              baseMeasures: [...selectedMeasuresRef.current],
              moved: false,
            };
          }}
          onPointerMove={(e) => {
            const noteDrag = noteDragSessionRef.current;
            if (noteDrag && noteDrag.pointerId === e.pointerId) {
              const deltaY = noteDrag.startClientY - e.clientY;
              if (!Number.isFinite(deltaY)) return;
              if (!noteDrag.moved && Math.abs(deltaY) < 4) return;
              const justStarted = !noteDrag.moved;
              noteDrag.moved = true;
              e.preventDefault();

              const stepPx = Math.max(3, noteDrag.lineSpacingPx / 2);
              const stepDelta = Math.round(deltaY / stepPx);
              const stepChanged = stepDelta !== noteDrag.stepDelta;
              if (stepChanged) {
                const nextPitch = computeDiatonicDragPitch(
                  {
                    step: noteDrag.originInfo.step!,
                    octave: noteDrag.originInfo.octave!,
                    alter: noteDrag.originInfo.alter,
                  },
                  stepDelta,
                  noteDrag.originInfo.keyFifths,
                );
                noteDrag.stepDelta = stepDelta;
                noteDrag.previewPitch = nextPitch;

                if (activePreviewPitchRef.current !== nextPitch.midi) {
                  stopPreviewAudio();
                  activePreviewPitchRef.current = nextPitch.midi;
                  try {
                    midiSynth.startSustainedNote(nextPitch.midi, 82, 0.75, 0);
                  } catch {
                    // ignore
                  }
                }
              }

              if (scrollContainerRef.current) {
                scrollContainerRef.current.style.cursor = "grabbing";
                scrollContainerRef.current.style.userSelect = "none";
              }

              if (justStarted || stepChanged) {
                const visualDy = -noteDrag.stepDelta * stepPx;
                setDragPreviewRect({
                  ...noteDrag.originRect,
                  translateY: visualDy,
                });
                setDragTooltip({
                  text: `${noteDrag.originLabel} → ${noteDrag.previewPitch.label}`,
                  x: noteDrag.originRect.left + noteDrag.originRect.width + 8,
                  y: Math.max(4, noteDrag.originRect.top + visualDy - 24),
                });
              }
              return;
            }

            const session = marqueeSessionRef.current;
            const surfaceEl = surfaceRef.current;
            if (!session) {
              if (!surfaceEl || !canEdit || isPlaying || !Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) {
                return;
              }
              const sRect = surfaceEl.getBoundingClientRect();
              const hoverHit = findAlphaTabNoteAtPoint(
                noteHitboxesRef.current,
                e.clientX - sRect.left,
                e.clientY - sRect.top,
              );
              const nextHoverId = hoverHit && hoverHit.target.pitchMidi !== null ? hoverHit.noteId : null;
              if (nextHoverId !== hoveredNoteIdRef.current) {
                hoveredNoteIdRef.current = nextHoverId;
                setHoveredNoteRect(
                  hoverHit && nextHoverId
                    ? {
                      left: hoverHit.left,
                      top: hoverHit.top,
                      width: hoverHit.width,
                      height: hoverHit.height,
                    }
                    : null,
                );
              }
              if (scrollContainerRef.current) {
                const isSelectedHit =
                  hoverHit &&
                  selectedTargetRef.current &&
                  hoverHit.target.measureNumber === selectedTargetRef.current.measureNumber &&
                  hoverHit.target.pitchMidi === selectedTargetRef.current.pitchMidi &&
                  Math.abs(hoverHit.target.onsetWhole - selectedTargetRef.current.onsetWhole) < 0.03;
                scrollContainerRef.current.style.cursor = nextHoverId
                  ? isSelectedHit || noteInputMode
                    ? "grab"
                    : "ns-resize"
                  : "";
              }
              return;
            }
            if (session.pointerId !== e.pointerId || !surfaceEl) return;
            if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
            const sRect = surfaceEl.getBoundingClientRect();
            const curX = e.clientX - sRect.left;
            const curY = e.clientY - sRect.top;
            const dx = curX - session.startX;
            const dy = curY - session.startY;
            if (!session.moved && Math.hypot(dx, dy) < 6) return;
            session.moved = true;
            e.preventDefault();
            const box = {
              left: Math.min(session.startX, curX),
              top: Math.min(session.startY, curY),
              width: Math.max(2, Math.abs(dx)),
              height: Math.max(2, Math.abs(dy)),
            };
            setMarqueeRect(box);

            const curXml = lastLoadedXmlRef.current ?? musicxmlRef.current ?? "";
            const orderedMeasures = curXml ? getMusicXmlMeasureNumbers(curXml) : [];
            const sweptSet = new Set<number>();
            for (const r of measureRectsRef.current) {
              if (rectsIntersect(box, r)) sweptSet.add(r.measureNumber);
            }
            const endHit = findMeasureRectAtPoint(measureRectsRef.current, curX, curY);
            if (session.startMeasureNumber !== null && endHit && orderedMeasures.length > 0) {
              for (const m of computeContiguousMeasureRange(
                orderedMeasures,
                session.startMeasureNumber,
                endHit.measureNumber,
              )) {
                sweptSet.add(m);
              }
            }
            const combined = session.additive
              ? [...session.baseMeasures, ...sweptSet]
              : Array.from(sweptSet);
            onSelectNoteTarget?.(null);
            onSelectMeasures?.(
              combined,
              session.startMeasureNumber ?? (combined[0] ?? null),
              endHit?.measureNumber ?? (combined[combined.length - 1] ?? null),
            );
          }}
          onPointerUp={(e) => {
            const noteDrag = noteDragSessionRef.current;
            if (noteDrag && noteDrag.pointerId === e.pointerId) {
              try {
                scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
              } catch {
                // ignore
              }
              const { moved, stepDelta, target, previewPitch } = noteDrag;
              cleanupNoteDragVisuals();
              if (moved) {
                suppressNextClickRef.current = true;
                if (stepDelta !== 0) {
                  onCommitNotePitch?.(target, {
                    step: previewPitch.step,
                    octave: previewPitch.octave,
                    alter: previewPitch.alter,
                  });
                }
              }
              return;
            }
            const session = marqueeSessionRef.current;
            if (!session || session.pointerId !== e.pointerId) return;
            const { moved } = session;
            marqueeSessionRef.current = null;
            setMarqueeRect(null);
            if (moved) {
              suppressNextClickRef.current = true;
            }
          }}
          onPointerCancel={(e) => {
            if (noteDragSessionRef.current?.pointerId === e.pointerId) {
              try {
                scrollContainerRef.current?.releasePointerCapture?.(e.pointerId);
              } catch {
                // ignore
              }
              cleanupNoteDragVisuals();
              return;
            }
            if (marqueeSessionRef.current?.pointerId === e.pointerId) {
              marqueeSessionRef.current = null;
              setMarqueeRect(null);
            }
          }}
          onLostPointerCapture={(e) => {
            if (noteDragSessionRef.current?.pointerId === e.pointerId) {
              cleanupNoteDragVisuals();
            }
          }}
          onWheel={() => {
            if (performance.now() - programmaticScrollAtRef.current >= 350) {
              manualScrollPauseUntilRef.current = performance.now() + 1200;
            }
          }}
          onTouchMove={() => {
            if (performance.now() - programmaticScrollAtRef.current >= 350) {
              manualScrollPauseUntilRef.current = performance.now() + 1200;
            }
          }}
          data-score-dark={scoreDarkMode ? "true" : "false"}
          className={`relative w-full max-w-full overflow-auto rounded-xl border border-[#27273A] p-2 sm:p-4 touch-pan-x touch-pan-y focus:outline-none ${scoreDarkMode ? "bg-[#131620] text-[#E2E8F0]" : "bg-[#F8FAFC]"
            } ${dragTooltip ? "select-none touch-none" : ""
            } ${isFocusMode ? "flex-1 h-full max-h-none min-h-0 overflow-y-auto" : "min-h-[280px] max-h-[560px]"
            } ${onSeek || editMode ? "cursor-pointer" : ""}`}
        >
          <div className="relative min-w-[560px]">
            <div
              ref={surfaceRef}
              data-testid="alphatab-surface"
              className={`relative min-w-[560px] ${scoreDarkMode ? "scriba-dark-notation-svg" : ""}`}
            />
            {playheadRect.visible && (
              <div
                ref={playheadElRef}
                data-testid="sheet-music-playhead"
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  transform: `translate3d(${playheadGeomRef.current.left}px, ${playheadGeomRef.current.top}px, 0)`,
                  height: `${playheadGeomRef.current.height}px`,
                  width: "3px",
                  backgroundColor: "#3b82f6",
                  boxShadow: "0 0 8px rgba(59, 130, 246, 0.75)",
                  transition: "none",
                  willChange: "transform",
                  zIndex: 20,
                  pointerEvents: "none",
                }}
              />
            )}
            {selectedMeasureRects.map((rect) => (
              <div
                key={`at-sel-measure-${rect.measureNumber}`}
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
            {hoveredNoteRect && (
              <div
                data-testid="alphatab-hovered-note-ring"
                style={{
                  position: "absolute",
                  left: `${hoveredNoteRect.left - 3}px`,
                  top: `${hoveredNoteRect.top - 3}px`,
                  width: `${hoveredNoteRect.width + 6}px`,
                  height: `${hoveredNoteRect.height + 6}px`,
                  border: "1.5px solid rgba(124, 58, 237, 0.65)",
                  boxShadow: "0 0 6px rgba(124, 58, 237, 0.35)",
                  borderRadius: "9999px",
                  zIndex: 17,
                  pointerEvents: "none",
                }}
              />
            )}
            {selectedNoteRect && (
              <div
                data-testid="alphatab-selected-note-highlight"
                data-selected-note="true"
                style={{
                  position: "absolute",
                  left: `${selectedNoteRect.left - 2}px`,
                  top: `${selectedNoteRect.top - 2}px`,
                  width: `${selectedNoteRect.width + 4}px`,
                  height: `${selectedNoteRect.height + 4}px`,
                  backgroundColor: "rgba(124, 58, 237, 0.35)",
                  border: "2px solid #7c3aed",
                  boxShadow: "0 0 0 2px rgba(124, 58, 237, 0.35), 0 0 8px rgba(124, 58, 237, 0.3)",
                  borderRadius: "9999px",
                  zIndex: 18,
                  pointerEvents: "none",
                }}
              />
            )}
            {dragPreviewRect && (
              <div
                data-testid="alphatab-drag-preview-note"
                style={{
                  position: "absolute",
                  left: `${dragPreviewRect.left - 2}px`,
                  top: `${dragPreviewRect.top - 2}px`,
                  width: `${dragPreviewRect.width + 4}px`,
                  height: `${dragPreviewRect.height + 4}px`,
                  transform: `translateY(${dragPreviewRect.translateY}px)`,
                  backgroundColor: "rgba(124, 58, 237, 0.55)",
                  border: "2px solid #6d28d9",
                  borderRadius: "9999px",
                  zIndex: 20,
                  pointerEvents: "none",
                }}
              />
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
            {!dragTooltip &&
              selectedNoteRect &&
              selectedTarget?.pitchMidi !== null &&
              (noteInputMode || editMode) && (
                <div
                  data-testid="note-drag-affordance"
                  style={{
                    left: `${Math.max(4, selectedNoteRect.left + selectedNoteRect.width + 8)}px`,
                    top: `${Math.max(4, selectedNoteRect.top - 24)}px`,
                  }}
                  className="pointer-events-none absolute z-30 flex items-center gap-1 rounded-md border border-violet-300 bg-violet-600/95 px-2 py-0.5 text-[10px] font-medium text-white shadow-sm"
                >
                  <span>Drag ↕ to change pitch</span>
                </div>
              )}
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
          </div>
        </div>
      </ReferenceSplitLayout>
    </div>
  );
}
