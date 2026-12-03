import { type XmlNoteTarget } from "@/features/editor/musicXmlEditor";
import {
  wholeNotesToTimeSec,
  type MusicXmlTimeline,
} from "@/features/editor/musicXmlTimeline";
import {
  extractCanonicalXmlMeasures,
  findMeasureRectAtPoint,
  type MeasureBoundingRect,
} from "@/features/editor/osmdCoordinateUtils";

export interface AlphaTabCursorSnapshot {
  wholeNote: number;
  sec: number;
  left: number;
  top: number;
  height: number;
  systemIndex: number;
}

export interface AlphaTabNoteHitbox {
  target: XmlNoteTarget;
  left: number;
  top: number;
  width: number;
  height: number;
  noteId: string;
  isRest: boolean;
}

interface AlphaTabBoundsLike {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface AlphaTabNoteLike {
  realValue?: number;
  id?: number;
}

interface AlphaTabNoteBoundsLike {
  note?: AlphaTabNoteLike;
  noteHeadBounds?: AlphaTabBoundsLike;
}

interface AlphaTabBeatLike {
  index?: number;
  isRest?: boolean;
  absolutePlaybackStart?: number;
  playbackStart?: number;
  voice?: {
    index?: number;
    bar?: {
      index?: number;
      masterBar?: { index?: number };
      staff?: {
        index?: number;
        track?: { index?: number };
      };
    };
  };
}

interface AlphaTabBeatBoundsLike {
  beat?: AlphaTabBeatLike;
  visualBounds?: AlphaTabBoundsLike;
  realBounds?: AlphaTabBoundsLike;
  onNotesX?: number;
  notes?: AlphaTabNoteBoundsLike[];
}

interface AlphaTabBarBoundsLike {
  beats?: AlphaTabBeatBoundsLike[];
}

interface AlphaTabMasterBarBoundsLike {
  index?: number;
  visualBounds?: AlphaTabBoundsLike;
  realBounds?: AlphaTabBoundsLike;
  lineAlignedBounds?: AlphaTabBoundsLike;
  bars?: AlphaTabBarBoundsLike[];
}

interface AlphaTabBoundsLookupLike {
  staffSystems?: Array<{
    visualBounds?: AlphaTabBoundsLike;
    realBounds?: AlphaTabBoundsLike;
    bars?: AlphaTabMasterBarBoundsLike[];
  }>;
}

interface AlphaTabApiLike {
  boundsLookup?: AlphaTabBoundsLookupLike | null;
  renderer?: {
    boundsLookup?: AlphaTabBoundsLookupLike | null;
  } | null;
}

const ALPHATAB_TICKS_PER_WHOLE = 960 * 4;

export function extractAlphaTabGeometry(
  api: unknown,
  surfaceEl: HTMLElement | null,
  xmlStr: string | null | undefined,
  timeline: MusicXmlTimeline | null = null,
): {
  noteHitboxes: AlphaTabNoteHitbox[];
  measureRects: MeasureBoundingRect[];
  cursorSnapshots: AlphaTabCursorSnapshot[];
} {
  const atApi = (api ?? {}) as AlphaTabApiLike;
  const lookup = atApi.boundsLookup ?? atApi.renderer?.boundsLookup;
  if (!lookup || !Array.isArray(lookup.staffSystems)) {
    return { noteHitboxes: [], measureRects: [], cursorSnapshots: [] };
  }

  // Compute optional scale/offset if rendered SVG width differs from surface CSS layout
  let scaleX = 1;
  let scaleY = 1;
  let offsetX = 0;
  let offsetY = 0;
  if (surfaceEl) {
    const surfaceRect =
      typeof surfaceEl.getBoundingClientRect === "function"
        ? surfaceEl.getBoundingClientRect()
        : null;
    const firstSvg = surfaceEl.querySelector("svg") as SVGElement | null;
    const svgRect =
      firstSvg && typeof firstSvg.getBoundingClientRect === "function"
        ? firstSvg.getBoundingClientRect()
        : null;
    const vbAttr = firstSvg?.getAttribute("viewBox");
    if (surfaceRect && svgRect && vbAttr && svgRect.width > 0 && svgRect.height > 0) {
      const parts = vbAttr
        .trim()
        .split(/[\s,]+/)
        .map((p) => Number.parseFloat(p));
      if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
        // AlphaTab BoundsLookup coordinates are already in rendered pixel units unless CSS scaled
        const attrW = Number.parseFloat(firstSvg?.getAttribute("width") || "");
        const attrH = Number.parseFloat(firstSvg?.getAttribute("height") || "");
        if (Number.isFinite(attrW) && attrW > 0) {
          scaleX = svgRect.width / attrW;
        }
        if (Number.isFinite(attrH) && attrH > 0) {
          scaleY = svgRect.height / attrH;
        }
        offsetX = svgRect.left - surfaceRect.left;
        offsetY = svgRect.top - surfaceRect.top;
      }
    }
  }

  const xmlMeasures = extractCanonicalXmlMeasures(xmlStr);
  const noteHitboxes: AlphaTabNoteHitbox[] = [];
  const measureBoundsAcc = new Map<
    number,
    {
      measureNumber: number;
      measureIndex: number;
      displayNumber: string;
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
    }
  >();

  const rawCursorSnapshots: AlphaTabCursorSnapshot[] = [];

  for (let sysIdx = 0; sysIdx < lookup.staffSystems.length; sysIdx++) {
    const sys = lookup.staffSystems[sysIdx];
    const sysBars = sys?.bars ?? [];
    let sysMinY = Infinity;
    let sysMaxY = -Infinity;
    const sysBox = sys?.visualBounds ?? sys?.realBounds;
    if (sysBox && Number.isFinite(sysBox.y) && sysBox.h > 0) {
      sysMinY = offsetY + sysBox.y * scaleY;
      sysMaxY = sysMinY + sysBox.h * scaleY;
    }
    for (const mb of sysBars) {
      const box = mb.lineAlignedBounds ?? mb.realBounds ?? mb.visualBounds;
      if (box && Number.isFinite(box.y) && box.h > 0) {
        const t = offsetY + box.y * scaleY;
        const b = t + box.h * scaleY;
        sysMinY = Math.min(sysMinY, t);
        sysMaxY = Math.max(sysMaxY, b);
      }
    }
    const sysTop = Number.isFinite(sysMinY) ? sysMinY : 0;
    const sysHeight = Number.isFinite(sysMinY) && Number.isFinite(sysMaxY)
      ? Math.max(24, sysMaxY - sysMinY)
      : 80;

    for (const mb of sysBars) {
      const mIdx = typeof mb?.index === "number" ? mb.index : 0;
      const xmlInfo = xmlMeasures[mIdx];
      const measureNumber = xmlInfo?.measureNumber ?? mIdx + 1;
      const displayNumber = xmlInfo?.displayNumber ?? String(measureNumber);

      const box = mb.lineAlignedBounds ?? mb.realBounds ?? mb.visualBounds;
      let barLeft = 0;
      let barRight = 0;
      if (box && Number.isFinite(box.x) && Number.isFinite(box.y) && box.w > 0 && box.h > 0) {
        const left = offsetX + box.x * scaleX;
        const top = offsetY + box.y * scaleY;
        const right = left + box.w * scaleX;
        const bottom = top + box.h * scaleY;
        barLeft = left;
        barRight = right;
        const prev = measureBoundsAcc.get(mIdx);
        if (prev) {
          prev.minX = Math.min(prev.minX, left);
          prev.minY = Math.min(prev.minY, top);
          prev.maxX = Math.max(prev.maxX, right);
          prev.maxY = Math.max(prev.maxY, bottom);
        } else {
          measureBoundsAcc.set(mIdx, {
            measureNumber,
            measureIndex: mIdx,
            displayNumber,
            minX: left,
            minY: top,
            maxX: right,
            maxY: bottom,
          });
        }
      }

      const timelineSeg = timeline?.segments.find((s) => s.measureNumber === measureNumber) ?? timeline?.segments[mIdx];
      const measureBeatBuckets = new Map<
        number,
        {
          wholeNote: number;
          sec: number;
          candidates: Array<{ x: number; isRest: boolean; hasOnNotesX: boolean }>;
        }
      >();

      for (const barBounds of mb.bars ?? []) {
        for (const beatBounds of barBounds.beats ?? []) {
          const beat = beatBounds.beat;
          if (!beat) continue;
          const partIndex = beat.voice?.bar?.staff?.track?.index ?? 0;
          const staffNumber = (beat.voice?.bar?.staff?.index ?? 0) + 1;
          const voiceIdx = (beat.voice?.index ?? 0) + 1;
          const rawStart =
            typeof beat.absolutePlaybackStart === "number" && Number.isFinite(beat.absolutePlaybackStart)
              ? beat.absolutePlaybackStart
              : (timelineSeg ? timelineSeg.wholeNoteStart * ALPHATAB_TICKS_PER_WHOLE : 0) +
                (typeof beat.playbackStart === "number" && Number.isFinite(beat.playbackStart)
                  ? beat.playbackStart
                  : 0);
          const onsetWhole = Math.max(0, rawStart / ALPHATAB_TICKS_PER_WHOLE);
          const beatBox = beatBounds.visualBounds ?? beatBounds.realBounds;
          const hasOnNotesX =
            typeof beatBounds.onNotesX === "number" && Number.isFinite(beatBounds.onNotesX);
          const rawBeatX = hasOnNotesX
            ? (beatBounds.onNotesX as number)
            : beatBox && Number.isFinite(beatBox.x)
              ? beatBox.x
              : NaN;
          if (Number.isFinite(rawBeatX)) {
            const tickKey = Math.round(onsetWhole * ALPHATAB_TICKS_PER_WHOLE);
            const snapSec = timeline ? wholeNotesToTimeSec(timeline, onsetWhole) : onsetWhole * 2;
            const bucket = measureBeatBuckets.get(tickKey);
            const cand = {
              x: offsetX + rawBeatX * scaleX,
              isRest: Boolean(beat.isRest),
              hasOnNotesX,
            };
            if (bucket) {
              bucket.candidates.push(cand);
            } else {
              measureBeatBuckets.set(tickKey, {
                wholeNote: onsetWhole,
                sec: snapSec,
                candidates: [cand],
              });
            }
          }

          const noteList = beatBounds.notes ?? [];
          if (beat.isRest || noteList.length === 0) {
            const bBox = beatBounds.visualBounds ?? beatBounds.realBounds;
            if (bBox && bBox.w > 0 && bBox.h > 0) {
              const noteId = `at:p${partIndex}:m${measureNumber}:s${staffNumber}:v${voiceIdx}:o${Math.round(onsetWhole * 1000)}:rest`;
              noteHitboxes.push({
                target: {
                  partIndex,
                  measureNumber,
                  onsetWhole,
                  pitchMidi: null,
                  staffNumber,
                  voice: String(voiceIdx),
                  noteId,
                },
                left: offsetX + bBox.x * scaleX,
                top: offsetY + bBox.y * scaleY,
                width: Math.max(8, bBox.w * scaleX),
                height: Math.max(8, bBox.h * scaleY),
                noteId,
                isRest: true,
              });
            }
            continue;
          }

          noteList.forEach((nb, idxInBeat) => {
            const pitchMidi =
              typeof nb.note?.realValue === "number" && Number.isFinite(nb.note.realValue)
                ? nb.note.realValue
                : null;
            const headBox = nb.noteHeadBounds ?? beatBounds.visualBounds ?? beatBounds.realBounds;
            if (!headBox || headBox.w <= 0 || headBox.h <= 0) return;
            const noteId = `at:p${partIndex}:m${measureNumber}:s${staffNumber}:v${voiceIdx}:o${Math.round(onsetWhole * 1000)}:n${idxInBeat}:p${pitchMidi ?? "rest"}`;
            noteHitboxes.push({
              target: {
                partIndex,
                measureNumber,
                onsetWhole,
                pitchMidi,
                staffNumber,
                voice: String(voiceIdx),
                noteId,
              },
              left: offsetX + headBox.x * scaleX,
              top: offsetY + headBox.y * scaleY,
              width: Math.max(6, headBox.w * scaleX),
              height: Math.max(6, headBox.h * scaleY),
              noteId,
              isRest: pitchMidi === null,
            });
          });
        }
      }

      const sortedBuckets = Array.from(measureBeatBuckets.entries()).sort((a, b) => a[0] - b[0]);
      let prevMeasureX = barLeft > 0 ? barLeft : -Infinity;

      for (const [, bucket] of sortedBuckets) {
        const pitched = bucket.candidates.filter((c) => !c.isRest);
        const pool = pitched.length > 0 ? pitched : bucket.candidates;
        const withOnNotesX = pool.filter((c) => c.hasOnNotesX);
        const preferred = withOnNotesX.length > 0 ? withOnNotesX : pool;
        const xs = preferred.map((c) => c.x).sort((a, b) => a - b);
        const mid = Math.floor(xs.length / 2);
        let resolvedX =
          xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;

        // Enforce chronological non-decreasing X strictly within the same measure (never across systems)
        if (resolvedX < prevMeasureX) {
          resolvedX = prevMeasureX;
        } else {
          prevMeasureX = resolvedX;
        }

        rawCursorSnapshots.push({
          wholeNote: bucket.wholeNote,
          sec: bucket.sec,
          left: resolvedX,
          top: sysTop,
          height: sysHeight,
          systemIndex: sysIdx,
        });
      }

      if (timelineSeg && barRight > barLeft) {
        if (sortedBuckets.length === 0) {
          rawCursorSnapshots.push({
            wholeNote: timelineSeg.wholeNoteStart,
            sec: timelineSeg.secStart,
            left: barLeft,
            top: sysTop,
            height: sysHeight,
            systemIndex: sysIdx,
          });
        }
        rawCursorSnapshots.push({
          wholeNote: Math.max(timelineSeg.wholeNoteStart, timelineSeg.wholeNoteEnd - 1e-4),
          sec: Math.max(timelineSeg.secStart, timelineSeg.secEnd - 1e-4),
          left: Math.max(prevMeasureX, barRight),
          top: sysTop,
          height: sysHeight,
          systemIndex: sysIdx,
        });
      }
    }
  }

  // Sort chronologically by musical onset (wholeNote) and deduplicate same-onset/same-system entries
  rawCursorSnapshots.sort((a, b) => a.wholeNote - b.wholeNote || a.systemIndex - b.systemIndex || a.left - b.left);
  const cursorSnapshots: AlphaTabCursorSnapshot[] = [];
  for (const snap of rawCursorSnapshots) {
    const prev = cursorSnapshots[cursorSnapshots.length - 1];
    if (prev && Math.abs(prev.wholeNote - snap.wholeNote) < 1e-4 && prev.systemIndex === snap.systemIndex) {
      continue;
    }
    cursorSnapshots.push(snap);
  }

  const measureRects: MeasureBoundingRect[] = Array.from(measureBoundsAcc.values())
    .sort((a, b) => a.measureIndex - b.measureIndex)
    .map((b) => ({
      measureNumber: b.measureNumber,
      measureIndex: b.measureIndex,
      displayNumber: b.displayNumber,
      left: b.minX,
      top: b.minY,
      width: Math.max(12, b.maxX - b.minX),
      height: Math.max(24, b.maxY - b.minY),
    }));

  // Prevent system overlap on measure overlays
  const sortedByTop = [...measureRects].sort((a, b) => a.top - b.top || a.left - b.left);
  for (let i = 0; i < sortedByTop.length; i++) {
    const upper = sortedByTop[i];
    for (let j = i + 1; j < sortedByTop.length; j++) {
      const lower = sortedByTop[j];
      if (lower.top <= upper.top + 8) continue;
      if (upper.left < lower.left + lower.width && upper.left + upper.width > lower.left) {
        if (upper.top + upper.height > lower.top - 2) {
          upper.height = Math.max(16, lower.top - 2 - upper.top);
        }
        break;
      }
    }
  }

  return { noteHitboxes, measureRects, cursorSnapshots };
}

export function findAlphaTabNoteAtPoint(
  hitboxes: AlphaTabNoteHitbox[],
  x: number,
  y: number,
): AlphaTabNoteHitbox | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || hitboxes.length === 0) return null;

  const findBest = (pad: number): AlphaTabNoteHitbox | null => {
    let best: { hb: AlphaTabNoteHitbox; distSq: number } | null = null;
    for (const hb of hitboxes) {
      if (
        x >= hb.left - pad &&
        x <= hb.left + hb.width + pad &&
        y >= hb.top - pad &&
        y <= hb.top + hb.height + pad
      ) {
        const cx = hb.left + hb.width / 2;
        const cy = hb.top + hb.height / 2;
        const distSq = (x - cx) ** 2 + (y - cy) ** 2;
        if (!best || distSq < best.distSq) {
          best = { hb, distSq };
        }
      }
    }
    return best?.hb ?? null;
  };

  return findBest(0) ?? findBest(6);
}

export { findMeasureRectAtPoint };
