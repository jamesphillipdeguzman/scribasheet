/**
 * Unified Intelligent Musical Quantizer (Frontend TypeScript).
 *
 * Parity-aligned with backend/app/notation/intelligent_quantizer.py.
 * Operates internally in quarter-note beat units, supports hierarchical
 * beat-gravity snapping, velocity-independent duration normalization,
 * bounded phase/drift tracking, legato gap healing, compound/simple meters,
 * opt-in triplets, and barline tie splitting.
 */

export interface RawQuantizerNoteInput {
  pitchMidi: number;
  onsetSec: number;
  offsetSec: number;
  velocity?: number;
  confidence?: number | null;
  staff?: number;
  voice?: string;
  trackIndex?: number;
}

export interface TieSegment {
  measureIndex: number;
  beatInMeasure: number;
  durationBeats: number;
  tieStart: boolean;
  tieStop: boolean;
}

export interface QuantizedMusicalNote {
  pitchMidi: number;
  velocity: number;
  confidence: number | null;
  staff: number;
  voice: string;
  trackIndex: number;
  rawOnsetSec: number;
  rawOffsetSec: number;
  onsetBeat: number;
  durationBeats: number;
  onsetSec: number;
  offsetSec: number;
  measureIndex: number;
  beatInMeasure: number;
  isTriplet: boolean;
  tieSegments: TieSegment[];
}

export interface IntelligentQuantizerOptions {
  tempoBpm: number;
  timeSignature?: string;
  allowTriplets?: boolean;
  legatoGapThresholdBeats?: number;
  chordClusterWindowSec?: number;
  gridStepBeats?: number;
}

export const CANONICAL_DURATIONS_BEATS: readonly number[] = [
  4.0,
  3.0,
  2.0,
  1.5,
  1.0,
  0.75,
  0.5,
  0.25,
];

export const TRIPLET_DURATIONS_BEATS: readonly number[] = [
  2.0 / 3.0,
  1.0 / 3.0,
];

const DURATION_SIMPLICITY_PENALTY: ReadonlyArray<[number, number]> = [
  [1.0, 0.0],
  [0.5, 0.002],
  [2.0, 0.004],
  [4.0, 0.006],
  [1.5, 0.008],
  [3.0, 0.01],
  [0.25, 0.012],
  [0.75, 0.014],
];

function roundBeat6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

export function parseQuantizerTimeSignature(timeSignature = "4/4"): {
  beats: number;
  beatType: number;
  measureBeats: number;
  isCompound: boolean;
} {
  const [bStr, btStr] = (timeSignature || "4/4").split("/", 2);
  const parsedBeats = Number.parseInt((bStr || "4").trim(), 10);
  const parsedBeatType = Number.parseInt((btStr || "4").trim(), 10);
  const beats = Number.isFinite(parsedBeats) && parsedBeats >= 1 && parsedBeats <= 16 ? parsedBeats : 4;
  const beatType = Number.isFinite(parsedBeatType) && parsedBeatType >= 1 && parsedBeatType <= 16 ? parsedBeatType : 4;
  const measureBeats = roundBeat6(beats * (4.0 / beatType));
  const isCompound = beatType === 8 && beats >= 6 && beats % 3 === 0;
  return { beats, beatType, measureBeats, isCompound };
}

export function getMetricalStrength(
  beatPos: number,
  measureBeats: number,
  isCompound: boolean,
): number {
  const posInBar = ((beatPos % measureBeats) + measureBeats) % measureBeats;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  if (near(posInBar, 0) || near(posInBar, measureBeats)) return 1.0;

  if (isCompound) {
    const mainBeatMod = posInBar % 1.5;
    if (mainBeatMod < 1e-4 || Math.abs(mainBeatMod - 1.5) < 1e-4) return 0.5;
  } else {
    const mainBeatMod = posInBar % 1.0;
    if (mainBeatMod < 1e-4 || Math.abs(mainBeatMod - 1.0) < 1e-4) return 0.5;
  }

  const eighthMod = posInBar % 0.5;
  if (eighthMod < 1e-4 || Math.abs(eighthMod - 0.5) < 1e-4) return 0.25;

  const tripletMod = posInBar % (1.0 / 3.0);
  if (tripletMod < 2e-4 || Math.abs(tripletMod - 1.0 / 3.0) < 2e-4) return 0.2;

  return 0.125;
}

export function normalizeCanonicalDuration(
  rawDurationBeats: number,
  allowTriplets = false,
): { durationBeats: number; isTriplet: boolean } {
  const safeRaw = Math.max(0.15, rawDurationBeats);
  if (safeRaw > 4.25) {
    const wholeCount = Math.floor(safeRaw / 4.0);
    const rem = safeRaw - wholeCount * 4.0;
    if (rem < 0.2) {
      return { durationBeats: roundBeat6(wholeCount * 4.0), isTriplet: false };
    }
    const remNorm = normalizeCanonicalDuration(rem, allowTriplets);
    return {
      durationBeats: roundBeat6(wholeCount * 4.0 + remNorm.durationBeats),
      isTriplet: remNorm.isTriplet,
    };
  }

  const candidates: Array<{ dur: number; isTriplet: boolean }> = CANONICAL_DURATIONS_BEATS.map(
    (d) => ({ dur: d, isTriplet: false }),
  );
  if (allowTriplets) {
    for (const td of TRIPLET_DURATIONS_BEATS) {
      candidates.push({ dur: td, isTriplet: true });
    }
  }

  let best = candidates[0];
  let bestCost = Number.POSITIVE_INFINITY;
  for (const cand of candidates) {
    const penaltyRow = DURATION_SIMPLICITY_PENALTY.find(([d]) => Math.abs(d - cand.dur) < 1e-4);
    const simplicity = penaltyRow ? penaltyRow[1] : cand.isTriplet ? 0.008 : 0.015;
    const cost = Math.abs(cand.dur - safeRaw) + simplicity;
    if (cost < bestCost) {
      bestCost = cost;
      best = cand;
    }
  }
  return {
    durationBeats: roundBeat6(best.dur),
    isTriplet: best.isTriplet,
  };
}

export function splitNoteAcrossBarlines(
  onsetBeat: number,
  durationBeats: number,
  measureBeats: number,
): TieSegment[] {
  const safeOnset = Math.max(0, onsetBeat);
  let remaining = Math.max(0.125, durationBeats);
  let curBeat = safeOnset;
  const rawSegments: Array<{ measureIndex: number; beatInMeasure: number; durationBeats: number }> = [];

  let safety = 0;
  while (remaining > 1e-5 && safety < 128) {
    safety += 1;
    const measureIndex = Math.floor((curBeat + 1e-6) / measureBeats);
    const measureStart = measureIndex * measureBeats;
    const measureEnd = (measureIndex + 1) * measureBeats;
    const beatInMeasure = roundBeat6(Math.max(0, curBeat - measureStart));
    const roomInMeasure = Math.max(1e-6, measureEnd - curBeat);
    const segDur = roundBeat6(Math.min(remaining, roomInMeasure));
    rawSegments.push({ measureIndex, beatInMeasure, durationBeats: segDur });
    remaining = roundBeat6(remaining - segDur);
    curBeat = roundBeat6(curBeat + segDur);
  }

  const total = rawSegments.length;
  return rawSegments.map((seg, idx) => ({
    measureIndex: seg.measureIndex,
    beatInMeasure: seg.beatInMeasure,
    durationBeats: seg.durationBeats,
    tieStart: idx < total - 1,
    tieStop: idx > 0,
  }));
}

function buildGridAnchorsAround(
  beat: number,
  maxRadiusBeats: number,
  gridStepBeats: number,
  allowTriplets: boolean,
): number[] {
  const anchors = new Set<number>();
  const minStep = Math.max(0, Math.floor((beat - maxRadiusBeats) / gridStepBeats));
  const maxStep = Math.ceil((beat + maxRadiusBeats) / gridStepBeats);
  for (let i = minStep; i <= maxStep; i++) {
    anchors.add(roundBeat6(i * gridStepBeats));
  }
  if (allowTriplets) {
    const triStep = 1.0 / 3.0;
    const tMin = Math.max(0, Math.floor((beat - maxRadiusBeats) / triStep));
    const tMax = Math.ceil((beat + maxRadiusBeats) / triStep);
    for (let i = tMin; i <= tMax; i++) {
      anchors.add(roundBeat6(i * triStep));
    }
  }
  return Array.from(anchors).sort((a, b) => a - b);
}

export function quantizeMusicalNotes(
  rawNotes: RawQuantizerNoteInput[],
  options: IntelligentQuantizerOptions,
): QuantizedMusicalNote[] {
  if (!rawNotes || rawNotes.length === 0) return [];

  const bpm = clamp(Number.isFinite(options.tempoBpm) ? options.tempoBpm : 120, 20, 300);
  const secPerBeat = 60.0 / bpm;
  const { measureBeats, isCompound } = parseQuantizerTimeSignature(options.timeSignature || "4/4");
  const allowTriplets = Boolean(options.allowTriplets);
  const gridStepBeats = clamp(options.gridStepBeats ?? 0.25, 0.125, 1.0);
  const legatoGapThreshold = Math.max(0, options.legatoGapThresholdBeats ?? 0.18);
  const chordClusterSec = Math.max(0.01, options.chordClusterWindowSec ?? 0.035);

  const ordered = [...rawNotes]
    .map((n) => ({
      pitchMidi: Math.max(0, Math.min(127, Math.round(n.pitchMidi))),
      onsetSec: Math.max(0, Number(n.onsetSec) || 0),
      offsetSec: Math.max((Number(n.onsetSec) || 0) + 0.04, Number(n.offsetSec) || 0.25),
      velocity: Math.max(1, Math.min(127, Math.round(n.velocity ?? 85))),
      confidence: typeof n.confidence === "number" && Number.isFinite(n.confidence) ? n.confidence : null,
      staff: n.staff ?? 1,
      voice: (n.voice || "1").trim() || "1",
      trackIndex: n.trackIndex ?? 0,
    }))
    .sort((a, b) => a.onsetSec - b.onsetSec || a.pitchMidi - b.pitchMidi);

  // Cluster near-simultaneous chord attacks (velocity-independent!)
  const clusterGroups: Array<typeof ordered> = [];
  let cursor = 0;
  while (cursor < ordered.length) {
    const anchorT = ordered[cursor].onsetSec;
    const group = [ordered[cursor]];
    let nextIdx = cursor + 1;
    while (nextIdx < ordered.length && ordered[nextIdx].onsetSec - anchorT <= chordClusterSec) {
      group.push(ordered[nextIdx]);
      nextIdx += 1;
    }
    clusterGroups.push(group);
    cursor = nextIdx;
  }

  // Tempo-aware tolerance (~110ms ceiling, capped at 0.24 beats so intentional 16ths >=0.25 away stay intact)
  const baseMaxSnapBeats = clamp((0.11 * bpm) / 60.0, 0.16, 0.24);
  let phaseOffsetBeats = 0.0;
  let prevGroupEndSec = 0.0;

  const intermediate: QuantizedMusicalNote[] = [];

  for (const group of clusterGroups) {
    const meanOnsetSec =
      group.reduce((sum, item) => sum + item.onsetSec, 0) / Math.max(1, group.length);

    if (meanOnsetSec - prevGroupEndSec > Math.max(2.0, 2.5 * secPerBeat)) {
      phaseOffsetBeats = 0.0;
    }

    const rawBeat = meanOnsetSec / secPerBeat;
    const correctedBeat = Math.max(0, rawBeat - phaseOffsetBeats);

    const groupConfidences = group
      .map((g) => g.confidence)
      .filter((c): c is number => c !== null);
    const minConfidence =
      groupConfidences.length > 0 ? Math.min(...groupConfidences) : 1.0;
    const effectiveMaxSnap =
      minConfidence < 0.55 ? baseMaxSnapBeats * 0.65 : baseMaxSnapBeats;

    const anchors = buildGridAnchorsAround(
      correctedBeat,
      effectiveMaxSnap + 0.05,
      gridStepBeats,
      allowTriplets,
    );

    let bestAnchor = roundBeat6(Math.max(0, Math.round(correctedBeat / gridStepBeats) * gridStepBeats));
    let bestCost = Number.POSITIVE_INFINITY;
    let foundWithinTolerance = false;

    for (const anchor of anchors) {
      const dist = Math.abs(correctedBeat - anchor);
      if (dist > effectiveMaxSnap + 1e-6) continue;
      foundWithinTolerance = true;
      const strength = getMetricalStrength(anchor, measureBeats, isCompound);
      // Gravity bonus scales metrical importance so human jitter (up to ~95ms)
      // snaps to primary beats rather than unintended 16th anticipations, while
      // intentional offbeats (>=0.25 beats away) remain outside maxSnap.
      const gravityBonus = strength * 0.52;
      const cost = dist - gravityBonus;
      if (cost < bestCost - 1e-6) {
        bestCost = cost;
        bestAnchor = anchor;
      }
    }

    const snappedOnsetBeat = foundWithinTolerance
      ? bestAnchor
      : roundBeat6(Math.max(0, Math.round(correctedBeat / gridStepBeats) * gridStepBeats));

    const phaseResidual = rawBeat - phaseOffsetBeats - snappedOnsetBeat;
    if (Math.abs(phaseResidual) <= 0.22) {
      phaseOffsetBeats = clamp(phaseOffsetBeats + 0.18 * phaseResidual, -0.35, 0.35);
    }

    for (const item of group) {
      prevGroupEndSec = Math.max(prevGroupEndSec, item.offsetSec);
      const rawDurBeats = Math.max(0.05 / secPerBeat, (item.offsetSec - item.onsetSec) / secPerBeat);
      const { durationBeats, isTriplet } = normalizeCanonicalDuration(rawDurBeats, allowTriplets);
      const onsetSec = Number((snappedOnsetBeat * secPerBeat).toFixed(4));
      const offsetSec = Number(((snappedOnsetBeat + durationBeats) * secPerBeat).toFixed(4));
      const tieSegments = splitNoteAcrossBarlines(snappedOnsetBeat, durationBeats, measureBeats);
      intermediate.push({
        pitchMidi: item.pitchMidi,
        velocity: item.velocity,
        confidence: item.confidence,
        staff: item.staff,
        voice: item.voice,
        trackIndex: item.trackIndex,
        rawOnsetSec: Number(item.onsetSec.toFixed(4)),
        rawOffsetSec: Number(item.offsetSec.toFixed(4)),
        onsetBeat: snappedOnsetBeat,
        durationBeats,
        onsetSec,
        offsetSec,
        measureIndex: tieSegments[0]?.measureIndex ?? 0,
        beatInMeasure: tieSegments[0]?.beatInMeasure ?? 0,
        isTriplet,
        tieSegments,
      });
    }
  }

  // Legato gap healing per (staff, voice) without bridging across voices or large rests
  if (legatoGapThreshold > 0 && intermediate.length > 1) {
    const byLane = new Map<string, QuantizedMusicalNote[]>();
    for (const n of intermediate) {
      const key = `${n.staff}:${n.voice}`;
      const list = byLane.get(key) ?? [];
      list.push(n);
      byLane.set(key, list);
    }

    for (const laneNotes of byLane.values()) {
      laneNotes.sort((a, b) => a.onsetBeat - b.onsetBeat || a.pitchMidi - b.pitchMidi);
      // Group simultaneous chord notes in this lane by onsetBeat
      const onsetSlots: QuantizedMusicalNote[][] = [];
      for (const n of laneNotes) {
        const lastSlot = onsetSlots[onsetSlots.length - 1];
        if (lastSlot && Math.abs(lastSlot[0].onsetBeat - n.onsetBeat) < 1e-4) {
          lastSlot.push(n);
        } else {
          onsetSlots.push([n]);
        }
      }

      for (let i = 0; i < onsetSlots.length - 1; i++) {
        const curSlot = onsetSlots[i];
        const nextOnset = onsetSlots[i + 1][0].onsetBeat;
        for (const n of curSlot) {
          const curEnd = roundBeat6(n.onsetBeat + n.durationBeats);
          const rawEndBeat = n.rawOffsetSec / secPerBeat;
          const gap = roundBeat6(nextOnset - curEnd);
          const rawGap = roundBeat6(nextOnset - rawEndBeat);
          const shouldHeal =
            (gap > 1e-5 && gap <= legatoGapThreshold + 1e-6) ||
            (gap > 1e-5 &&
              gap <= legatoGapThreshold + 0.08 &&
              rawGap > -1e-4 &&
              rawGap <= legatoGapThreshold + 1e-6);
          if (shouldHeal) {
            const nextDur = roundBeat6(nextOnset - n.onsetBeat);
            n.durationBeats = nextDur;
            n.offsetSec = Number(((n.onsetBeat + nextDur) * secPerBeat).toFixed(4));
            n.tieSegments = splitNoteAcrossBarlines(n.onsetBeat, nextDur, measureBeats);
          }
        }
      }
    }
  }

  intermediate.sort(
    (a, b) => a.onsetBeat - b.onsetBeat || a.staff - b.staff || a.pitchMidi - b.pitchMidi,
  );
  return intermediate;
}
