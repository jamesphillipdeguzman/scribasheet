export interface CanonicalXmlMeasureInfo {
  measureIndex: number;
  measureNumber: number;
  displayNumber: string;
}

export interface MeasureBoundingRect {
  measureNumber: number;
  measureIndex: number;
  displayNumber?: string;
  spannedMeasureNumbers?: number[];
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SvgToContainerTransform {
  toLocalPoint: (ux: number, uy: number) => { x: number; y: number };
  toLocalX: (ux: number) => number;
  toLocalY: (uy: number) => number;
  scaleX: number;
  scaleY: number;
  hasSvgMapping: boolean;
}

interface VexFlowStaveLike {
  getX?: () => number;
  getY?: () => number;
  getWidth?: () => number;
  getTopLineTopY?: () => number;
  getBottomLineBottomY?: () => number;
}

interface GraphicalMeasureLike {
  MeasureNumber?: number;
  getVFStave?: () => VexFlowStaveLike | null | undefined;
  parentSourceMeasure?: {
    MeasureNumber?: number;
    MeasureNumberXML?: number;
    measureListIndex?: number;
    AbsoluteTimestamp?: { RealValue?: number };
  };
  ParentMusicSystem?: {
    Id?: number;
    Parent?: {
      PageNumber?: number;
    };
    PositionAndShape?: {
      AbsolutePosition?: { x?: number; y?: number };
      Size?: { width?: number; height?: number };
    };
  };
  ParentStaffLine?: {
    StaffHeight?: number;
    ParentMusicSystem?: {
      Parent?: {
        PageNumber?: number;
      };
    };
  };
  ParentStaff?: {
    StafflineCount?: number;
  };
  PositionAndShape?: {
    AbsolutePosition?: { x?: number; y?: number };
    Size?: { width?: number; height?: number };
    BorderTop?: number;
    BorderBottom?: number;
    BorderLeft?: number;
    BorderRight?: number;
  };
  staffLines?: Array<{
    PositionAndShape?: { AbsolutePosition?: { y?: number } };
  }>;
}

interface OsmdLike {
  Drawer?: {
    Backends?: Array<{
      getSvgElement?: () => SVGElement | null;
      graphicalMusicPage?: { PageNumber?: number };
    }>;
  };
  GraphicSheet?: {
    MeasureList?: unknown[][];
    MusicPages?: Array<{ PageNumber?: number }>;
  };
}

export interface ComputeOsmdMeasureRectsResult {
  measureRects: MeasureBoundingRect[];
  measureBoundsByIndex: Map<number, MeasureBoundingRect>;
  measureIdentityByRow: CanonicalXmlMeasureInfo[];
  pageTransforms: Map<number, SvgToContainerTransform>;
}

const UNIT_IN_PIXELS = 10;

export function extractCanonicalXmlMeasures(
  xmlStr: string | null | undefined,
): CanonicalXmlMeasureInfo[] {
  if (!xmlStr || typeof DOMParser === "undefined") return [];
  try {
    const doc = new DOMParser().parseFromString(xmlStr, "application/xml");
    if (doc.querySelector("parsererror")) return [];
    const firstPart = doc.getElementsByTagName("part")[0];
    if (!firstPart) return [];
    const measureEls = Array.from(firstPart.children).filter(
      (el) => el.tagName.toLowerCase() === "measure",
    );
    return measureEls.map((el, measureIndex) => {
      const rawAttr = (el.getAttribute("number") ?? "").trim();
      const parsed = Number.parseInt(rawAttr, 10);
      const measureNumber = Number.isInteger(parsed) ? parsed : measureIndex + 1;
      const displayNumber = rawAttr || String(measureNumber);
      return {
        measureIndex,
        measureNumber,
        displayNumber,
      };
    });
  } catch {
    return [];
  }
}

export function resolveAuthoritativeMeasureIdentity(
  mIdx: number,
  row: unknown[],
  xmlMeasures: CanonicalXmlMeasureInfo[],
  totalRenderedRows: number,
): CanonicalXmlMeasureInfo {
  const firstGm = (Array.isArray(row) ? row.find(Boolean) : undefined) as
    | GraphicalMeasureLike
    | undefined;
  const srcListIdx = firstGm?.parentSourceMeasure?.measureListIndex;
  const sourceMeasureIndex =
    typeof srcListIdx === "number" && Number.isInteger(srcListIdx) && srcListIdx >= 0
      ? srcListIdx
      : mIdx;

  const xmlNum = firstGm?.parentSourceMeasure?.MeasureNumberXML;
  if (typeof xmlNum === "number" && Number.isInteger(xmlNum)) {
    const bySourceIdx = xmlMeasures[sourceMeasureIndex];
    if (bySourceIdx && bySourceIdx.measureNumber === xmlNum) {
      return bySourceIdx;
    }
    const matched = xmlMeasures.find((m) => m.measureNumber === xmlNum);
    if (matched) {
      return matched;
    }
  }

  if (
    xmlMeasures.length > 0 &&
    xmlMeasures.length === totalRenderedRows &&
    xmlMeasures[sourceMeasureIndex]
  ) {
    return xmlMeasures[sourceMeasureIndex];
  }

  const gmNum =
    typeof firstGm?.MeasureNumber === "number" && Number.isInteger(firstGm.MeasureNumber)
      ? firstGm.MeasureNumber
      : typeof firstGm?.parentSourceMeasure?.MeasureNumber === "number" &&
          Number.isInteger(firstGm.parentSourceMeasure.MeasureNumber)
        ? firstGm.parentSourceMeasure.MeasureNumber
        : undefined;

  if (gmNum !== undefined) {
    const bySourceIdx = xmlMeasures[sourceMeasureIndex];
    if (bySourceIdx && bySourceIdx.measureNumber === gmNum) {
      return bySourceIdx;
    }
    const matched = xmlMeasures.find((m) => m.measureNumber === gmNum);
    if (matched) {
      return matched;
    }
  }

  if (xmlMeasures[sourceMeasureIndex]) {
    return xmlMeasures[sourceMeasureIndex];
  }

  const fallbackNumber = gmNum ?? mIdx + 1;
  return {
    measureIndex: sourceMeasureIndex,
    measureNumber: fallbackNumber,
    displayNumber: String(fallbackNumber),
  };
}

function parseViewBox(svgEl: SVGElement): {
  minX: number;
  minY: number;
  width: number;
  height: number;
} | null {
  const raw = svgEl.getAttribute("viewBox");
  if (!raw) return null;
  const parts = raw
    .trim()
    .split(/[\s,]+/)
    .map((p) => Number.parseFloat(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minX, minY, width, height] = parts;
  if (width <= 0 || height <= 0) return null;
  return { minX, minY, width, height };
}

export function resolveSvgToContainerTransform(
  svgEl: SVGElement | null,
  containerRect: DOMRect | null,
  zoom: number,
): SvgToContainerTransform {
  if (svgEl && containerRect) {
    const getScreenCTM = (svgEl as SVGElement & { getScreenCTM?: () => DOMMatrix | null })
      .getScreenCTM;
    if (typeof getScreenCTM === "function") {
      try {
        const ctm = getScreenCTM.call(svgEl);
        if (
          ctm &&
          Number.isFinite(ctm.a) &&
          Number.isFinite(ctm.b) &&
          Number.isFinite(ctm.c) &&
          Number.isFinite(ctm.d) &&
          Number.isFinite(ctm.e) &&
          Number.isFinite(ctm.f)
        ) {
          const scaleX = Math.hypot(ctm.a, ctm.b);
          const scaleY = Math.hypot(ctm.c, ctm.d);
          if (scaleX > 0 && scaleY > 0) {
            return {
              toLocalPoint: (ux: number, uy: number) => ({
                x: ctm.a * ux + ctm.c * uy + ctm.e - containerRect.left,
                y: ctm.b * ux + ctm.d * uy + ctm.f - containerRect.top,
              }),
              toLocalX: (ux: number) => ctm.a * ux + ctm.e - containerRect.left,
              toLocalY: (uy: number) => ctm.d * uy + ctm.f - containerRect.top,
              scaleX,
              scaleY,
              hasSvgMapping: true,
            };
          }
        }
      } catch {
        // Fallback to viewBox / getBoundingClientRect below
      }
    }

    const svgRect =
      typeof svgEl.getBoundingClientRect === "function" ? svgEl.getBoundingClientRect() : null;
    const vb = parseViewBox(svgEl);
    if (svgRect && vb && svgRect.width > 0 && svgRect.height > 0) {
      const scaleX = svgRect.width / vb.width;
      const scaleY = svgRect.height / vb.height;
      const originX = svgRect.left - containerRect.left - vb.minX * scaleX;
      const originY = svgRect.top - containerRect.top - vb.minY * scaleY;
      return {
        toLocalPoint: (ux: number, uy: number) => ({
          x: originX + ux * scaleX,
          y: originY + uy * scaleY,
        }),
        toLocalX: (ux: number) => originX + ux * scaleX,
        toLocalY: (uy: number) => originY + uy * scaleY,
        scaleX,
        scaleY,
        hasSvgMapping: true,
      };
    }

    if (svgRect && svgRect.width > 0 && svgRect.height > 0) {
      const originX = svgRect.left - containerRect.left;
      const originY = svgRect.top - containerRect.top;
      return {
        toLocalPoint: (ux: number, uy: number) => ({
          x: originX + ux * zoom,
          y: originY + uy * zoom,
        }),
        toLocalX: (ux: number) => originX + ux * zoom,
        toLocalY: (uy: number) => originY + uy * zoom,
        scaleX: zoom,
        scaleY: zoom,
        hasSvgMapping: false,
      };
    }
  }

  return {
    toLocalPoint: (ux: number, uy: number) => ({
      x: ux * zoom,
      y: uy * zoom,
    }),
    toLocalX: (ux: number) => ux * zoom,
    toLocalY: (uy: number) => uy * zoom,
    scaleX: zoom,
    scaleY: zoom,
    hasSvgMapping: false,
  };
}

function resolvePageSvgElement(
  osmdObj: OsmdLike,
  containerEl: HTMLElement | null,
  pageNumber: number,
  allContainerSvgs: SVGElement[],
): SVGElement | null {
  const backends = osmdObj.Drawer?.Backends;
  if (Array.isArray(backends)) {
    const matchedBackend =
      backends.find((b) => b?.graphicalMusicPage?.PageNumber === pageNumber) ??
      backends[pageNumber - 1];
    const svg = matchedBackend?.getSvgElement?.() ?? null;
    if (svg) return svg;
  }
  if (containerEl) {
    const byId = containerEl.querySelector(`#osmdSvgPage${pageNumber}`);
    if (byId && byId.tagName.toLowerCase() === "svg") {
      return byId as SVGElement;
    }
  }
  return allContainerSvgs[pageNumber - 1] ?? allContainerSvgs[0] ?? null;
}

function getMeasurePageNumber(row: unknown[]): number {
  for (const rawGm of row) {
    const gm = rawGm as GraphicalMeasureLike | undefined;
    const p1 = gm?.ParentMusicSystem?.Parent?.PageNumber;
    if (typeof p1 === "number" && Number.isInteger(p1) && p1 >= 1) return p1;
    const p2 = gm?.ParentStaffLine?.ParentMusicSystem?.Parent?.PageNumber;
    if (typeof p2 === "number" && Number.isInteger(p2) && p2 >= 1) return p2;
  }
  return 1;
}

function computeSingleStaffMeasureUserBox(
  gm: GraphicalMeasureLike,
): { ux1: number; uy1: number; ux2: number; uy2: number } | null {
  const stave = typeof gm.getVFStave === "function" ? gm.getVFStave() : null;
  if (stave) {
    const x = typeof stave.getX === "function" ? stave.getX() : NaN;
    const w = typeof stave.getWidth === "function" ? stave.getWidth() : NaN;
    const topY =
      typeof stave.getTopLineTopY === "function"
        ? stave.getTopLineTopY()
        : typeof stave.getY === "function"
          ? stave.getY()
          : NaN;
    const bottomY =
      typeof stave.getBottomLineBottomY === "function"
        ? stave.getBottomLineBottomY()
        : Number.isFinite(topY)
          ? topY + 40
          : NaN;
    if (
      Number.isFinite(x) &&
      Number.isFinite(w) &&
      Number.isFinite(topY) &&
      Number.isFinite(bottomY) &&
      w > 0 &&
      bottomY > topY
    ) {
      return {
        ux1: x,
        uy1: topY,
        ux2: x + w,
        uy2: bottomY,
      };
    }
  }

  const shape = gm.PositionAndShape;
  const mPos = shape?.AbsolutePosition;
  const mSize = shape?.Size;
  if (
    !mPos ||
    !mSize ||
    typeof mPos.x !== "number" ||
    typeof mPos.y !== "number" ||
    typeof mSize.width !== "number" ||
    typeof mSize.height !== "number" ||
    !Number.isFinite(mPos.x) ||
    !Number.isFinite(mPos.y) ||
    !Number.isFinite(mSize.width) ||
    !Number.isFinite(mSize.height)
  ) {
    return null;
  }

  const borderLeft = shape?.BorderLeft;
  const borderRight = shape?.BorderRight;
  const borderTop = shape?.BorderTop;
  const borderBottom = shape?.BorderBottom;
  const staffHeight = gm.ParentStaffLine?.StaffHeight;

  const leftOffset =
    typeof borderLeft === "number" && Number.isFinite(borderLeft) ? Math.max(0, borderLeft) : 0;
  const rightX =
    typeof borderRight === "number" && Number.isFinite(borderRight) && borderRight > leftOffset
      ? mPos.x + borderRight
      : mPos.x + mSize.width;
  const ux1 = (mPos.x + leftOffset) * UNIT_IN_PIXELS;
  const ux2 = rightX * UNIT_IN_PIXELS;

  let uy1: number;
  let uy2: number;

  if (typeof staffHeight === "number" && Number.isFinite(staffHeight) && staffHeight > 0) {
    uy1 = mPos.y * UNIT_IN_PIXELS;
    uy2 = (mPos.y + staffHeight) * UNIT_IN_PIXELS;
  } else if (
    typeof borderTop === "number" &&
    typeof borderBottom === "number" &&
    Number.isFinite(borderTop) &&
    Number.isFinite(borderBottom) &&
    borderBottom > borderTop
  ) {
    if (borderTop < 0) {
      const clampedTopOffset = Math.max(borderTop, -0.5);
      const clampedBottomOffset =
        borderBottom >= 4 ? Math.min(borderBottom, 4.5) : Math.max(borderBottom, 1);
      uy1 = (mPos.y + clampedTopOffset) * UNIT_IN_PIXELS;
      uy2 = (mPos.y + clampedBottomOffset) * UNIT_IN_PIXELS;
    } else {
      uy1 = (mPos.y + borderTop) * UNIT_IN_PIXELS;
      uy2 = (mPos.y + borderBottom) * UNIT_IN_PIXELS;
    }
  } else {
    uy1 = mPos.y * UNIT_IN_PIXELS;
    uy2 = (mPos.y + mSize.height) * UNIT_IN_PIXELS;
  }

  if (ux2 <= ux1 && mSize.width > 0) {
    return {
      ux1: mPos.x * UNIT_IN_PIXELS,
      uy1,
      ux2: (mPos.x + mSize.width) * UNIT_IN_PIXELS,
      uy2,
    };
  }
  return { ux1, uy1, ux2, uy2 };
}

export function computeOsmdMeasureRects(
  osmd: unknown,
  containerEl: HTMLElement | null,
  xmlStr: string | null | undefined,
  zoom: number,
): ComputeOsmdMeasureRectsResult {
  const osmdObj = (osmd ?? {}) as OsmdLike;
  const measureList = osmdObj.GraphicSheet?.MeasureList;
  const pageTransforms = new Map<number, SvgToContainerTransform>();
  const measureIdentityByRow: CanonicalXmlMeasureInfo[] = [];
  const measureBoundsByIndex = new Map<number, MeasureBoundingRect>();

  if (!Array.isArray(measureList) || measureList.length === 0) {
    return {
      measureRects: [],
      measureBoundsByIndex,
      measureIdentityByRow,
      pageTransforms,
    };
  }

  const xmlMeasures = extractCanonicalXmlMeasures(xmlStr);
  const containerRect =
    containerEl && typeof containerEl.getBoundingClientRect === "function"
      ? containerEl.getBoundingClientRect()
      : null;
  const allContainerSvgs = containerEl
    ? (Array.from(containerEl.querySelectorAll("svg")) as SVGElement[])
    : [];

  const getPageTransform = (pageNumber: number): SvgToContainerTransform => {
    const existing = pageTransforms.get(pageNumber);
    if (existing) return existing;
    const pageSvg = resolvePageSvgElement(osmdObj, containerEl, pageNumber, allContainerSvgs);
    const tx = resolveSvgToContainerTransform(pageSvg, containerRect, zoom);
    pageTransforms.set(pageNumber, tx);
    return tx;
  };

  const boundsAccumulator = new Map<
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

  for (let mIdx = 0; mIdx < measureList.length; mIdx++) {
    const row = measureList[mIdx];
    if (!Array.isArray(row)) continue;

    const identity = resolveAuthoritativeMeasureIdentity(
      mIdx,
      row,
      xmlMeasures,
      measureList.length,
    );
    measureIdentityByRow[mIdx] = identity;

    const pageNum = getMeasurePageNumber(row);
    const tx = getPageTransform(pageNum);

    for (let sIdx = 0; sIdx < row.length; sIdx++) {
      const gm = row[sIdx] as GraphicalMeasureLike | undefined;
      if (!gm) continue;
      const box = computeSingleStaffMeasureUserBox(gm);
      if (!box) continue;

      const p1 = tx.toLocalPoint(box.ux1, box.uy1);
      const p2 = tx.toLocalPoint(box.ux2, box.uy2);
      const left = Math.min(p1.x, p2.x);
      const right = Math.max(p1.x, p2.x);
      const top = Math.min(p1.y, p2.y);
      const bottom = Math.max(p1.y, p2.y);

      const prev = boundsAccumulator.get(identity.measureIndex);
      if (prev) {
        prev.minX = Math.min(prev.minX, left);
        prev.minY = Math.min(prev.minY, top);
        prev.maxX = Math.max(prev.maxX, right);
        prev.maxY = Math.max(prev.maxY, bottom);
      } else {
        boundsAccumulator.set(identity.measureIndex, {
          measureNumber: identity.measureNumber,
          measureIndex: identity.measureIndex,
          displayNumber: identity.displayNumber,
          minX: left,
          minY: top,
          maxX: right,
          maxY: bottom,
        });
      }
    }
  }

  const measureRects: MeasureBoundingRect[] = Array.from(boundsAccumulator.values())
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

  // Annotate multi-measure rest blocks (where OSMD collapses consecutive empty bars into one visual box)
  const lastXmlMeasureNum =
    xmlMeasures.length > 0 ? xmlMeasures[xmlMeasures.length - 1].measureNumber : null;
  for (let i = 0; i < measureRects.length; i++) {
    const curNum = measureRects[i].measureNumber;
    const nextNum =
      i + 1 < measureRects.length
        ? measureRects[i + 1].measureNumber
        : lastXmlMeasureNum !== null && lastXmlMeasureNum > curNum
          ? lastXmlMeasureNum + 1
          : curNum + 1;
    if (nextNum > curNum + 1) {
      const spanned =
        xmlMeasures.length > 0
          ? xmlMeasures
              .filter((m) => m.measureNumber >= curNum && m.measureNumber < nextNum)
              .map((m) => m.measureNumber)
          : Array.from({ length: nextNum - curNum }, (_, k) => curNum + k);
      if (spanned.length > 1) {
        measureRects[i].spannedMeasureNumbers = spanned;
      }
    }
  }

  // Guarantee a measure overlay never extends downward into a lower system's top border.
  const sortedByTop = [...measureRects].sort((a, b) => a.top - b.top || a.left - b.left);
  for (let i = 0; i < sortedByTop.length; i++) {
    const upper = sortedByTop[i];
    for (let j = i + 1; j < sortedByTop.length; j++) {
      const lower = sortedByTop[j];
      if (lower.top <= upper.top + 8) continue;
      const horizOverlap =
        upper.left < lower.left + lower.width && upper.left + upper.width > lower.left;
      if (!horizOverlap) continue;
      if (upper.top + upper.height > lower.top - 2) {
        upper.height = Math.max(16, lower.top - 2 - upper.top);
      }
      break;
    }
  }

  for (const r of measureRects) {
    measureBoundsByIndex.set(r.measureIndex, r);
  }

  return {
    measureRects,
    measureBoundsByIndex,
    measureIdentityByRow,
    pageTransforms,
  };
}

export function findMeasureRectAtPoint(
  rects: MeasureBoundingRect[],
  x: number,
  y: number,
): MeasureBoundingRect | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || rects.length === 0) return null;

  let strictBest: { rect: MeasureBoundingRect; area: number; distSq: number } | null = null;
  for (const r of rects) {
    if (x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height) {
      const area = r.width * r.height;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const distSq = (x - cx) ** 2 + (y - cy) ** 2;
      if (
        !strictBest ||
        distSq < strictBest.distSq - 1e-3 ||
        (Math.abs(distSq - strictBest.distSq) <= 1e-3 && area < strictBest.area)
      ) {
        strictBest = { rect: r, area, distSq };
      }
    }
  }
  if (strictBest) return strictBest.rect;

  const padX = 4;
  const padY = 6;
  let nearestBest: { rect: MeasureBoundingRect; distSq: number } | null = null;
  for (const r of rects) {
    if (
      x >= r.left - padX &&
      x <= r.left + r.width + padX &&
      y >= r.top - padY &&
      y <= r.top + r.height + padY
    ) {
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const distSq = (x - cx) ** 2 + (y - cy) ** 2;
      if (!nearestBest || distSq < nearestBest.distSq) {
        nearestBest = { rect: r, distSq };
      }
    }
  }
  return nearestBest?.rect ?? null;
}
