import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clampKeyFifths, type KeyMode, spellMidiPitch } from "@/lib/keySignature";
import {
  clampGrandStaffSplitMidi,
  loadGrandStaffSplitMidi,
  saveGrandStaffSplitMidi,
} from "@/features/editor/grandStaffRouting";
import {
  createViolinStringModulator,
  getCapturedPitchesForModulator,
  loadStringModulatorSettings,
  saveStringModulatorSettings,
  type StringModulatorPresetId,
  type StringModulatorSettings,
  type ViolinStringModulatorHandle,
} from "@/features/editor/violinCelloModulator";
import { createLivePitchNoteTracker, type LivePitchFrameResult } from "@/utils/livePitchNoteTracker";
import { acquireExclusiveMic, releaseExclusiveMic } from "@/utils/micCoordinator";
import { DEFAULT_TUNER_FFT_SIZE } from "@/utils/pitchTuner";
import {
  AUTO_DURATION_CHORD_WINDOW_MS,
  type AutoDurationCommitEvent,
  clampTempoBpm,
  createAutoDurationStepTracker,
  createTapTempoTracker,
  detectAutoStepDuration,
  parseTempoInput,
} from "@/features/editor/autoDurationUtils";
import { metronomeEngine, type MetronomeSettings } from "@/features/editor/metronome";
import {
  buildQuantizedRecordedNotes,
  type RecordedRawNote,
  type SnapGridMode,
} from "@/features/editor/midiRecordingUtils";
import { midiSynth } from "@/features/editor/midiSynth";
import {
  type EditableNoteType,
  insertStepMidiNotesIntoXml,
  mergeLiveMidiRecordingIntoXml,
  type PlaygroundClefMode,
  type XmlNoteTarget,
} from "@/features/editor/musicXmlEditor";
import { extractScoreStructure, getBeatUnitQuarters } from "@/features/editor/musicXmlStructure";
import {
  loadAutoSlursTiesPreference,
  loadMidiMonitorPreference,
  saveAutoSlursTiesPreference,
  saveMidiMonitorPreference,
  useWebMidi,
} from "@/features/editor/useWebMidi";

const CHORD_WINDOW_MS = 45;
const MIC_UI_UPDATE_INTERVAL_MS = 45;

export type MicInputStatus = "idle" | "requesting" | "listening" | "error";

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
}

export interface UseNotationMidiControllerArgs {
  isActiveTab: boolean;
  activeXml: string;
  tempoBpm: number;
  timeSignature: string;
  clefMode?: PlaygroundClefMode;
  activeDuration: EditableNoteType;
  activeDotted: boolean;
  activeVoice: "1" | "2";
  restInputMode?: boolean;
  autoDurationEnabled?: boolean;
  onAutoDurationChange?: (enabled: boolean) => void;
  onAutoDetectedDuration?: (durationType: EditableNoteType, dotted: boolean) => void;
  selectedTarget: XmlNoteTarget | null;
  metronomeSettings?: MetronomeSettings;
  onMetronomeSettingsChange?: (next: MetronomeSettings) => void;
  onTempoChange?: (nextBpm: number) => void;
  onCommitXml: (nextXml: string, nextTarget?: XmlNoteTarget | null) => void;
  onPreviewRecordingXml?: (previewXml: string | null) => void;
}

export interface LiveRecordingHudState {
  active: boolean;
  countingIn: boolean;
  activePitches: number[];
  recentNotes: Array<{ pitchMidi: number; velocity: number; label: string }>;
  currentMeasure: number;
  currentBeat: number;
  elapsedSec: number;
  capturedCount: number;
}

export function extractKeyFifthsFromXml(xml: string | null | undefined): number {
  if (!xml) return 0;
  const match = xml.match(/<fifths>\s*(-?\d+)\s*<\/fifths>/);
  if (!match) return 0;
  return clampKeyFifths(Number.parseInt(match[1], 10));
}

export function extractKeyModeFromXml(xml: string | null | undefined): KeyMode {
  if (!xml) return "major";
  const match = xml.match(/<mode>\s*(minor|major)\s*<\/mode>/i);
  return match && match[1].toLowerCase() === "minor" ? "minor" : "major";
}

function formatLiveMicError(err: unknown): string {
  const errName =
    err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
    return "Microphone permission was denied. Allow microphone access in your browser to use Live Mic / Violin Input.";
  }
  if (errName === "NotFoundError" || errName === "DevicesNotFoundError" || errName === "OverconstrainedError") {
    return "No compatible microphone / audio input device was found.";
  }
  if (errName === "NotReadableError" || errName === "TrackStartError") {
    return "Audio input device is currently in use by another application.";
  }
  return err instanceof Error && err.message
    ? err.message
    : "Unable to start microphone audio input in this browser.";
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

export function useNotationMidiController({
  isActiveTab,
  activeXml,
  tempoBpm,
  timeSignature,
  clefMode = "grand",
  activeDuration,
  activeDotted,
  activeVoice,
  restInputMode = false,
  autoDurationEnabled,
  onAutoDurationChange,
  onAutoDetectedDuration,
  selectedTarget,
  metronomeSettings,
  onMetronomeSettingsChange,
  onTempoChange,
  onCommitXml,
  onPreviewRecordingXml,
}: UseNotationMidiControllerArgs) {
  const [monitorEnabled, setMonitorEnabled] = useState<boolean>(() => loadMidiMonitorPreference());
  const [autoSlursTies, setAutoSlursTies] = useState<boolean>(() => loadAutoSlursTiesPreference());
  const autoSlursTiesRef = useRef(autoSlursTies);
  autoSlursTiesRef.current = autoSlursTies;
  const [stepInputEnabled, setStepInputEnabled] = useState<boolean>(false);
  const [localAutoDuration, setLocalAutoDuration] = useState<boolean>(false);
  const effectiveAutoDuration =
    autoDurationEnabled !== undefined ? autoDurationEnabled : localAutoDuration;

  const setAutoDurationState = useCallback(
    (next: boolean) => {
      if (onAutoDurationChange) {
        onAutoDurationChange(next);
      } else {
        setLocalAutoDuration(next);
      }
    },
    [onAutoDurationChange],
  );

  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [countInEnabled, setCountInEnabled] = useState<boolean>(false);
  const [countingIn, setCountingIn] = useState<boolean>(false);
  const [modulatorSettings, setModulatorSettings] = useState<StringModulatorSettings>(() =>
    loadStringModulatorSettings(),
  );
  const modulatorSettingsRef = useRef(modulatorSettings);
  modulatorSettingsRef.current = modulatorSettings;

  const setStringModulatorPreset = useCallback((presetId: StringModulatorPresetId) => {
    setModulatorSettings((prev) => {
      const next = { ...prev, presetId };
      saveStringModulatorSettings(next);
      return next;
    });
  }, []);

  const setHarmonyBlend = useCallback((blend: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(blend) ? blend : 0.45));
    setModulatorSettings((prev) => {
      const next = { ...prev, harmonyBlend: clamped };
      saveStringModulatorSettings(next);
      return next;
    });
  }, []);

  const resetStringModulator = useCallback(() => {
    setStringModulatorPreset("violin_natural");
  }, [setStringModulatorPreset]);

  const [snapMode, setSnapMode] = useState<SnapGridMode>("1/16");
  const [targetStaff, setTargetStaff] = useState<1 | 2>(1);
  const [singleStaffLock, setSingleStaffLock] = useState<boolean>(false);
  const [splitPointMidi, setSplitPointMidiState] = useState<number>(() =>
    loadGrandStaffSplitMidi(),
  );
  const setSplitPointMidi = useCallback((nextMidi: number) => {
    const clamped = clampGrandStaffSplitMidi(nextMidi);
    setSplitPointMidiState(clamped);
    saveGrandStaffSplitMidi(clamped);
  }, []);
  const [recordingHud, setRecordingHud] = useState<LiveRecordingHudState>({
    active: false,
    countingIn: false,
    activePitches: [],
    recentNotes: [],
    currentMeasure: 1,
    currentBeat: 1,
    elapsedSec: 0,
    capturedCount: 0,
  });
  const [midiStatusNote, setMidiStatusNote] = useState<string | null>(null);
  const [bpmDraft, setBpmDraft] = useState<string>(() => String(clampTempoBpm(tempoBpm)));

  useEffect(() => {
    setBpmDraft(String(clampTempoBpm(tempoBpm)));
  }, [tempoBpm]);

  useEffect(() => {
    if (metronomeEngine.getMode() !== "standalone" || !metronomeSettings) return;
    if (!metronomeSettings.enabled) {
      metronomeEngine.stop();
      return;
    }
    metronomeEngine.updateStandalone({
      bpm: clampTempoBpm(tempoBpm),
      scoreTimeSignature: timeSignature,
      settings: metronomeSettings,
    });
  }, [tempoBpm, timeSignature, metronomeSettings]);

  useEffect(() => {
    return () => {
      if (metronomeEngine.getMode() === "standalone") {
        metronomeEngine.stop();
      }
    };
  }, []);

  const [micStatus, setMicStatus] = useState<MicInputStatus>("idle");
  const [micError, setMicError] = useState<string | null>(null);
  const [micDevices, setMicDevices] = useState<AudioInputDeviceOption[]>([]);
  const [selectedMicDeviceId, setSelectedMicDeviceId] = useState<string>("");
  const [micConfidenceThreshold, setMicConfidenceThreshold] = useState<number>(0.8);
  const [micFrame, setMicFrame] = useState<LivePitchFrameResult | null>(null);
  const [micAcceptedLabel, setMicAcceptedLabel] = useState<string | null>(null);

  const micActive = micStatus === "requesting" || micStatus === "listening";
  const micActiveRef = useRef(micActive);
  micActiveRef.current = micActive;
  const recordingUsedMicRef = useRef(false);

  const keyFifths = useMemo(() => extractKeyFifthsFromXml(activeXml), [activeXml]);
  const keyFifthsRef = useRef(keyFifths);
  keyFifthsRef.current = keyFifths;
  const keyMode = useMemo(() => extractKeyModeFromXml(activeXml), [activeXml]);
  const keyModeRef = useRef(keyMode);
  keyModeRef.current = keyMode;

  const activeXmlRef = useRef(activeXml);
  activeXmlRef.current = activeXml;
  const selectedTargetRef = useRef(selectedTarget);
  selectedTargetRef.current = selectedTarget;
  const onCommitXmlRef = useRef(onCommitXml);
  onCommitXmlRef.current = onCommitXml;
  const stepInputEnabledRef = useRef(stepInputEnabled);
  stepInputEnabledRef.current = stepInputEnabled;
  const effectiveAutoDurationRef = useRef(effectiveAutoDuration);
  effectiveAutoDurationRef.current = effectiveAutoDuration;
  const isRecordingRef = useRef(isRecording);
  isRecordingRef.current = isRecording;
  const countingInRef = useRef(countingIn);
  countingInRef.current = countingIn;
  const activeDurationRef = useRef(activeDuration);
  activeDurationRef.current = activeDuration;
  const activeDottedRef = useRef(activeDotted);
  activeDottedRef.current = activeDotted;
  const activeVoiceRef = useRef(activeVoice);
  activeVoiceRef.current = activeVoice;
  const restInputModeRef = useRef(restInputMode);
  restInputModeRef.current = restInputMode;
  const monitorEnabledRef = useRef(monitorEnabled);
  monitorEnabledRef.current = monitorEnabled;
  const tempoBpmRef = useRef(tempoBpm);
  tempoBpmRef.current = tempoBpm;
  const snapModeRef = useRef(snapMode);
  snapModeRef.current = snapMode;
  const clefModeRef = useRef(clefMode);
  clefModeRef.current = clefMode;
  const targetStaffRef = useRef(targetStaff);
  targetStaffRef.current = targetStaff;
  const onAutoDetectedDurationRef = useRef(onAutoDetectedDuration);
  onAutoDetectedDurationRef.current = onAutoDetectedDuration;
  const onTempoChangeRef = useRef(onTempoChange);
  onTempoChangeRef.current = onTempoChange;

  const stepBufferRef = useRef<number[]>([]);
  const stepTimerRef = useRef<number | null>(null);
  const autoDurationTrackerRef = useRef(
    createAutoDurationStepTracker({ chordWindowMs: AUTO_DURATION_CHORD_WINDOW_MS }),
  );
  const tapTempoTrackerRef = useRef(createTapTempoTracker());

  useEffect(() => {
    if (!stepInputEnabled || !effectiveAutoDuration) {
      autoDurationTrackerRef.current.reset();
    }
  }, [stepInputEnabled, effectiveAutoDuration]);

  const recStartPerfRef = useRef<number>(0);
  const recOpenNotesRef = useRef<Map<number, { onsetSec: number; velocity: number }>>(new Map());
  const recCapturedRef = useRef<RecordedRawNote[]>([]);
  const preRecordingXmlRef = useRef<string | null>(null);
  const recordingEpochRef = useRef<number>(0);
  const liveEngraveTimerRef = useRef<number | null>(null);
  const hudTickerRef = useRef<number | null>(null);
  const recRecentNotesRef = useRef<Array<{ pitchMidi: number; velocity: number; label: string }>>([]);
  const onPreviewRecordingXmlRef = useRef(onPreviewRecordingXml);
  onPreviewRecordingXmlRef.current = onPreviewRecordingXml;
  const singleStaffLockRef = useRef(singleStaffLock);
  singleStaffLockRef.current = singleStaffLock;
  const splitPointMidiRef = useRef(splitPointMidi);
  splitPointMidiRef.current = splitPointMidi;
  const timeSignatureRef = useRef(timeSignature);
  timeSignatureRef.current = timeSignature;

  const micSessionTokenRef = useRef(0);
  const micActiveModulatedPitchesRef = useRef<Map<number, number[]>>(new Map());
  const micResourcesRef = useRef<{
    audioCtx: AudioContext | null;
    stream: MediaStream | null;
    sourceNode: MediaStreamAudioSourceNode | null;
    analyser: AnalyserNode | null;
    modulator: ViolinStringModulatorHandle | null;
    monitorGain: GainNode | null;
    rafId: number | null;
  }>({
    audioCtx: null,
    stream: null,
    sourceNode: null,
    analyser: null,
    modulator: null,
    monitorGain: null,
    rafId: null,
  });

  useEffect(() => {
    const mod = micResourcesRef.current.modulator;
    if (mod) {
      mod.applyPreset(modulatorSettings.presetId, modulatorSettings.harmonyBlend);
    }
  }, [modulatorSettings.presetId, modulatorSettings.harmonyBlend]);

  useEffect(() => {
    const mon = micResourcesRef.current.monitorGain;
    const ctx = micResourcesRef.current.audioCtx;
    if (!mon || !ctx) return;
    const target = monitorEnabled ? 1.0 : 0.0;
    if (typeof mon.gain.setTargetAtTime === "function") {
      mon.gain.setTargetAtTime(target, ctx.currentTime || 0, 0.015);
    } else {
      mon.gain.value = target;
    }
  }, [monitorEnabled]);
  const micAcceptedTimerRef = useRef<number | null>(null);
  const pitchTrackerRef = useRef(createLivePitchNoteTracker({ confidenceThreshold: 0.8 }));

  useEffect(() => {
    pitchTrackerRef.current.updateConfig({ confidenceThreshold: micConfidenceThreshold });
  }, [micConfidenceThreshold]);

  const commitAutoDurationEvents = useCallback((events: AutoDurationCommitEvent[]) => {
    for (const ev of events) {
      if (!activeXmlRef.current || ev.pitchesMidi.length === 0) continue;
      const detected = detectAutoStepDuration(
        ev.durationMs,
        tempoBpmRef.current,
        snapModeRef.current,
      );
      onAutoDetectedDurationRef.current?.(detected.durationType, detected.dotted);
      const effectiveStaff: 1 | 2 = clefModeRef.current === "bass" ? 2 : targetStaffRef.current;
      const res = insertStepMidiNotesIntoXml(activeXmlRef.current, {
        pitchesMidi: restInputModeRef.current ? [] : ev.pitchesMidi,
        durationType: detected.durationType,
        dotted: detected.dotted,
        isRest: restInputModeRef.current,
        voice: activeVoiceRef.current,
        staffNumber: effectiveStaff,
        clefMode: clefModeRef.current,
        singleStaffLock: singleStaffLockRef.current,
        splitPointMidi: splitPointMidiRef.current,
        cursorTarget: selectedTargetRef.current,
      });
      if (res) {
        activeXmlRef.current = res.xml;
        selectedTargetRef.current = res.nextCursorTarget;
        onCommitXmlRef.current(res.xml, res.nextCursorTarget);
      }
    }
  }, []);

  const flushStepChord = useCallback(() => {
    stepTimerRef.current = null;
    const pitches = Array.from(new Set(stepBufferRef.current));
    stepBufferRef.current = [];
    if (pitches.length === 0 || !activeXmlRef.current) return;

    const effectiveStaff: 1 | 2 = clefMode === "bass" ? 2 : targetStaff;
    const res = insertStepMidiNotesIntoXml(activeXmlRef.current, {
      pitchesMidi: restInputMode ? [] : pitches,
      durationType: activeDuration,
      dotted: activeDotted,
      isRest: restInputMode,
      voice: activeVoice,
      staffNumber: effectiveStaff,
      clefMode,
      singleStaffLock,
      splitPointMidi,
      cursorTarget: selectedTargetRef.current,
    });
    if (res) {
      onCommitXml(res.xml, res.nextCursorTarget);
    }
  }, [activeDuration, activeDotted, activeVoice, clefMode, onCommitXml, restInputMode, singleStaffLock, splitPointMidi, targetStaff]);

  const computeRecordingBarBeat = useCallback((elapsedSec: number) => {
    const safeBpm = clampTempoBpm(tempoBpmRef.current, 120);
    const [bStr, btStr] = (timeSignatureRef.current || "4/4").split("/", 2);
    const beats = Math.max(1, Math.min(16, Number.parseInt(bStr || "4", 10) || 4));
    const beatType = Math.max(1, Math.min(16, Number.parseInt(btStr || "4", 10) || 4));
    const totalQuarters = Math.max(0, (elapsedSec * safeBpm) / 60);
    const barQuarters = beats * (4 / beatType);
    const measureIdx = Math.floor(totalQuarters / Math.max(0.25, barQuarters));
    const beatInBarQuarters = totalQuarters - measureIdx * barQuarters;
    const beatUnitQuarters = 4 / beatType;
    const beatNum = Math.min(beats, Math.floor(beatInBarQuarters / beatUnitQuarters) + 1);
    return {
      currentMeasure: measureIdx + 1,
      currentBeat: Math.max(1, beatNum),
    };
  }, []);

  const syncRecordingHud = useCallback(
    (active: boolean, isCountIn: boolean) => {
      const elapsedSec = active && !isCountIn
        ? Math.max(0, (performance.now() - recStartPerfRef.current) / 1000)
        : 0;
      const { currentMeasure, currentBeat } = computeRecordingBarBeat(elapsedSec);
      setRecordingHud({
        active,
        countingIn: isCountIn,
        activePitches: Array.from(recOpenNotesRef.current.keys()),
        recentNotes: [...recRecentNotesRef.current],
        currentMeasure,
        currentBeat,
        elapsedSec,
        capturedCount: recCapturedRef.current.length,
      });
    },
    [computeRecordingBarBeat],
  );

  const flushLiveEngravingPreview = useCallback(
    (epoch: number) => {
      if (epoch !== recordingEpochRef.current) return;
      const baseXml = preRecordingXmlRef.current;
      if (!baseXml || recCapturedRef.current.length === 0) return;
      const quantized = buildQuantizedRecordedNotes(recCapturedRef.current, {
        tempoBpm: tempoBpmRef.current,
        snapMode: snapModeRef.current,
        targetTrackIndex: 0,
        timeSignature: timeSignatureRef.current,
        clefMode: clefModeRef.current,
        singleStaffLock: singleStaffLockRef.current,
        lockedStaff: targetStaffRef.current,
        splitPointMidi: splitPointMidiRef.current,
      });
      if (epoch !== recordingEpochRef.current) return;
      const effectiveClefMode: PlaygroundClefMode =
        clefModeRef.current ??
        (micActiveRef.current || recordingUsedMicRef.current ? "treble" : "grand");
      const nextXml = mergeLiveMidiRecordingIntoXml(baseXml, quantized, {
        tempoBpm: tempoBpmRef.current,
        timeSignature: timeSignatureRef.current,
        snapMode: snapModeRef.current,
        clefMode: effectiveClefMode,
        singleStaffLock: singleStaffLockRef.current,
        lockedStaff: targetStaffRef.current,
        splitPointMidi: splitPointMidiRef.current,
        autoSlursTies: autoSlursTiesRef.current,
      });
      if (nextXml && epoch === recordingEpochRef.current) {
        onPreviewRecordingXmlRef.current?.(nextXml);
      }
    },
    [],
  );

  const scheduleLiveEngravingPreview = useCallback(() => {
    const epoch = recordingEpochRef.current;
    if (liveEngraveTimerRef.current !== null) return;
    liveEngraveTimerRef.current = window.setTimeout(() => {
      liveEngraveTimerRef.current = null;
      flushLiveEngravingPreview(epoch);
    }, 90);
  }, [flushLiveEngravingPreview]);

  useEffect(() => {
    if (!isRecording || countingIn) return;
    flushLiveEngravingPreview(recordingEpochRef.current);
  }, [
    isRecording,
    countingIn,
    clefMode,
    singleStaffLock,
    targetStaff,
    splitPointMidi,
    flushLiveEngravingPreview,
  ]);

  const stopRecordingInternal = useCallback(
    (commit: boolean) => {
      recordingEpochRef.current += 1;
      if (liveEngraveTimerRef.current !== null) {
        window.clearTimeout(liveEngraveTimerRef.current);
        liveEngraveTimerRef.current = null;
      }
      if (hudTickerRef.current !== null) {
        window.clearInterval(hudTickerRef.current);
        hudTickerRef.current = null;
      }
      metronomeEngine.stop();
      setCountingIn(false);
      setIsRecording(false);
      autoDurationTrackerRef.current.reset();
      midiSynth.stopAllSustainedNotes?.();

      const nowSec = Math.max(0.05, (performance.now() - recStartPerfRef.current) / 1000);
      for (const [pitch, open] of recOpenNotesRef.current.entries()) {
        recCapturedRef.current.push({
          pitchMidi: pitch,
          velocity: open.velocity,
          onsetSec: open.onsetSec,
          offsetSec: Math.max(open.onsetSec + 0.08, nowSec),
        });
      }
      recOpenNotesRef.current.clear();
      onPreviewRecordingXmlRef.current?.(null);

      const baseXml = preRecordingXmlRef.current ?? activeXmlRef.current;
      preRecordingXmlRef.current = null;

      if (commit && recCapturedRef.current.length > 0 && baseXml) {
        const fixedTempoBpm = tempoBpmRef.current;
        const quantized = buildQuantizedRecordedNotes(recCapturedRef.current, {
          tempoBpm: fixedTempoBpm,
          snapMode,
          targetTrackIndex: 0,
          timeSignature,
          clefMode,
          singleStaffLock: singleStaffLockRef.current,
          lockedStaff: targetStaffRef.current,
          splitPointMidi: splitPointMidiRef.current,
        });
        const effectiveClefMode: PlaygroundClefMode =
          clefMode ??
          (micActiveRef.current || recordingUsedMicRef.current ? "treble" : "grand");
        const nextXml = mergeLiveMidiRecordingIntoXml(baseXml, quantized, {
          tempoBpm: fixedTempoBpm,
          timeSignature,
          snapMode,
          clefMode: effectiveClefMode,
          singleStaffLock: singleStaffLockRef.current,
          lockedStaff: targetStaffRef.current,
          splitPointMidi: splitPointMidiRef.current,
          autoSlursTies: autoSlursTiesRef.current,
        });
        if (nextXml) {
          onCommitXml(nextXml, null);
          setMidiStatusNote(`Recorded ${quantized.length} note${quantized.length === 1 ? "" : "s"} to staff.`);
        }
      }
      recordingUsedMicRef.current = false;
      recCapturedRef.current = [];
      recRecentNotesRef.current = [];
      setRecordingHud({
        active: false,
        countingIn: false,
        activePitches: [],
        recentNotes: [],
        currentMeasure: 1,
        currentBeat: 1,
        elapsedSec: 0,
        capturedCount: 0,
      });
    },
    [clefMode, onCommitXml, snapMode, tempoBpm, timeSignature],
  );

  const handleNoteOn = useCallback(
    (pitchMidi: number, velocity: number, timeStampMs?: number) => {
      if (!isActiveTab) return;
      if (monitorEnabled) {
        midiSynth.startSustainedNote(pitchMidi, velocity, 0.85, 0);
      }

      if (isRecording && !countingIn) {
        const onsetSec = Math.max(0, (performance.now() - recStartPerfRef.current) / 1000);
        if (recOpenNotesRef.current.has(pitchMidi)) {
          const prev = recOpenNotesRef.current.get(pitchMidi)!;
          recCapturedRef.current.push({
            pitchMidi,
            velocity: prev.velocity,
            onsetSec: prev.onsetSec,
            offsetSec: Math.max(prev.onsetSec + 0.05, onsetSec),
          });
        }
        recOpenNotesRef.current.set(pitchMidi, { onsetSec, velocity });
        const label = spellMidiPitch(pitchMidi, extractKeyFifthsFromXml(activeXmlRef.current)).label;
        recRecentNotesRef.current = [
          ...recRecentNotesRef.current.slice(-7),
          { pitchMidi, velocity, label },
        ];
        syncRecordingHud(true, false);
        return;
      }

      if (stepInputEnabled) {
        if (effectiveAutoDurationRef.current) {
          const ts =
            typeof timeStampMs === "number" && Number.isFinite(timeStampMs)
              ? timeStampMs
              : performance.now();
          const committed = autoDurationTrackerRef.current.noteOn(pitchMidi, ts);
          if (committed.length > 0) {
            commitAutoDurationEvents(committed);
          }
          return;
        }
        stepBufferRef.current.push(pitchMidi);
        if (stepTimerRef.current !== null) {
          window.clearTimeout(stepTimerRef.current);
        }
        stepTimerRef.current = window.setTimeout(flushStepChord, CHORD_WINDOW_MS);
      }
    },
    [
      commitAutoDurationEvents,
      countingIn,
      flushStepChord,
      isActiveTab,
      isRecording,
      monitorEnabled,
      stepInputEnabled,
    ],
  );

  const handleNoteOff = useCallback(
    (pitchMidi: number, timeStampMs?: number) => {
      if (!isActiveTab) return;
      if (monitorEnabled) {
        midiSynth.stopSustainedNote(pitchMidi);
      }
      if (isRecording && !countingIn && recOpenNotesRef.current.has(pitchMidi)) {
        const open = recOpenNotesRef.current.get(pitchMidi)!;
        recOpenNotesRef.current.delete(pitchMidi);
        const offsetSec = Math.max(open.onsetSec + 0.06, (performance.now() - recStartPerfRef.current) / 1000);
        recCapturedRef.current.push({
          pitchMidi,
          velocity: open.velocity,
          onsetSec: open.onsetSec,
          offsetSec,
        });
        syncRecordingHud(true, false);
        scheduleLiveEngravingPreview();
        return;
      }

      if (stepInputEnabled && effectiveAutoDurationRef.current) {
        const ts =
          typeof timeStampMs === "number" && Number.isFinite(timeStampMs)
            ? timeStampMs
            : performance.now();
        const committed = autoDurationTrackerRef.current.noteOff(pitchMidi, ts);
        if (committed.length > 0) {
          commitAutoDurationEvents(committed);
        }
      }
    },
    [commitAutoDurationEvents, countingIn, isActiveTab, isRecording, monitorEnabled, stepInputEnabled],
  );

  const handleNoteOnRef = useRef(handleNoteOn);
  handleNoteOnRef.current = handleNoteOn;
  const handleNoteOffRef = useRef(handleNoteOff);
  handleNoteOffRef.current = handleNoteOff;

  const handleControlChange = useCallback(
    (controller: number, value: number) => {
      if (!isActiveTab || !monitorEnabled) return;
      if (controller === 64) {
        midiSynth.setSustainPedal(value >= 64);
      }
    },
    [isActiveTab, monitorEnabled],
  );

  const webMidi = useWebMidi({
    onNoteOn: handleNoteOn,
    onNoteOff: handleNoteOff,
    onControlChange: handleControlChange,
    onDisconnect: () => {
      autoDurationTrackerRef.current.reset();
      midiSynth.stopAllSustainedNotes?.();
    },
  });

  const handleMicFrame = useCallback((frame: LivePitchFrameResult) => {
    for (const ev of frame.events) {
      if (ev.type === "noteOn") {
        const capturedPitches = getCapturedPitchesForModulator(
          ev.midi,
          modulatorSettingsRef.current.presetId,
          keyFifthsRef.current,
          keyModeRef.current,
        );
        micActiveModulatedPitchesRef.current.set(ev.midi, capturedPitches);
        const primaryPitch = capturedPitches[0] ?? ev.midi;
        const spelled = spellMidiPitch(primaryPitch, keyFifthsRef.current);
        setMicAcceptedLabel(
          capturedPitches.length > 1
            ? capturedPitches
                .map((p) => spellMidiPitch(p, keyFifthsRef.current).label)
                .join(" + ")
            : spelled.label,
        );
        if (micAcceptedTimerRef.current !== null && typeof window !== "undefined") {
          window.clearTimeout(micAcceptedTimerRef.current);
        }
        if (typeof window !== "undefined") {
          micAcceptedTimerRef.current = window.setTimeout(() => {
            setMicAcceptedLabel(null);
          }, 900);
        }

        if (isRecordingRef.current && !countingInRef.current) {
          recordingUsedMicRef.current = true;
          for (const p of capturedPitches) {
            handleNoteOnRef.current(p, ev.velocity);
          }
        } else if (stepInputEnabledRef.current && activeXmlRef.current) {
          if (monitorEnabledRef.current) {
            for (const p of capturedPitches) {
              midiSynth.startSustainedNote(p, ev.velocity, 0.85, 0);
            }
          }
          const res = insertStepMidiNotesIntoXml(activeXmlRef.current, {
            pitchesMidi: restInputModeRef.current ? [] : capturedPitches,
            durationType: activeDurationRef.current,
            dotted: activeDottedRef.current,
            isRest: restInputModeRef.current,
            voice: activeVoiceRef.current,
            staffNumber: clefModeRef.current === "bass" ? 2 : targetStaffRef.current,
            clefMode: clefModeRef.current,
            singleStaffLock: singleStaffLockRef.current,
            splitPointMidi: splitPointMidiRef.current,
            cursorTarget: selectedTargetRef.current,
          });
          if (res) {
            onCommitXmlRef.current(res.xml, res.nextCursorTarget);
          }
        } else if (monitorEnabledRef.current) {
          for (const p of capturedPitches) {
            midiSynth.startSustainedNote(p, ev.velocity, 0.85, 0);
          }
        }
      } else if (ev.type === "noteOff") {
        const activeList = micActiveModulatedPitchesRef.current.get(ev.midi) ?? [ev.midi];
        micActiveModulatedPitchesRef.current.delete(ev.midi);
        for (const p of activeList) {
          handleNoteOffRef.current(p);
        }
      }
    }
  }, []);

  const stopMicInput = useCallback((keepError = false) => {
    micSessionTokenRef.current += 1;
    const res = micResourcesRef.current;

    if (res.rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(res.rafId);
      res.rafId = null;
    }

    const flushed = pitchTrackerRef.current.flush(
      typeof performance !== "undefined" ? performance.now() : Date.now(),
    );
    for (const ev of flushed) {
      if (ev.type === "noteOff") {
        handleNoteOffRef.current(ev.midi);
      }
    }
    pitchTrackerRef.current.reset();
    micActiveModulatedPitchesRef.current.clear();

    if (res.modulator) {
      res.modulator.dispose();
      res.modulator = null;
    }
    if (res.monitorGain) {
      try {
        res.monitorGain.disconnect();
      } catch {
        // Ignore disconnect error
      }
      res.monitorGain = null;
    }
    if (res.sourceNode) {
      try {
        res.sourceNode.disconnect();
      } catch {
        // Ignore disconnect error
      }
      res.sourceNode = null;
    }
    if (res.analyser) {
      try {
        res.analyser.disconnect();
      } catch {
        // Ignore disconnect error
      }
      res.analyser = null;
    }
    if (res.stream) {
      for (const track of res.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop error
        }
      }
      res.stream = null;
    }
    if (res.audioCtx) {
      const ctx = res.audioCtx;
      res.audioCtx = null;
      if (ctx.state !== "closed" && typeof ctx.close === "function") {
        try {
          void Promise.resolve(ctx.close()).catch(() => undefined);
        } catch {
          // Ignore close error
        }
      }
    }

    setMicFrame(null);
    setMicAcceptedLabel(null);
    if (!keepError) {
      setMicError(null);
      setMicStatus("idle");
    }
    releaseExclusiveMic("live_mic_input");
  }, []);

  const startMicInput = useCallback(
    async (deviceIdOverride?: string) => {
      stopMicInput(false);
      const myToken = micSessionTokenRef.current;
      setMicError(null);

      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setMicStatus("error");
        setMicError(
          "Microphone capture is not supported in this browser. Connect a MIDI controller instead.",
        );
        return;
      }

      const CtxCtor = getAudioContextCtor();
      if (!CtxCtor) {
        setMicStatus("error");
        setMicError("Web Audio API is unavailable in this browser.");
        return;
      }

      acquireExclusiveMic("live_mic_input", () => {
        stopMicInput(false);
      });

      setMicStatus("requesting");
      const targetDeviceId = deviceIdOverride !== undefined ? deviceIdOverride : selectedMicDeviceId;

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(targetDeviceId ? { deviceId: { exact: targetDeviceId } } : {}),
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        });
      } catch (err) {
        if (micSessionTokenRef.current !== myToken) return;
        releaseExclusiveMic("live_mic_input");
        setMicStatus("error");
        setMicError(formatLiveMicError(err));
        return;
      }

      if (micSessionTokenRef.current !== myToken) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        return;
      }

      if (typeof navigator.mediaDevices.enumerateDevices === "function") {
        try {
          const allDevices = await navigator.mediaDevices.enumerateDevices();
          if (micSessionTokenRef.current === myToken) {
            const audioInputs = allDevices
              .filter((d) => d.kind === "audioinput")
              .map((d, idx) => ({
                deviceId: d.deviceId,
                label: d.label || `Microphone ${idx + 1}`,
              }));
            setMicDevices(audioInputs);
          }
        } catch {
          // Device enumeration failure should not block active mic capture
        }
      }

      try {
        const audioCtx = new CtxCtor();
        if (audioCtx.state === "suspended" && typeof audioCtx.resume === "function") {
          await Promise.resolve(audioCtx.resume()).catch(() => undefined);
        }

        if (micSessionTokenRef.current !== myToken) {
          for (const track of stream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore
            }
          }
          if (audioCtx.state !== "closed" && typeof audioCtx.close === "function") {
            void Promise.resolve(audioCtx.close()).catch(() => undefined);
          }
          return;
        }

        const sourceNode = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = DEFAULT_TUNER_FFT_SIZE;
        analyser.smoothingTimeConstant = 0;
        sourceNode.connect(analyser);

        const modulator = createViolinStringModulator(audioCtx);
        modulator.applyPreset(
          modulatorSettingsRef.current.presetId,
          modulatorSettingsRef.current.harmonyBlend,
        );
        const monitorGain = audioCtx.createGain();
        monitorGain.gain.value = monitorEnabledRef.current ? 1.0 : 0.0;
        sourceNode.connect(modulator.input);
        modulator.output.connect(monitorGain);
        monitorGain.connect(audioCtx.destination);

        micResourcesRef.current = {
          audioCtx,
          stream,
          sourceNode,
          analyser,
          modulator,
          monitorGain,
          rafId: null,
        };
        pitchTrackerRef.current.reset();
        setMicStatus("listening");

        const sampleBuffer = new Float32Array(analyser.fftSize);
        let lastUiUpdateMs = -Infinity;

        const tick = (rafNowMs: number) => {
          if (micSessionTokenRef.current !== myToken) return;
          const activeAnalyser = micResourcesRef.current.analyser;
          const activeCtx = micResourcesRef.current.audioCtx;
          if (!activeAnalyser || !activeCtx) return;

          activeAnalyser.getFloatTimeDomainData(sampleBuffer);
          const nowTs = typeof performance !== "undefined" ? performance.now() : rafNowMs;
          const frame = pitchTrackerRef.current.processSamples(
            sampleBuffer,
            activeCtx.sampleRate,
            nowTs,
          );
          micResourcesRef.current.modulator?.updateDetectedPitch(
            frame.detectedMidi,
            frame.confidence,
            keyFifthsRef.current,
            keyModeRef.current,
          );
          if (frame.events.length > 0) {
            handleMicFrame(frame);
            setMicFrame(frame);
            lastUiUpdateMs = rafNowMs;
          } else if (rafNowMs - lastUiUpdateMs >= MIC_UI_UPDATE_INTERVAL_MS) {
            setMicFrame(frame);
            lastUiUpdateMs = rafNowMs;
          }

          if (micSessionTokenRef.current === myToken) {
            micResourcesRef.current.rafId = window.requestAnimationFrame(tick);
          }
        };

        micResourcesRef.current.rafId = window.requestAnimationFrame(tick);
      } catch (err) {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {
            // Ignore
          }
        }
        if (micSessionTokenRef.current !== myToken) return;
        releaseExclusiveMic("live_mic_input");
        setMicStatus("error");
        setMicError(formatLiveMicError(err));
      }
    },
    [handleMicFrame, selectedMicDeviceId, stopMicInput],
  );

  useEffect(() => {
    if (!isActiveTab) {
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
        stepTimerRef.current = null;
      }
      stepBufferRef.current = [];
      autoDurationTrackerRef.current.reset();
      if (isRecording || countingIn) {
        stopRecordingInternal(false);
      }
      if (micActiveRef.current) {
        stopMicInput(false);
      }
      midiSynth.stopAllSustainedNotes?.();
    }
  }, [countingIn, isActiveTab, isRecording, stopMicInput, stopRecordingInternal]);

  useEffect(() => {
    return () => {
      if (stepTimerRef.current !== null) window.clearTimeout(stepTimerRef.current);
      if (micAcceptedTimerRef.current !== null) window.clearTimeout(micAcceptedTimerRef.current);
      if (liveEngraveTimerRef.current !== null) window.clearTimeout(liveEngraveTimerRef.current);
      if (hudTickerRef.current !== null) window.clearInterval(hudTickerRef.current);
      autoDurationTrackerRef.current.reset();
      stopMicInput(false);
      midiSynth.stopAllSustainedNotes?.();
      metronomeEngine.stop();
    };
  }, [stopMicInput]);

  const startLiveRecording = useCallback(() => {
    setMidiStatusNote(null);
    recordingEpochRef.current += 1;
    preRecordingXmlRef.current = activeXmlRef.current;
    recOpenNotesRef.current.clear();
    recCapturedRef.current = [];
    recRecentNotesRef.current = [];
    const beginCapture = () => {
      setCountingIn(false);
      setIsRecording(true);
      recStartPerfRef.current = performance.now();
      syncRecordingHud(true, false);
      if (hudTickerRef.current !== null) window.clearInterval(hudTickerRef.current);
      hudTickerRef.current = window.setInterval(() => {
        syncRecordingHud(true, false);
      }, 200);
      if (metronomeSettings?.enabled) {
        metronomeEngine.startStandalone({
          bpm: tempoBpm,
          scoreTimeSignature: timeSignature,
          settings: metronomeSettings,
        });
      }
    };

    if (countInEnabled && metronomeSettings) {
      setCountingIn(true);
      setIsRecording(true);
      syncRecordingHud(true, true);
      const structure = extractScoreStructure(activeXmlRef.current, timeSignature);
      metronomeEngine.startCountIn({
        bars: 1,
        bpm: tempoBpm,
        scoreTimeSignature: timeSignature,
        pickupBeats: structure.hasPickup ? structure.pickupBeatsInUnit : 0,
        beatUnitQuarters: getBeatUnitQuarters(structure.baseBeatType),
        settings: { ...metronomeSettings, enabled: true },
        onComplete: beginCapture,
      });
    } else {
      beginCapture();
    }
  }, [countInEnabled, metronomeSettings, tempoBpm, timeSignature]);

  const applyValidatedBpm = useCallback((nextRawBpm: number) => {
    const clamped = clampTempoBpm(nextRawBpm, tempoBpmRef.current);
    setBpmDraft(String(clamped));
    onTempoChangeRef.current?.(clamped);
  }, []);

  const commitBpmDraft = useCallback(() => {
    const parsed = parseTempoInput(bpmDraft);
    if (parsed === null) {
      setBpmDraft(String(clampTempoBpm(tempoBpmRef.current)));
      return;
    }
    applyValidatedBpm(parsed);
  }, [applyValidatedBpm, bpmDraft]);

  const stepBpmDraft = useCallback(
    (delta: number) => {
      const base = parseTempoInput(bpmDraft) ?? clampTempoBpm(tempoBpmRef.current);
      applyValidatedBpm(base + delta);
    },
    [applyValidatedBpm, bpmDraft],
  );

  const handleTapTempo = useCallback(() => {
    const res = tapTempoTrackerRef.current.tap(performance.now());
    if (res.bpm !== null) {
      applyValidatedBpm(res.bpm);
    }
  }, [applyValidatedBpm]);

  const toggleStandaloneMetronome = useCallback(() => {
    if (!metronomeSettings || !onMetronomeSettingsChange) return;
    const nextEnabled = !metronomeSettings.enabled;
    const nextSettings = { ...metronomeSettings, enabled: nextEnabled };
    onMetronomeSettingsChange(nextSettings);
    if (!isRecording) {
      if (nextEnabled) {
        metronomeEngine.startStandalone({
          bpm: tempoBpm,
          scoreTimeSignature: timeSignature,
          settings: nextSettings,
        });
      } else {
        metronomeEngine.stop();
      }
    }
  }, [isRecording, metronomeSettings, onMetronomeSettingsChange, tempoBpm, timeSignature]);

  const disconnectMidi = useCallback(() => {
    autoDurationTrackerRef.current.reset();
    webMidi.disconnect();
    midiSynth.stopAllSustainedNotes?.();
  }, [webMidi]);

  const toggleMonitor = useCallback(() => {
    setMonitorEnabled((prev) => {
      const next = !prev;
      saveMidiMonitorPreference(next);
      if (!next) midiSynth.stopAllSustainedNotes?.();
      return next;
    });
  }, []);

  const toggleStepInput = useCallback(() => {
    setStepInputEnabled((v) => {
      const next = !v;
      if (!next) {
        autoDurationTrackerRef.current.reset();
      }
      return next;
    });
  }, []);

  const toggleAutoDuration = useCallback(() => {
    const next = !effectiveAutoDurationRef.current;
    if (!next) {
      autoDurationTrackerRef.current.reset();
    }
    setAutoDurationState(next);
  }, [setAutoDurationState]);

  const toggleAutoSlursTies = useCallback(() => {
    setAutoSlursTies((prev) => {
      const next = !prev;
      autoSlursTiesRef.current = next;
      saveAutoSlursTiesPreference(next);
      return next;
    });
  }, []);

  const dismissMicError = useCallback(() => {
    setMicError(null);
    setMicStatus("idle");
  }, []);

  const activeDeviceName =
    webMidi.devices.find((d) => d.id === webMidi.selectedDeviceId)?.name || webMidi.devices[0]?.name;

  return {
    webMidi,
    activeDeviceName,
    disconnectMidi,
    monitorEnabled,
    toggleMonitor,
    autoSlursTies,
    toggleAutoSlursTies,
    stepInputEnabled,
    toggleStepInput,
    effectiveAutoDuration,
    toggleAutoDuration,
    isRecording,
    countingIn,
    countInEnabled,
    setCountInEnabled,
    startLiveRecording,
    stopRecordingInternal,
    snapMode,
    setSnapMode,
    targetStaff,
    setTargetStaff,
    singleStaffLock,
    setSingleStaffLock,
    splitPointMidi,
    setSplitPointMidi,
    recordingHud,
    handleNoteOn,
    handleNoteOff,
    clefMode,
    midiStatusNote,
    bpmDraft,
    setBpmDraft,
    tempoBpm,
    applyValidatedBpm,
    commitBpmDraft,
    stepBpmDraft,
    handleTapTempo,
    metronomeSettings,
    hasMetronomeControls: Boolean(metronomeSettings && onMetronomeSettingsChange),
    toggleStandaloneMetronome,
    micStatus,
    micActive,
    micError,
    dismissMicError,
    micDevices,
    selectedMicDeviceId,
    setSelectedMicDeviceId,
    micConfidenceThreshold,
    setMicConfidenceThreshold,
    micFrame,
    micAcceptedLabel,
    keyFifths,
    startMicInput,
    stopMicInput,
    handleMicFrame,
    stringModulatorPreset: modulatorSettings.presetId,
    setStringModulatorPreset,
    harmonyBlend: modulatorSettings.harmonyBlend,
    setHarmonyBlend,
    resetStringModulator,
  };
}

export type NotationMidiController = ReturnType<typeof useNotationMidiController>;
