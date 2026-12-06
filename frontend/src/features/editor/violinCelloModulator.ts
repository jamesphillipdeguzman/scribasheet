import type { KeyMode } from "@/lib/keySignature";

export type StringModulatorPresetId =
  | "violin_natural"
  | "viola"
  | "cello"
  | "double_bass"
  | "violin_cello_octave"
  | "duet_3rd_below"
  | "duet_6th_below"
  | "duet_5th_below";

export type StringModulatorCategory = "solo" | "duet";
export type DiatonicIntervalKind = "none" | "third_below" | "sixth_below";

export interface StringBodyEqProfile {
  lowFreq: number;
  lowGainDb: number;
  midFreq: number;
  midGainDb: number;
  midQ: number;
  lowPassHz: number;
}

export interface StringModulatorPreset {
  id: StringModulatorPresetId;
  label: string;
  shortLabel: string;
  category: StringModulatorCategory;
  baseSemitones: number;
  diatonicKind: DiatonicIntervalKind;
  eq: StringBodyEqProfile;
}

export const STRING_MODULATOR_PRESETS: readonly StringModulatorPreset[] = [
  {
    id: "violin_natural",
    label: "Violin (Natural)",
    shortLabel: "Violin (0 st)",
    category: "solo",
    baseSemitones: 0,
    diatonicKind: "none",
    eq: { lowFreq: 250, lowGainDb: 0, midFreq: 2000, midGainDb: 0, midQ: 1.0, lowPassHz: 18000 },
  },
  {
    id: "viola",
    label: "Viola (-5th)",
    shortLabel: "Viola (-7 st)",
    category: "solo",
    baseSemitones: -7,
    diatonicKind: "none",
    eq: { lowFreq: 260, lowGainDb: 3.5, midFreq: 2000, midGainDb: -2.5, midQ: 1.2, lowPassHz: 6500 },
  },
  {
    id: "cello",
    label: "Cello (-1 Oct)",
    shortLabel: "Cello (-12 st)",
    category: "solo",
    baseSemitones: -12,
    diatonicKind: "none",
    eq: { lowFreq: 160, lowGainDb: 4.5, midFreq: 1500, midGainDb: -3.5, midQ: 1.1, lowPassHz: 4800 },
  },
  {
    id: "double_bass",
    label: "Double Bass (-2 Oct)",
    shortLabel: "Bass (-24 st)",
    category: "solo",
    baseSemitones: -24,
    diatonicKind: "none",
    eq: { lowFreq: 95, lowGainDb: 5.5, midFreq: 1200, midGainDb: -4.0, midQ: 1.1, lowPassHz: 2800 },
  },
  {
    id: "violin_cello_octave",
    label: "Violin + Cello Octave",
    shortLabel: "Duet: Octave",
    category: "duet",
    baseSemitones: -12,
    diatonicKind: "none",
    eq: { lowFreq: 160, lowGainDb: 4.5, midFreq: 1500, midGainDb: -3.5, midQ: 1.1, lowPassHz: 4800 },
  },
  {
    id: "duet_3rd_below",
    label: "String Duet: 3rd Below",
    shortLabel: "Duet: 3rd Below",
    category: "duet",
    baseSemitones: -4,
    diatonicKind: "third_below",
    eq: { lowFreq: 260, lowGainDb: 3.2, midFreq: 2000, midGainDb: -2.2, midQ: 1.2, lowPassHz: 6500 },
  },
  {
    id: "duet_6th_below",
    label: "String Duet: 6th Below",
    shortLabel: "Duet: 6th Below",
    category: "duet",
    baseSemitones: -9,
    diatonicKind: "sixth_below",
    eq: { lowFreq: 200, lowGainDb: 3.8, midFreq: 1700, midGainDb: -3.0, midQ: 1.1, lowPassHz: 5400 },
  },
  {
    id: "duet_5th_below",
    label: "String Duet: 5th Below (Organum / Folk)",
    shortLabel: "Duet: 5th Below",
    category: "duet",
    baseSemitones: -7,
    diatonicKind: "none",
    eq: { lowFreq: 260, lowGainDb: 3.5, midFreq: 2000, midGainDb: -2.5, midQ: 1.2, lowPassHz: 6500 },
  },
];

export interface StringModulatorSettings {
  presetId: StringModulatorPresetId;
  harmonyBlend: number; // 0.0 (100% Dry Violin) .. 1.0 (100% Companion); default 0.45
}

export const DEFAULT_STRING_MODULATOR_SETTINGS: StringModulatorSettings = {
  presetId: "violin_natural",
  harmonyBlend: 0.45,
};

const MODULATOR_STORAGE_KEY = "scribasheet_string_modulator_settings";

export function getStringModulatorPreset(presetId: StringModulatorPresetId): StringModulatorPreset {
  return (
    STRING_MODULATOR_PRESETS.find((p) => p.id === presetId) ??
    STRING_MODULATOR_PRESETS[0]
  );
}

export function loadStringModulatorSettings(): StringModulatorSettings {
  if (typeof window === "undefined" || typeof window.localStorage?.getItem !== "function") {
    return { ...DEFAULT_STRING_MODULATOR_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(MODULATOR_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STRING_MODULATOR_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<StringModulatorSettings>;
    const validPreset = STRING_MODULATOR_PRESETS.some((p) => p.id === parsed.presetId)
      ? (parsed.presetId as StringModulatorPresetId)
      : DEFAULT_STRING_MODULATOR_SETTINGS.presetId;
    const blend =
      typeof parsed.harmonyBlend === "number" && Number.isFinite(parsed.harmonyBlend)
        ? Math.max(0, Math.min(1, parsed.harmonyBlend))
        : DEFAULT_STRING_MODULATOR_SETTINGS.harmonyBlend;
    return { presetId: validPreset, harmonyBlend: blend };
  } catch {
    return { ...DEFAULT_STRING_MODULATOR_SETTINGS };
  }
}

export function saveStringModulatorSettings(settings: StringModulatorSettings): void {
  if (typeof window === "undefined" || typeof window.localStorage?.setItem !== "function") {
    return;
  }
  try {
    window.localStorage.setItem(
      MODULATOR_STORAGE_KEY,
      JSON.stringify({
        presetId: settings.presetId,
        harmonyBlend: Math.max(0, Math.min(1, settings.harmonyBlend)),
      }),
    );
  } catch {
    // Ignore storage errors
  }
}

const MAJOR_INTERVALS = [0, 2, 4, 5, 7, 9, 11] as const;
const MINOR_INTERVALS = [0, 2, 3, 5, 7, 8, 10] as const;

/**
 * Compute the diatonic semitone offset (-3/-4 for 3rd below, -8/-9 for 6th below)
 * snapped to the score's active key signature (<fifths> and mode).
 */
export function resolveDiatonicHarmonySemitones(
  detectedMidi: number | null,
  fifths: number,
  keyMode: KeyMode = "major",
  kind: DiatonicIntervalKind = "third_below",
  confidence = 1.0,
): number {
  if (kind === "none") return 0;
  const fallback = kind === "third_below" ? -4 : -9;
  if (detectedMidi === null || !Number.isFinite(detectedMidi) || confidence < 0.55) {
    return fallback;
  }

  const safeFifths = Math.max(-7, Math.min(7, Math.round(fifths || 0)));
  const majorTonicPc = ((safeFifths * 7) % 12 + 12) % 12;
  const tonicPc = keyMode === "minor" ? (majorTonicPc + 9) % 12 : majorTonicPc;
  const intervals = keyMode === "minor" ? MINOR_INTERVALS : MAJOR_INTERVALS;
  const scalePcs = intervals.map((iv) => (tonicPc + iv) % 12);

  const pc = ((Math.round(detectedMidi) % 12) + 12) % 12;
  const degreeIdx = scalePcs.indexOf(pc);
  if (degreeIdx < 0) {
    return fallback;
  }

  const stepsDown = kind === "third_below" ? 2 : 5;
  const targetDegreeIdx = (degreeIdx - stepsDown + 7) % 7;
  const targetPc = scalePcs[targetDegreeIdx];
  const dist = ((pc - targetPc) % 12 + 12) % 12;

  if (kind === "third_below" && (dist === 3 || dist === 4)) {
    return -dist;
  }
  if (kind === "sixth_below" && (dist === 8 || dist === 9)) {
    return -dist;
  }
  return fallback;
}

/**
 * Resolve the MIDI pitch(es) to record/insert into the sheet music when
 * Mic / Violin Input captures a note under the active modulator preset.
 */
export function getCapturedPitchesForModulator(
  playedMidi: number,
  presetId: StringModulatorPresetId,
  fifths = 0,
  keyMode: KeyMode = "major",
): number[] {
  const clampMidi = (m: number) => Math.max(0, Math.min(127, Math.round(m)));
  const preset = getStringModulatorPreset(presetId);

  if (preset.category === "solo") {
    return [clampMidi(playedMidi + preset.baseSemitones)];
  }

  const companionShift =
    preset.diatonicKind !== "none"
      ? resolveDiatonicHarmonySemitones(playedMidi, fifths, keyMode, preset.diatonicKind, 1.0)
      : preset.baseSemitones;
  const companionMidi = clampMidi(playedMidi + companionShift);
  const dryMidi = clampMidi(playedMidi);
  return companionMidi === dryMidi ? [dryMidi] : [dryMidi, companionMidi];
}

const GRANULAR_WORKLET_CODE = `
class DualTapPitchShifterProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "semitones", defaultValue: 0, minValue: -24, maxValue: 24, automationRate: "k-rate" }];
  }
  constructor() {
    super();
    this.bufSize = 8192;
    this.buffer = new Float32Array(this.bufSize);
    this.writeIdx = 0;
    this.phase = 0;
    this.grainSize = 2048;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    if (!output) return true;
    const semi = parameters.semitones[0] || 0;
    const ratio = Math.pow(2, semi / 12);
    const phaseInc = (1 - ratio) / this.grainSize;

    for (let i = 0; i < output.length; i++) {
      const sample = input ? input[i] : 0;
      this.buffer[this.writeIdx] = sample;

      if (Math.abs(semi) < 0.01) {
        output[i] = sample;
      } else {
        const p1 = this.phase;
        const p2 = (this.phase + 0.5) % 1.0;
        const d1 = p1 * this.grainSize;
        const d2 = p2 * this.grainSize;
        const idx1 = (this.writeIdx - d1 + this.bufSize) % this.bufSize;
        const idx2 = (this.writeIdx - d2 + this.bufSize) % this.bufSize;
        const i1a = Math.floor(idx1) % this.bufSize;
        const i1b = (i1a + 1) % this.bufSize;
        const f1 = idx1 - Math.floor(idx1);
        const s1 = this.buffer[i1a] * (1 - f1) + this.buffer[i1b] * f1;

        const i2a = Math.floor(idx2) % this.bufSize;
        const i2b = (i2a + 1) % this.bufSize;
        const f2 = idx2 - Math.floor(idx2);
        const s2 = this.buffer[i2a] * (1 - f2) + this.buffer[i2b] * f2;

        const w1 = 0.5 * (1 - Math.cos(2 * Math.PI * p1));
        const w2 = 0.5 * (1 - Math.cos(2 * Math.PI * p2));
        output[i] = s1 * w1 + s2 * w2;

        this.phase = (this.phase + phaseInc + 1.0) % 1.0;
      }
      this.writeIdx = (this.writeIdx + 1) % this.bufSize;
    }
    return true;
  }
}
registerProcessor("scriba-dual-tap-pitch-shifter", DualTapPitchShifterProcessor);
`;

export interface ViolinStringModulatorHandle {
  input: GainNode;
  output: GainNode;
  getState: () => {
    presetId: StringModulatorPresetId;
    harmonyBlend: number;
    activeSemitones: number;
    dryGain: number;
    wetGain: number;
    eqProfile: StringBodyEqProfile;
    usingWorklet: boolean;
  };
  applyPreset: (presetId: StringModulatorPresetId, harmonyBlend?: number) => void;
  updateDetectedPitch: (
    detectedMidi: number | null,
    confidence: number,
    fifths: number,
    keyMode?: KeyMode,
  ) => void;
  dispose: () => void;
}

export function createViolinStringModulator(audioCtx: AudioContext): ViolinStringModulatorHandle {
  const input = audioCtx.createGain();
  const dryGain = audioCtx.createGain();
  const wetPreGain = audioCtx.createGain();
  const wetGain = audioCtx.createGain();
  const output = audioCtx.createGain();

  const lowFilter = audioCtx.createBiquadFilter();
  lowFilter.type = "peaking";
  lowFilter.Q.value = 0.9;

  const midFilter = audioCtx.createBiquadFilter();
  midFilter.type = "peaking";
  midFilter.Q.value = 1.1;

  const lowPassFilter = audioCtx.createBiquadFilter();
  lowPassFilter.type = "lowpass";
  lowPassFilter.Q.value = 0.7;

  const limiter =
    typeof audioCtx.createDynamicsCompressor === "function"
      ? audioCtx.createDynamicsCompressor()
      : null;
  if (limiter) {
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.08;
  }

  // Dry path
  input.connect(dryGain);
  if (limiter) {
    dryGain.connect(limiter);
    limiter.connect(output);
  } else {
    dryGain.connect(output);
  }

  // Wet pitch + EQ chain (AudioWorklet upgraded asynchronously if supported; immediate pass-through fallback)
  input.connect(wetPreGain);
  wetPreGain.connect(lowFilter);
  lowFilter.connect(midFilter);
  midFilter.connect(lowPassFilter);
  lowPassFilter.connect(wetGain);
  if (limiter) {
    wetGain.connect(limiter);
  } else {
    wetGain.connect(output);
  }

  let workletNode: AudioWorkletNode | null = null;
  let workletBlobUrl: string | null = null;
  let disposed = false;

  let currentPreset = getStringModulatorPreset("violin_natural");
  let currentBlend = DEFAULT_STRING_MODULATOR_SETTINGS.harmonyBlend;
  let activeSemitones = 0;
  let currentDry = 1.0;
  let currentWet = 0.0;

  const smoothSetParam = (param: AudioParam | undefined, value: number) => {
    if (!param) return;
    const now = audioCtx.currentTime || 0;
    if (typeof param.setTargetAtTime === "function") {
      param.setTargetAtTime(value, now, 0.02);
    } else {
      param.value = value;
    }
  };

  const syncWorkletSemitones = (semis: number) => {
    activeSemitones = semis;
    const param = workletNode?.parameters?.get("semitones");
    if (param) {
      smoothSetParam(param, semis);
    }
  };

  const applyPreset = (presetId: StringModulatorPresetId, harmonyBlend?: number) => {
    currentPreset = getStringModulatorPreset(presetId);
    if (typeof harmonyBlend === "number" && Number.isFinite(harmonyBlend)) {
      currentBlend = Math.max(0, Math.min(1, harmonyBlend));
    }

    if (currentPreset.id === "violin_natural") {
      currentDry = 1.0;
      currentWet = 0.0;
    } else if (currentPreset.category === "solo") {
      currentDry = 0.0;
      currentWet = 1.0;
    } else {
      currentDry = Number((1 - currentBlend).toFixed(3));
      currentWet = Number(currentBlend.toFixed(3));
    }

    smoothSetParam(dryGain.gain, currentDry);
    smoothSetParam(wetGain.gain, currentWet);

    const eq = currentPreset.eq;
    smoothSetParam(lowFilter.frequency, eq.lowFreq);
    smoothSetParam(lowFilter.gain, eq.lowGainDb);
    smoothSetParam(midFilter.frequency, eq.midFreq);
    smoothSetParam(midFilter.gain, eq.midGainDb);
    smoothSetParam(midFilter.Q, eq.midQ);
    smoothSetParam(lowPassFilter.frequency, eq.lowPassHz);

    syncWorkletSemitones(currentPreset.baseSemitones);
  };

  const updateDetectedPitch = (
    detectedMidi: number | null,
    confidence: number,
    fifths: number,
    keyMode: KeyMode = "major",
  ) => {
    if (currentPreset.diatonicKind === "none") return;
    const nextSemi = resolveDiatonicHarmonySemitones(
      detectedMidi,
      fifths,
      keyMode,
      currentPreset.diatonicKind,
      confidence,
    );
    if (nextSemi !== activeSemitones) {
      syncWorkletSemitones(nextSemi);
    }
  };

  // Initialize default bypass state synchronously
  applyPreset("violin_natural", DEFAULT_STRING_MODULATOR_SETTINGS.harmonyBlend);

  // Attempt non-blocking AudioWorklet attachment in real browser contexts
  if (
    typeof AudioWorkletNode !== "undefined" &&
    audioCtx.audioWorklet &&
    typeof audioCtx.audioWorklet.addModule === "function" &&
    typeof Blob !== "undefined" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function"
  ) {
    try {
      const blob = new Blob([GRANULAR_WORKLET_CODE], { type: "application/javascript" });
      workletBlobUrl = URL.createObjectURL(blob);
      void audioCtx.audioWorklet
        .addModule(workletBlobUrl)
        .then(() => {
          if (disposed) return;
          const node = new AudioWorkletNode(audioCtx, "scriba-dual-tap-pitch-shifter");
          workletNode = node;
          try {
            wetPreGain.disconnect(lowFilter);
          } catch {
            // Ignore
          }
          wetPreGain.connect(node);
          node.connect(lowFilter);
          syncWorkletSemitones(activeSemitones);
        })
        .catch(() => {
          // Keep clean fallback pass-through chain
        });
    } catch {
      // Keep clean fallback pass-through chain
    }
  }

  return {
    input,
    output,
    getState: () => ({
      presetId: currentPreset.id,
      harmonyBlend: currentBlend,
      activeSemitones,
      dryGain: currentDry,
      wetGain: currentWet,
      eqProfile: { ...currentPreset.eq },
      usingWorklet: workletNode !== null,
    }),
    applyPreset,
    updateDetectedPitch,
    dispose: () => {
      disposed = true;
      if (workletBlobUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        try {
          URL.revokeObjectURL(workletBlobUrl);
        } catch {
          // Ignore
        }
        workletBlobUrl = null;
      }
      for (const node of [input, dryGain, wetPreGain, workletNode, lowFilter, midFilter, lowPassFilter, wetGain, limiter, output]) {
        if (!node) continue;
        try {
          node.disconnect();
        } catch {
          // Ignore
        }
      }
      workletNode = null;
    },
  };
}
