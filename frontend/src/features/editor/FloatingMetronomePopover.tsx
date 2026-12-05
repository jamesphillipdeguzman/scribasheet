import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { Radio, Volume2, X } from "lucide-react";
import {
  clampTempoBpm,
  createTapTempoTracker,
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  parseTempoInput,
} from "@/features/editor/autoDurationUtils";
import { isCompoundMeter, parseTimeSignature, type MetronomeSettings } from "@/features/editor/metronome";
import { ITALIAN_TEMPO_MARKINGS } from "@/features/editor/musicXmlEditor";

export interface FloatingMetronomePopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement>;
  tempoBpm: number;
  activeExpression: string | null;
  onApplyTempo: (nextBpm: number, options?: { expression?: string | null }) => void;
  metronomeSettings: MetronomeSettings;
  onChangeMetronomeSettings: (next: MetronomeSettings) => void;
  onToggleMetronome: () => void;
  timeSignature?: string;
  onApplyTimeSignature?: (nextTimeSig: string) => void;
}

const POPOVER_TIME_SIGNATURE_PRESETS = ["4/4", "3/4", "2/4", "6/8", "9/8", "12/8", "5/4", "7/8"] as const;
const CUSTOM_BEAT_TYPES = [2, 4, 8, 16] as const;

const REQUIRED_TAPS_FOR_COMMIT = 4;

export function formatTapFeedbackMessage(tapCount: number, bpm: number | null): string {
  if (tapCount <= 0) return "Tap 4 times or press T";
  if (tapCount < REQUIRED_TAPS_FOR_COMMIT) {
    const remaining = REQUIRED_TAPS_FOR_COMMIT - tapCount;
    return `Tap ${remaining} more ${remaining === 1 ? "time" : "times"}...`;
  }
  return bpm !== null ? `${bpm} BPM` : "Tap 4 times or press T";
}

export function FloatingMetronomePopover({
  open,
  onClose,
  anchorRef,
  tempoBpm,
  activeExpression,
  onApplyTempo,
  metronomeSettings,
  onChangeMetronomeSettings,
  onToggleMetronome,
  timeSignature = "4/4",
  onApplyTimeSignature,
}: FloatingMetronomePopoverProps) {
  const dialogId = useId();
  const selectId = useId();
  const timeSigSelectId = useId();
  const volumeId = useId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const tapTrackerRef = useRef(
    createTapTempoTracker({ maxTaps: 7, resetGapMs: 2500, minIntervalMs: 150 }),
  );
  const tapResetTimerRef = useRef<number | null>(null);

  const clampedTempo = clampTempoBpm(tempoBpm, 120);
  const [bpmDraft, setBpmDraft] = useState<string>(() => String(clampedTempo));
  const [tapFeedback, setTapFeedback] = useState<string>("Tap 4 times or press T");
  const [tapPulse, setTapPulse] = useState<boolean>(false);

  const parsedSig = parseTimeSignature(timeSignature);
  const normalizedTimeSig = `${parsedSig.beatsPerBar}/${parsedSig.beatUnit}`;
  const isPresetSig = (POPOVER_TIME_SIGNATURE_PRESETS as readonly string[]).includes(normalizedTimeSig);
  const [customMeterOpen, setCustomMeterOpen] = useState<boolean>(() => !isPresetSig);
  const [customBeatsDraft, setCustomBeatsDraft] = useState<string>(() => String(parsedSig.beatsPerBar));
  const [customBeatType, setCustomBeatType] = useState<number>(() =>
    (CUSTOM_BEAT_TYPES as readonly number[]).includes(parsedSig.beatUnit) ? parsedSig.beatUnit : 4,
  );

  useEffect(() => {
    setCustomBeatsDraft(String(parsedSig.beatsPerBar));
    setCustomBeatType(
      (CUSTOM_BEAT_TYPES as readonly number[]).includes(parsedSig.beatUnit) ? parsedSig.beatUnit : 4,
    );
    if (!isPresetSig) {
      setCustomMeterOpen(true);
    }
  }, [normalizedTimeSig, parsedSig.beatsPerBar, parsedSig.beatUnit, isPresetSig]);

  useEffect(() => {
    setBpmDraft(String(clampedTempo));
  }, [clampedTempo]);

  useEffect(() => {
    if (!open) {
      tapTrackerRef.current.reset();
      setTapFeedback("Tap 4 times or press T");
      if (tapResetTimerRef.current !== null) {
        window.clearTimeout(tapResetTimerRef.current);
        tapResetTimerRef.current = null;
      }
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (tapResetTimerRef.current !== null) {
        window.clearTimeout(tapResetTimerRef.current);
        tapResetTimerRef.current = null;
      }
    };
  }, []);

  const handleTap = useCallback(() => {
    const res = tapTrackerRef.current.tap(performance.now());
    setTapPulse(true);
    window.setTimeout(() => setTapPulse(false), 110);

    if (tapResetTimerRef.current !== null) {
      window.clearTimeout(tapResetTimerRef.current);
    }
    tapResetTimerRef.current = window.setTimeout(() => {
      tapTrackerRef.current.reset();
      setTapFeedback("Tap 4 times or press T");
      tapResetTimerRef.current = null;
    }, 2600);

    if (res.tapCount >= REQUIRED_TAPS_FOR_COMMIT && res.bpm !== null) {
      setTapFeedback(`${res.bpm} BPM`);
      setBpmDraft(String(res.bpm));
      onApplyTempo(res.bpm);
    } else {
      setTapFeedback(formatTapFeedbackMessage(res.tapCount, res.bpm));
    }
  }, [onApplyTempo]);

  // Close on outside click (preserving metronome playback state)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, onClose, anchorRef]);

  // Keyboard shortcuts while popover is open: T -> Tap Tempo, Escape -> close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        Boolean(target?.isContentEditable);

      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      if (isEditable) return;
      if ((e.key === "t" || e.key === "T") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleTap();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose, handleTap]);

  const commitBpmInput = useCallback(() => {
    const parsed = parseTempoInput(bpmDraft);
    if (parsed === null) {
      setBpmDraft(String(clampedTempo));
      return;
    }
    setBpmDraft(String(parsed));
    onApplyTempo(parsed);
  }, [bpmDraft, clampedTempo, onApplyTempo]);

  const stepBpm = useCallback(
    (delta: number) => {
      const next = clampTempoBpm(clampedTempo + delta, clampedTempo);
      setBpmDraft(String(next));
      onApplyTempo(next);
    },
    [clampedTempo, onApplyTempo],
  );

  if (!open) return null;

  const isEnabled = Boolean(metronomeSettings.enabled);
  const countInEnabled = metronomeSettings.countInBars === 1;
  const volumePercent = Math.round(Math.max(0, Math.min(1, metronomeSettings.volume)) * 100);

  return (
    <div
      ref={popoverRef}
      id={dialogId}
      role="dialog"
      aria-label="Metronome & Tempo"
      data-testid="floating-metronome-popover"
      className="absolute right-0 top-full mt-2 z-50 w-[340px] sm:w-[360px] max-w-[calc(100vw-2rem)] box-border overflow-x-hidden rounded-xl border border-stone-200 bg-white p-4 shadow-2xl space-y-3.5 text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#F5F3FF]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-stone-200 pb-2.5 dark:border-[#27273A]">
        <div className="flex items-center gap-2 min-w-0">
          <Radio
            className="h-4 w-4 shrink-0 text-violet-600 dark:text-[#A78BFA]"
            aria-hidden="true"
          />
          <span className="text-sm font-semibold whitespace-nowrap truncate">
            Metronome &amp; Tempo
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1 whitespace-nowrap shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              isEnabled
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300"
                : "bg-stone-100 text-stone-600 dark:bg-[#181825] dark:text-[#A1A1AA]"
            }`}
          >
            {isEnabled ? `On • ${timeSignature}` : "Off"}
          </span>
          <button
            type="button"
            aria-label="Close metronome"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-[#A1A1AA] dark:hover:bg-white/10 dark:hover:text-white"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Prominent Metronome ON/OFF Switch */}
      <div className="flex items-center justify-between gap-3 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 dark:border-[#27273A] dark:bg-[#09090F]">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-stone-900 dark:text-[#F5F3FF]">
            Audible Metronome
          </div>
          <div className="text-[11px] text-stone-500 dark:text-[#A1A1AA]">
            {isEnabled ? "Click active during practice & playback" : "Muted — click to enable"}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-label="Metronome ON/OFF"
          data-testid="metronome-power-switch"
          onClick={onToggleMetronome}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
            isEnabled
              ? "border-violet-500 bg-violet-600"
              : "border-stone-300 bg-stone-300 dark:border-[#27273A] dark:bg-[#181825]"
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
              isEnabled ? "translate-x-6" : "translate-x-1"
            }`}
          />
        </button>
      </div>

      {/* Interactive Tap Tempo */}
      <div className="space-y-1.5">
        <button
          type="button"
          data-testid="metronome-tap-tempo-btn"
          onClick={handleTap}
          className={`w-full rounded-xl border px-3 py-3 text-center transition-all select-none ${
            tapPulse
              ? "scale-[0.98] border-violet-500 bg-violet-600 text-white shadow-inner"
              : "border-violet-300 bg-violet-50 text-violet-900 hover:bg-violet-100 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-100 dark:hover:bg-violet-500/25"
          }`}
        >
          <div className="text-sm font-bold tracking-wide">Tap Tempo</div>
          <div
            data-testid="metronome-tap-feedback"
            className="mt-0.5 font-mono text-[11px] opacity-90"
          >
            {tapFeedback}
          </div>
        </button>
      </div>

      {/* BPM Stepper, Numeric Input & Smooth Slider */}
      <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 space-y-2.5 dark:border-[#27273A] dark:bg-[#09090F]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-stone-600 dark:text-[#A1A1AA]">
            Tempo (BPM)
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Decrease BPM"
              data-testid="metronome-bpm-dec"
              disabled={clampedTempo <= MIN_TEMPO_BPM}
              onClick={() => stepBpm(-1)}
              className="h-7 w-7 shrink-0 rounded border border-stone-300 bg-white text-sm font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-40 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF] dark:hover:bg-white/10"
            >
              −
            </button>
            <input
              type="number"
              aria-label="Metronome BPM"
              data-testid="metronome-bpm-input"
              min={MIN_TEMPO_BPM}
              max={MAX_TEMPO_BPM}
              value={bpmDraft}
              onChange={(e) => setBpmDraft(e.target.value)}
              onBlur={commitBpmInput}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitBpmInput();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setBpmDraft(String(clampedTempo));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  stepBpm(e.shiftKey ? 5 : 1);
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  stepBpm(e.shiftKey ? -5 : -1);
                }
              }}
              className="h-7 w-16 rounded border border-stone-300 bg-white px-2 text-center font-mono text-xs font-semibold text-stone-900 focus:border-violet-500 focus:outline-none dark:border-[#27273A] dark:bg-[#11111B] dark:text-[#F5F3FF]"
            />
            <button
              type="button"
              aria-label="Increase BPM"
              data-testid="metronome-bpm-inc"
              disabled={clampedTempo >= MAX_TEMPO_BPM}
              onClick={() => stepBpm(1)}
              className="h-7 w-7 shrink-0 rounded border border-stone-300 bg-white text-sm font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-40 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF] dark:hover:bg-white/10"
            >
              +
            </button>
          </div>
        </div>
        <input
          type="range"
          aria-label="Tempo BPM slider"
          data-testid="metronome-bpm-slider"
          min={MIN_TEMPO_BPM}
          max={MAX_TEMPO_BPM}
          step={1}
          value={clampedTempo}
          onChange={(e) => {
            const next = clampTempoBpm(Number(e.target.value), clampedTempo);
            setBpmDraft(String(next));
            onApplyTempo(next);
          }}
          className="w-full accent-violet-600 cursor-pointer"
        />
      </div>

      {/* Italian Tempo Marking Selector */}
      <div className="space-y-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={selectId}
            className="block text-[11px] font-medium text-stone-600 dark:text-[#A1A1AA]"
          >
            Italian Tempo Marking
          </label>
          {activeExpression && (
            <button
              type="button"
              data-testid="metronome-clear-expression"
              onClick={() => onApplyTempo(clampedTempo, { expression: null })}
              className="text-[10px] font-medium text-violet-700 hover:underline dark:text-violet-300"
            >
              Clear label
            </button>
          )}
        </div>
        <select
          id={selectId}
          aria-label="Italian tempo marking"
          data-testid="metronome-italian-select"
          value={activeExpression ?? ""}
          onChange={(e) => {
            const label = e.target.value;
            if (!label) {
              onApplyTempo(clampedTempo, { expression: null });
              return;
            }
            const found = ITALIAN_TEMPO_MARKINGS.find((m) => m.label === label);
            if (found) {
              setBpmDraft(String(found.defaultBpm));
              onApplyTempo(found.defaultBpm, { expression: found.label });
            }
          }}
          className="w-full min-w-0 max-w-full box-border h-8 rounded-lg border border-stone-300 bg-white px-2.5 text-xs text-stone-900 focus:border-violet-500 focus:outline-none dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#F5F3FF]"
        >
          <option value="">
            {activeExpression ? activeExpression : "None (numeric tempo only)"}
          </option>
          {ITALIAN_TEMPO_MARKINGS.map((m) => (
            <option key={m.label} value={m.label}>
              {m.label} ({m.defaultBpm} BPM)
            </option>
          ))}
        </select>
      </div>

      {/* Time Signature Selector */}
      <div className="space-y-1.5 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={timeSigSelectId}
            className="block text-[11px] font-medium text-stone-600 dark:text-[#A1A1AA]"
          >
            Time Signature
          </label>
          {isCompoundMeter(parsedSig.beatsPerBar, parsedSig.beatUnit) && (
            <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-medium text-violet-800 dark:bg-violet-500/20 dark:text-violet-300">
              Compound (3-beat)
            </span>
          )}
        </div>
        <select
          id={timeSigSelectId}
          aria-label="Metronome time signature"
          data-testid="metronome-time-signature-select"
          disabled={!onApplyTimeSignature}
          value={customMeterOpen || !isPresetSig ? "custom" : normalizedTimeSig}
          onChange={(e) => {
            const val = e.target.value;
            if (val === "custom") {
              setCustomMeterOpen(true);
              return;
            }
            setCustomMeterOpen(false);
            onApplyTimeSignature?.(val);
          }}
          className="w-full min-w-0 max-w-full box-border h-8 rounded-lg border border-stone-300 bg-white px-2.5 text-xs text-stone-900 focus:border-violet-500 focus:outline-none disabled:opacity-60 dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#F5F3FF]"
        >
          {POPOVER_TIME_SIGNATURE_PRESETS.map((ts) => (
            <option key={ts} value={ts}>
              {ts}
            </option>
          ))}
          <option value="custom">
            {!isPresetSig ? `Custom (${normalizedTimeSig})` : "Custom..."}
          </option>
        </select>
        {customMeterOpen && onApplyTimeSignature && (
          <div className="flex items-center gap-1.5 pt-0.5">
            <input
              type="number"
              aria-label="Custom numerator beats"
              data-testid="metronome-custom-beats"
              min={1}
              max={16}
              value={customBeatsDraft}
              onChange={(e) => setCustomBeatsDraft(e.target.value)}
              className="h-7 w-14 rounded border border-stone-300 bg-white px-2 text-center font-mono text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#F5F3FF]"
            />
            <span className="text-xs font-semibold text-stone-500 dark:text-[#A1A1AA]">/</span>
            <select
              aria-label="Custom denominator beat unit"
              data-testid="metronome-custom-beattype"
              value={customBeatType}
              onChange={(e) => setCustomBeatType(Number(e.target.value))}
              className="h-7 w-16 rounded border border-stone-300 bg-white px-1.5 font-mono text-xs text-stone-900 dark:border-[#27273A] dark:bg-[#09090F] dark:text-[#F5F3FF]"
            >
              {CUSTOM_BEAT_TYPES.map((bt) => (
                <option key={bt} value={bt}>
                  {bt}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="metronome-custom-ts-apply"
              onClick={() => {
                const parsedBeats = Number.parseInt(customBeatsDraft, 10);
                const beats = Number.isFinite(parsedBeats)
                  ? Math.max(1, Math.min(16, parsedBeats))
                  : parsedSig.beatsPerBar;
                setCustomBeatsDraft(String(beats));
                onApplyTimeSignature(`${beats}/${customBeatType}`);
              }}
              className="h-7 flex-1 rounded border border-violet-500 bg-violet-600 px-2 text-[11px] font-medium text-white hover:bg-violet-500"
            >
              Apply
            </button>
          </div>
        )}
      </div>

      {/* Metronome Options: Count-in & Click Volume */}
      <div className="space-y-2.5 rounded-xl border border-stone-200 bg-stone-50 p-3 dark:border-[#27273A] dark:bg-[#09090F]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-stone-700 dark:text-[#E4E4F0]">
            Count-in (1 bar)
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={countInEnabled}
            aria-label="Count-in (1 bar)"
            data-testid="metronome-countin-toggle"
            onClick={() =>
              onChangeMetronomeSettings({
                ...metronomeSettings,
                countInBars: countInEnabled ? 0 : 1,
              })
            }
            className={`inline-flex items-center rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
              countInEnabled
                ? "border-violet-500 bg-violet-600 text-white"
                : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#A1A1AA]"
            }`}
          >
            {countInEnabled ? "1 Bar On" : "Off"}
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-stone-600 dark:text-[#A1A1AA]">
            <label htmlFor={volumeId} className="inline-flex items-center gap-1.5 font-medium">
              <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              Click Volume
            </label>
            <span className="font-mono font-semibold text-stone-900 dark:text-[#F5F3FF]">
              {volumePercent}%
            </span>
          </div>
          <input
            id={volumeId}
            type="range"
            aria-label="Metronome click volume"
            data-testid="metronome-volume-slider"
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            onChange={(e) => {
              const vol = Math.max(0, Math.min(1, Number(e.target.value) / 100));
              onChangeMetronomeSettings({
                ...metronomeSettings,
                volume: vol,
              });
            }}
            className="w-full accent-violet-600 cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
