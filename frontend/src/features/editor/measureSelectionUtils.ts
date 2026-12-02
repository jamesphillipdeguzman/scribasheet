export interface SimpleMeasureRect {
  measureNumber: number;
  measureIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SimpleBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes the contiguous slice of measures in score order between `anchor` and `target` (inclusive).
 */
export function computeContiguousMeasureRange(
  orderedMeasures: number[],
  anchor: number,
  target: number,
): number[] {
  if (orderedMeasures.length === 0) return [];
  const aIdx = orderedMeasures.indexOf(anchor);
  const tIdx = orderedMeasures.indexOf(target);
  if (aIdx < 0 && tIdx < 0) return [];
  if (aIdx < 0) return [orderedMeasures[tIdx]];
  if (tIdx < 0) return [orderedMeasures[aIdx]];
  const start = Math.min(aIdx, tIdx);
  const end = Math.max(aIdx, tIdx);
  return orderedMeasures.slice(start, end + 1);
}

/**
 * Toggles a measure in/out of the current selection while preserving canonical score order.
 */
export function toggleMeasureInSelection(
  orderedMeasures: number[],
  current: number[],
  measureNumber: number,
): number[] {
  if (!orderedMeasures.includes(measureNumber)) return current;
  const nextSet = new Set(current);
  if (nextSet.has(measureNumber)) {
    nextSet.delete(measureNumber);
  } else {
    nextSet.add(measureNumber);
  }
  return orderedMeasures.filter((m) => nextSet.has(m));
}

/**
 * Sorts/normalizes a set of measure numbers according to canonical score order.
 */
export function normalizeMeasureSelectionOrder(
  orderedMeasures: number[],
  measures: Iterable<number>,
): number[] {
  const set = new Set(measures);
  return orderedMeasures.filter((m) => set.has(m));
}

/**
 * Formats measure numbers into compact ranges, e.g. [2, 3, 4] -> "2–4", [1, 3, 5] -> "1, 3, 5".
 */
export function formatMeasureRanges(measures: number[]): string {
  if (measures.length === 0) return "";
  const sorted = Array.from(new Set(measures)).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const val = sorted[i];
    if (val === end + 1) {
      end = val;
    } else {
      ranges.push(start === end ? String(start) : `${start}–${end}`);
      start = val;
      end = val;
    }
  }
  ranges.push(start === end ? String(start) : `${start}–${end}`);
  return ranges.join(", ");
}

/**
 * Axis-aligned bounding-box intersection check for marquee measure sweeping.
 */
export function rectsIntersect(a: SimpleBoxRect, b: SimpleBoxRect): boolean {
  const aRight = a.left + a.width;
  const aBottom = a.top + a.height;
  const bRight = b.left + b.width;
  const bBottom = b.top + b.height;
  return a.left <= bRight && aRight >= b.left && a.top <= bBottom && aBottom >= b.top;
}
