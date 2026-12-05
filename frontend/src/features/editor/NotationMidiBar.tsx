import { Circle, Keyboard, Mic, MicOff, Piano, Radio, Square, Timer, Volume2, VolumeX } from "lucide-react";
import { spellMidiPitch } from "@/lib/keySignature";
import { clampTempoBpm, MAX_TEMPO_BPM, MIN_TEMPO_BPM } from "@/features/editor/autoDurationUtils";
import { type SnapGridMode } from "@/features/editor/midiRecordingUtils";
import {
  type NotationMidiController,
  useNotationMidiController,
  type UseNotationMidiControllerArgs,
} from "@/features/editor/useNotationMidiController";

export function NotationMicStatusStrip({ controller }: { controller: NotationMidiController }) {
  const {
    micActive,
    micError,
    dismissMicError,
    micStatus,
    micAcceptedLabel,
    micFrame,
    keyFifths,
    micDevices,
    selectedMicDeviceId,
    setSelectedMicDeviceId,
    startMicInput,
    micConfidenceThreshold,
    setMicConfidenceThreshold,
    stopMicInput,
    midiStatusNote,
    webMidi,
    isRecording,
    countingIn,
    recordingHud,
    tempoBpm,
  } = controller;

  if (!micActive && !micError && !isRecording && !midiStatusNote && !webMidi.errorMessage) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1">
      {isRecording && (
        <div
          data-testid="live-recording-hud"
          className="w-full flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-300/80 bg-red-50/80 px-2.5 py-1.5 text-[11px] text-red-950 dark:border-red-500/35 dark:bg-red-500/10 dark:text-red-100"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 font-bold tracking-wide">
              <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" />
              {countingIn ? "COUNT-IN" : "RECORDING"}
            </span>
            <span
              data-testid="recording-hud-active-notes"
              className="font-mono font-semibold text-stone-900 dark:text-white"
            >
              {recordingHud.activePitches.length > 0
                ? recordingHud.activePitches
                    .map((p) => spellMidiPitch(p, keyFifths).label)
                    .join("  ")
                : recordingHud.recentNotes.length > 0
                  ? recordingHud.recentNotes.map((n) => n.label).join("  ")
                  : "Waiting for MIDI notes..."}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span data-testid="recording-hud-position">
              m.{recordingHud.currentMeasure} • beat {recordingHud.currentBeat}
            </span>
            <span>{Math.round(tempoBpm)} BPM</span>
            <span>{recordingHud.elapsedSec.toFixed(1)}s</span>
          </div>
        </div>
      )}
      {(micActive || micError) && (
        <div
          data-testid="notation-mic-panel"
          className="w-full flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-300/70 bg-sky-50/70 px-2.5 py-1.5 text-[11px] text-sky-950 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-100"
        >
          {micError ? (
            <div className="flex w-full items-center justify-between gap-2">
              <span data-testid="notation-mic-error" className="font-medium text-red-700 dark:text-red-300">
                {micError}
              </span>
              <button
                type="button"
                onClick={dismissMicError}
                className="h-6 rounded border border-stone-300 bg-white px-2 text-[10px] font-medium text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4]"
              >
                Dismiss
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      micStatus === "listening"
                        ? "bg-emerald-500 animate-pulse"
                        : "bg-amber-400 animate-pulse"
                    }`}
                  />
                  {micAcceptedLabel
                    ? `Note Accepted (${micAcceptedLabel})`
                    : micFrame?.state === "stabilizing"
                      ? "Stabilizing..."
                      : micStatus === "requesting"
                        ? "Requesting Mic..."
                        : "Listening (Violin G3–E7 · Treble)"}
                </span>

                <span
                  data-testid="notation-mic-detected-pitch"
                  className="rounded border border-sky-300/80 bg-white/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-stone-900 dark:border-sky-500/30 dark:bg-[#181825] dark:text-sky-100"
                >
                  {micFrame?.detectedMidi !== null && micFrame?.detectedMidi !== undefined
                    ? `${spellMidiPitch(micFrame.detectedMidi, keyFifths).label}${
                        micFrame.detectedHz ? ` · ${micFrame.detectedHz.toFixed(1)} Hz` : ""
                      }`
                    : "—"}
                </span>

                <span className="text-[10px] text-sky-900/80 dark:text-sky-200/80">
                  Conf {Math.round((micFrame?.confidence ?? 0) * 100)}%
                </span>

                <span
                  aria-label="Microphone signal level"
                  className="inline-flex h-2 w-14 overflow-hidden rounded-full bg-stone-200 dark:bg-[#27273A]"
                >
                  <span
                    className="h-full bg-emerald-500 transition-all duration-75"
                    style={{
                      width: `${Math.min(100, Math.round((micFrame?.rms ?? 0) * 450))}%`,
                    }}
                  />
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {micDevices.length > 0 && (
                  <select
                    data-testid="notation-mic-device-select"
                    aria-label="Audio input device"
                    value={selectedMicDeviceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedMicDeviceId(nextId);
                      if (micActive) {
                        void startMicInput(nextId);
                      }
                    }}
                    className="h-6 max-w-[170px] rounded border border-stone-300 bg-white px-1.5 text-[11px] text-stone-800 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                  >
                    <option value="">Default Microphone</option>
                    {micDevices.map((dev) => (
                      <option key={dev.deviceId} value={dev.deviceId}>
                        {dev.label}
                      </option>
                    ))}
                  </select>
                )}

                <label className="inline-flex items-center gap-1 text-[10px] text-sky-900/80 dark:text-sky-200/80">
                  Sensitivity
                  <select
                    aria-label="Pitch detection sensitivity"
                    value={String(micConfidenceThreshold)}
                    onChange={(e) => {
                      const nextVal = Number.parseFloat(e.target.value);
                      if (Number.isFinite(nextVal)) {
                        setMicConfidenceThreshold(nextVal);
                      }
                    }}
                    className="h-6 rounded border border-stone-300 bg-white px-1 text-[11px] text-stone-800 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
                  >
                    <option value="0.7">Sensitive (70%)</option>
                    <option value="0.8">Balanced (80%)</option>
                    <option value="0.88">Strict (88%)</option>
                  </select>
                </label>

                <button
                  type="button"
                  data-testid="notation-mic-stop-btn"
                  onClick={() => stopMicInput(false)}
                  className="h-6 rounded border border-red-400/60 bg-red-50 px-2 text-[10px] font-semibold text-red-800 hover:bg-red-100 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-200"
                >
                  Stop Mic
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {(midiStatusNote || webMidi.errorMessage) && (
        <div className="w-full text-[11px] text-violet-800 dark:text-violet-300">
          {webMidi.errorMessage || midiStatusNote}
        </div>
      )}
    </div>
  );
}

export function NotationMidiBar(props: UseNotationMidiControllerArgs) {
  const controller = useNotationMidiController(props);
  const {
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
    clefMode,
    bpmDraft,
    setBpmDraft,
    tempoBpm,
    commitBpmDraft,
    stepBpmDraft,
    handleTapTempo,
    metronomeSettings,
    hasMetronomeControls,
    toggleStandaloneMetronome,
    micActive,
    startMicInput,
    stopMicInput,
  } = controller;

  return (
    <div
      data-testid="notation-midi-bar"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-xs dark:border-[#27273A] dark:bg-[#11111B]"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {webMidi.status === "connected" ? (
          <>
            <span
              data-testid="notation-midi-connected-pill"
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/50 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-300"
            >
              <Keyboard className="h-3.5 w-3.5" />
              {activeDeviceName || "MIDI Connected"}
            </span>
            <button
              type="button"
              onClick={disconnectMidi}
              className="h-7 rounded-md border border-stone-300 bg-white px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
            >
              Disconnect MIDI
            </button>
          </>
        ) : (
          <button
            type="button"
            data-testid="notation-connect-midi-btn"
            onClick={() => void webMidi.connect()}
            disabled={!webMidi.isSupported}
            title={
              webMidi.isSupported
                ? "Connect external MIDI keyboard (Web MIDI)"
                : "Web MIDI is unavailable in this browser"
            }
            className="inline-flex items-center gap-1.5 h-7 rounded-md border border-violet-400/50 bg-violet-50 px-2.5 text-[11px] font-semibold text-violet-900 hover:bg-violet-100 disabled:opacity-50 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-200 dark:hover:bg-violet-500/25"
          >
            <Piano className="h-3.5 w-3.5" />
            Connect MIDI
          </button>
        )}

        <button
          type="button"
          data-testid="notation-mic-input-btn"
          aria-pressed={micActive}
          title={
            micActive
              ? "Stop Live Mic / Violin Input"
              : "Use acoustic microphone for live Violin-to-Staff input (G3–E7, Treble)"
          }
          onClick={() => {
            if (micActive) {
              stopMicInput(false);
            } else {
              void startMicInput();
            }
          }}
          className={`inline-flex items-center gap-1.5 h-7 rounded-md border px-2.5 text-[11px] font-semibold transition-colors ${
            micActive
              ? "border-emerald-500 bg-emerald-600 text-white hover:bg-emerald-700 dark:border-emerald-400 dark:bg-emerald-600"
              : "border-sky-400/50 bg-sky-50 text-sky-900 hover:bg-sky-100 dark:border-sky-500/40 dark:bg-sky-500/15 dark:text-sky-200 dark:hover:bg-sky-500/25"
          }`}
        >
          {micActive ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          {micActive ? "Stop Mic" : "Mic / Violin Input"}
        </button>

        <button
          type="button"
          aria-pressed={monitorEnabled}
          onClick={toggleMonitor}
          className={`inline-flex items-center gap-1 h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
            monitorEnabled
              ? "border-emerald-400/50 bg-emerald-50 text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
              : "border-stone-300 bg-white text-stone-600 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#A1A1AA]"
          }`}
        >
          {monitorEnabled ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
          Monitor
        </button>

        <button
          type="button"
          data-testid="notation-step-input-btn"
          aria-pressed={stepInputEnabled}
          onClick={toggleStepInput}
          className={`inline-flex items-center gap-1 h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
            stepInputEnabled
              ? "border-violet-500 bg-violet-600 text-white dark:bg-violet-500 dark:border-violet-400"
              : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4]"
          }`}
        >
          Step Input: {stepInputEnabled ? "ON" : "OFF"}
        </button>

        <button
          type="button"
          data-testid="notation-auto-duration-btn"
          aria-label="Auto Duration"
          aria-pressed={effectiveAutoDuration}
          title="Measure MIDI key hold duration from noteOn to chord release using current BPM & Grid"
          onClick={toggleAutoDuration}
          className={`inline-flex items-center gap-1 h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
            effectiveAutoDuration
              ? "border-emerald-500 bg-emerald-600 text-white dark:bg-emerald-500 dark:border-emerald-400"
              : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4]"
          }`}
        >
          <Timer className="h-3 w-3" />
          Auto Duration
        </button>

        {isRecording ? (
          <button
            type="button"
            data-testid="notation-stop-record-btn"
            onClick={() => stopRecordingInternal(true)}
            className="inline-flex items-center gap-1 h-7 rounded-md border border-red-500 bg-red-600 px-2.5 text-[11px] font-semibold text-white hover:bg-red-700"
          >
            <Square className="h-3 w-3 fill-current" />
            {countingIn ? "Cancel Count-In" : "Stop & Apply"}
          </button>
        ) : (
          <button
            type="button"
            data-testid="notation-record-midi-btn"
            onClick={startLiveRecording}
            className="inline-flex items-center gap-1 h-7 rounded-md border border-rose-400/60 bg-rose-50 px-2.5 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200 dark:hover:bg-rose-500/25"
          >
            <Circle className="h-2.5 w-2.5 fill-current" />
            Record MIDI
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {clefMode === "grand" && (
          <select
            aria-label="Step input target staff"
            value={targetStaff}
            onChange={(e) => setTargetStaff(e.target.value === "2" ? 2 : 1)}
            className="h-7 rounded-md border border-stone-300 bg-white px-2 text-[11px] text-stone-800 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
          >
            <option value={1}>Staff 1 (Treble)</option>
            <option value={2}>Staff 2 (Bass)</option>
          </select>
        )}

        <label className="inline-flex items-center gap-1 text-[11px] text-stone-700 dark:text-[#A1A1AA]">
          Grid
          <select
            aria-label="Quantize grid"
            value={snapMode}
            onChange={(e) => setSnapMode(e.target.value as SnapGridMode)}
            className="h-7 rounded-md border border-stone-300 bg-white px-1.5 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
          >
            <option value="1/16">1/16</option>
            <option value="1/8">1/8</option>
            <option value="off">Free</option>
          </select>
        </label>

        <button
          type="button"
          data-testid="notation-auto-slurs-ties-btn"
          aria-label="Toggle automatic slurs and ties for MIDI recording"
          aria-pressed={autoSlursTies}
          title="When enabled, MIDI recording splits sustained notes across barlines with ties and adds slurs to legato melodic phrases"
          onClick={toggleAutoSlursTies}
          className={`inline-flex items-center gap-1 h-7 rounded-md border px-2 text-[11px] font-medium transition-colors ${
            autoSlursTies
              ? "border-violet-400/60 bg-violet-50 text-violet-900 dark:border-violet-500/40 dark:bg-violet-500/20 dark:text-violet-200"
              : "border-stone-300 bg-white text-stone-600 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#A1A1AA]"
          }`}
        >
          Auto Slurs/Ties: {autoSlursTies ? "ON" : "OFF"}
        </button>

        <label className="inline-flex items-center gap-1 text-[11px] text-stone-700 dark:text-[#A1A1AA]">
          BPM
          <input
            type="number"
            data-testid="notation-bpm-input"
            aria-label="Notation tempo BPM"
            min={MIN_TEMPO_BPM}
            max={MAX_TEMPO_BPM}
            value={bpmDraft}
            onChange={(e) => setBpmDraft(e.target.value)}
            onBlur={commitBpmDraft}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitBpmDraft();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setBpmDraft(String(clampTempoBpm(tempoBpm)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                stepBpmDraft(e.shiftKey ? 5 : 1);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                stepBpmDraft(e.shiftKey ? -5 : -1);
              }
            }}
            onWheel={(e) => {
              if (document.activeElement === e.currentTarget) {
                e.preventDefault();
                stepBpmDraft(e.deltaY < 0 ? 1 : -1);
              }
            }}
            className="h-7 w-14 rounded-md border border-stone-300 bg-white px-1.5 text-[11px] text-stone-900 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#F5F3FF]"
          />
        </label>

        <button
          type="button"
          data-testid="notation-tap-tempo-btn"
          aria-label="Tap tempo"
          title="Tap repeatedly to set tempo (20–300 BPM)"
          onClick={handleTapTempo}
          className="inline-flex items-center h-7 rounded-md border border-stone-300 bg-white px-2 text-[11px] font-medium text-stone-700 hover:bg-stone-100 active:bg-violet-100 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#C4C4D4] dark:hover:text-white"
        >
          Tap
        </button>

        {hasMetronomeControls && metronomeSettings && (
          <>
            <button
              type="button"
              aria-pressed={metronomeSettings.enabled}
              onClick={toggleStandaloneMetronome}
              className={`inline-flex items-center gap-1 h-7 rounded-md border px-2 text-[11px] font-medium ${
                metronomeSettings.enabled
                  ? "border-amber-400 bg-amber-100 text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200"
                  : "border-stone-300 bg-white text-stone-700 dark:border-[#27273A] dark:bg-[#181825] dark:text-[#A1A1AA]"
              }`}
            >
              <Radio className="h-3 w-3" />
              Metronome
            </button>
            <label className="inline-flex items-center gap-1 text-[11px] text-stone-700 dark:text-[#A1A1AA]">
              <input
                type="checkbox"
                checked={countInEnabled}
                onChange={(e) => setCountInEnabled(e.target.checked)}
              />
              Count-in
            </label>
          </>
        )}
      </div>

      <NotationMicStatusStrip controller={controller} />
    </div>
  );
}
