import { normalizeCanonicalDuration } from "@/features/editor/intelligentQuantizer";
import type { SnapGridMode } from "@/features/editor/midiRecordingUtils";
import type { EditableNoteType } from "@/features/editor/musicXmlEditor";

export const MIN_TEMPO_BPM = 20;
export const MAX_TEMPO_BPM = 300;
export const AUTO_DURATION_CHORD_WINDOW_MS = 35;

/**
 * Clamp and round a BPM value into the supported score tempo bounds (20..300 BPM).
 */
export function clampTempoBpm(rawBpm: number, fallback = 120): number {
  const safeFallback = Number.isFinite(fallback)
    ? Math.round(Math.max(MIN_TEMPO_BPM, Math.min(MAX_TEMPO_BPM, fallback)))
    : 120;
  if (!Number.isFinite(rawBpm)) return safeFallback;
  return Math.round(Math.max(MIN_TEMPO_BPM, Math.min(MAX_TEMPO_BPM, rawBpm)));
}

/**
 * Parse a user-entered BPM string. Returns null for empty or invalid text,
 * or the validated integer BPM clamped to [20, 300].
 */
export function parseTempoInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampTempoBpm(parsed);
}

export interface DetectedStepDuration {
  durationType: EditableNoteType;
  dotted: boolean;
  quantizedBeats: number;
  measuredBeats: number;
  beatMs: number;
}

/**
 * Map a held duration in milliseconds to the nearest standard MusicXML note value
 * using the active BPM and Grid quantization floor.
 */
export function detectAutoStepDuration(
  durationMs: number,
  bpm: number,
  snapMode: SnapGridMode = "1/16",
  allowTriplets = false,
): DetectedStepDuration {
  const safeBpm = clampTempoBpm(bpm, 120);
  const beatMs = 60000 / safeBpm;
  const measuredBeats = Math.max(0, Number.isFinite(durationMs) ? durationMs : 0) / beatMs;

  let quantizedBeats: number;
  if (measuredBeats >= 3.5) {
    quantizedBeats = 4.0;
  } else {
    quantizedBeats = normalizeCanonicalDuration(measuredBeats, allowTriplets).durationBeats;
    if (snapMode === "1/8" && quantizedBeats < 0.5) {
      quantizedBeats = 0.5;
    }
  }

  let durationType: EditableNoteType = "quarter";
  let dotted = false;
  if (Math.abs(quantizedBeats - 4.0) < 1e-3) {
    durationType = "whole";
  } else if (Math.abs(quantizedBeats - 3.0) < 1e-3) {
    durationType = "half";
    dotted = true;
  } else if (Math.abs(quantizedBeats - 2.0) < 1e-3) {
    durationType = "half";
  } else if (Math.abs(quantizedBeats - 1.5) < 1e-3) {
    durationType = "quarter";
    dotted = true;
  } else if (Math.abs(quantizedBeats - 1.0) < 1e-3) {
    durationType = "quarter";
  } else if (Math.abs(quantizedBeats - 0.75) < 1e-3) {
    durationType = "eighth";
    dotted = true;
  } else if (Math.abs(quantizedBeats - 0.5) < 1e-3) {
    durationType = "eighth";
  } else if (Math.abs(quantizedBeats - 1.0 / 3.0) < 1e-3) {
    durationType = "eighth";
  } else {
    durationType = "16th";
  }

  return {
    durationType,
    dotted,
    quantizedBeats,
    measuredBeats,
    beatMs,
  };
}

export interface AutoDurationCommitEvent {
  pitchesMidi: number[];
  firstOnsetMs: number;
  releaseMs: number;
  durationMs: number;
}

interface ActiveChordGroup {
  id: number;
  firstOnsetMs: number;
  lastOnsetMs: number;
  pitches: Set<number>;
  heldPitches: Set<number>;
  lastReleaseMs: number | null;
}

export interface AutoDurationStepTracker {
  noteOn: (pitchMidi: number, timestampMs: number) => AutoDurationCommitEvent[];
  noteOff: (pitchMidi: number, timestampMs: number) => AutoDurationCommitEvent[];
  getPendingCount: () => number;
  reset: () => void;
}

/**
 * Tracks live MIDI key presses and releases for Auto Duration Step Input.
 * Notes arriving within `chordWindowMs` (default 35ms) are grouped into a single chord
 * and committed only after every key in that chord has been released.
 */
export function createAutoDurationStepTracker(options?: {
  chordWindowMs?: number;
}): AutoDurationStepTracker {
  const chordWindowMs = Math.max(0, options?.chordWindowMs ?? AUTO_DURATION_CHORD_WINDOW_MS);
  let nextGroupId = 1;
  const activeGroups: ActiveChordGroup[] = [];
  const pitchToGroup = new Map<number, ActiveChordGroup>();

  const releasePitchFromGroup = (
    pitchMidi: number,
    timestampMs: number,
    committed: AutoDurationCommitEvent[],
  ): void => {
    const group = pitchToGroup.get(pitchMidi);
    if (!group) return;

    pitchToGroup.delete(pitchMidi);
    group.heldPitches.delete(pitchMidi);
    group.lastReleaseMs =
      group.lastReleaseMs === null ? timestampMs : Math.max(group.lastReleaseMs, timestampMs);

    if (group.heldPitches.size === 0) {
      const idx = activeGroups.indexOf(group);
      if (idx >= 0) activeGroups.splice(idx, 1);

      const releaseMs = Math.max(group.firstOnsetMs, group.lastReleaseMs);
      committed.push({
        pitchesMidi: Array.from(group.pitches).sort((a, b) => a - b),
        firstOnsetMs: group.firstOnsetMs,
        releaseMs,
        durationMs: Math.max(1, releaseMs - group.firstOnsetMs),
      });
    }
  };

  return {
    noteOn(pitchMidi: number, timestampMs: number): AutoDurationCommitEvent[] {
      const committed: AutoDurationCommitEvent[] = [];
      const ts = Number.isFinite(timestampMs) ? timestampMs : 0;

      // Repeated strike on an already-held pitch closes its prior held note first.
      if (pitchToGroup.has(pitchMidi)) {
        releasePitchFromGroup(pitchMidi, ts, committed);
      }

      const candidate = activeGroups[activeGroups.length - 1];
      if (
        candidate &&
        candidate.heldPitches.size > 0 &&
        !candidate.pitches.has(pitchMidi) &&
        ts - candidate.firstOnsetMs <= chordWindowMs
      ) {
        candidate.pitches.add(pitchMidi);
        candidate.heldPitches.add(pitchMidi);
        candidate.lastOnsetMs = Math.max(candidate.lastOnsetMs, ts);
        pitchToGroup.set(pitchMidi, candidate);
        return committed;
      }

      const freshGroup: ActiveChordGroup = {
        id: nextGroupId++,
        firstOnsetMs: ts,
        lastOnsetMs: ts,
        pitches: new Set([pitchMidi]),
        heldPitches: new Set([pitchMidi]),
        lastReleaseMs: null,
      };
      activeGroups.push(freshGroup);
      pitchToGroup.set(pitchMidi, freshGroup);
      return committed;
    },

    noteOff(pitchMidi: number, timestampMs: number): AutoDurationCommitEvent[] {
      const committed: AutoDurationCommitEvent[] = [];
      const ts = Number.isFinite(timestampMs) ? timestampMs : 0;
      releasePitchFromGroup(pitchMidi, ts, committed);
      return committed;
    },

    getPendingCount(): number {
      return pitchToGroup.size;
    },

    reset(): void {
      activeGroups.length = 0;
      pitchToGroup.clear();
    },
  };
}

export interface TapTempoResult {
  bpm: number | null;
  tapCount: number;
}

export interface TapTempoTracker {
  tap: (timestampMs: number) => TapTempoResult;
  reset: () => void;
}

/**
 * Rolling-window tap tempo estimator that resets after pauses, filters key-bounce
 * taps, and discards outlier intervals before clamping into 20..300 BPM.
 */
export function createTapTempoTracker(options?: {
  maxTaps?: number;
  resetGapMs?: number;
  minIntervalMs?: number;
}): TapTempoTracker {
  const maxTaps = Math.max(3, options?.maxTaps ?? 8);
  const resetGapMs = Math.max(500, options?.resetGapMs ?? 2500);
  const minIntervalMs = Math.max(60, options?.minIntervalMs ?? 150);
  let taps: number[] = [];

  return {
    tap(timestampMs: number): TapTempoResult {
      const ts = Number.isFinite(timestampMs) ? timestampMs : 0;
      if (taps.length > 0) {
        const delta = ts - taps[taps.length - 1];
        if (delta > resetGapMs || delta < 0) {
          taps = [ts];
          return { bpm: null, tapCount: 1 };
        }
        if (delta < minIntervalMs) {
          return { bpm: null, tapCount: taps.length };
        }
      }

      taps.push(ts);
      if (taps.length > maxTaps) {
        taps = taps.slice(taps.length - maxTaps);
      }

      if (taps.length < 2) {
        return { bpm: null, tapCount: taps.length };
      }

      const intervals: number[] = [];
      for (let i = 1; i < taps.length; i++) {
        intervals.push(taps[i] - taps[i - 1]);
      }

      let validIntervals = intervals;
      if (intervals.length >= 3) {
        const sorted = [...intervals].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const median =
          sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        const filtered = intervals.filter((iv) => Math.abs(iv - median) <= median * 0.4);
        if (filtered.length > 0) {
          validIntervals = filtered;
        }
      }

      const avgMs =
        validIntervals.reduce((acc, v) => acc + v, 0) / Math.max(1, validIntervals.length);
      const bpm = clampTempoBpm(60000 / Math.max(1, avgMs));
      return { bpm, tapCount: taps.length };
    },

    reset(): void {
      taps = [];
    },
  };
}
