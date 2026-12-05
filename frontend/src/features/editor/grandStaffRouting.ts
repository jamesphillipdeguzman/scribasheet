export const DEFAULT_GRAND_STAFF_SPLIT_MIDI = 60; // C4 / Middle C

export const GRAND_STAFF_SPLIT_PRESETS: ReadonlyArray<{
  midi: number;
  label: string;
}> = [
  { midi: 53, label: "F3 (MIDI 53)" },
  { midi: 55, label: "G3 (MIDI 55)" },
  { midi: 60, label: "C4 / Middle C (MIDI 60)" },
  { midi: 64, label: "E4 (MIDI 64)" },
];

const SPLIT_STORAGE_KEY = "scribasheet_grand_staff_split_midi";

export type GrandStaffClefLayout = "grand" | "treble" | "bass";

export interface GrandStaffRoutingOptions {
  clefMode?: GrandStaffClefLayout;
  lockRecordingToSelectedStaff?: boolean;
  activeInputStaff?: 1 | 2;
  splitPointMidi?: number;
}

export function clampGrandStaffSplitMidi(rawMidi?: number | null): number {
  if (typeof rawMidi !== "number" || !Number.isFinite(rawMidi)) {
    return DEFAULT_GRAND_STAFF_SPLIT_MIDI;
  }
  return Math.max(21, Math.min(108, Math.round(rawMidi)));
}

export function formatGrandStaffSplitLabel(splitPointMidi: number): string {
  const clamped = clampGrandStaffSplitMidi(splitPointMidi);
  const preset = GRAND_STAFF_SPLIT_PRESETS.find((p) => p.midi === clamped);
  if (preset) return preset.label;
  return `MIDI ${clamped}`;
}

export function loadGrandStaffSplitMidi(): number {
  if (typeof window === "undefined" || typeof window.localStorage?.getItem !== "function") {
    return DEFAULT_GRAND_STAFF_SPLIT_MIDI;
  }
  try {
    const raw = window.localStorage.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return DEFAULT_GRAND_STAFF_SPLIT_MIDI;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed)
      ? clampGrandStaffSplitMidi(parsed)
      : DEFAULT_GRAND_STAFF_SPLIT_MIDI;
  } catch {
    return DEFAULT_GRAND_STAFF_SPLIT_MIDI;
  }
}

export function saveGrandStaffSplitMidi(splitPointMidi: number): void {
  if (typeof window === "undefined" || typeof window.localStorage?.setItem !== "function") {
    return;
  }
  try {
    window.localStorage.setItem(
      SPLIT_STORAGE_KEY,
      String(clampGrandStaffSplitMidi(splitPointMidi)),
    );
  } catch {
    // Ignore storage errors in private/sandboxed environments
  }
}

export function isGrandStaffAutoSplitActive(options: GrandStaffRoutingOptions): boolean {
  return options.clefMode === "grand" && !options.lockRecordingToSelectedStaff;
}

/**
 * Authoritative Grand Staff pitch-to-staff routing rule:
 * - Single-staff "bass": always Staff 2 (Bass)
 * - Single-staff "treble": always Staff 1 (Treble)
 * - Unlocked Grand Staff: MIDI < splitPointMidi -> Staff 2 (Bass), MIDI >= splitPointMidi -> Staff 1 (Treble)
 * - Locked Grand Staff: always activeInputStaff (1 or 2)
 */
export function resolveGrandStaffForPitch(
  pitchMidi: number,
  options: GrandStaffRoutingOptions,
): 1 | 2 {
  if (options.clefMode === "bass") return 2;
  if (options.clefMode === "treble") return 1;
  if (isGrandStaffAutoSplitActive(options)) {
    const splitPoint = clampGrandStaffSplitMidi(options.splitPointMidi);
    return pitchMidi >= splitPoint ? 1 : 2;
  }
  return options.activeInputStaff === 2 ? 2 : 1;
}
