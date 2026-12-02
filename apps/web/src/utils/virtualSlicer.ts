export interface NormalizedBox2d {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface SliceablePartInput {
  coordX: number | string;
  coordY: number | string;
  bboxYmin?: number | null;
  bboxXmin?: number | null;
  bboxYmax?: number | null;
  bboxXmax?: number | null;
}

function clusterAxisCoords(values: number[], tolerance = 4): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const clusters: number[] = [];
  for (const v of sorted) {
    if (clusters.length === 0 || v - clusters[clusters.length - 1] > tolerance) {
      clusters.push(v);
    }
  }
  return clusters;
}

function inferMinAxisSpacing(clusters: number[], minSpacing: number, maxSpacing: number, fallback: number): number {
  if (clusters.length < 2) return fallback;
  let minDiff = Infinity;
  for (let i = 1; i < clusters.length; i++) {
    const diff = clusters[i] - clusters[i - 1];
    if (diff > 4 && diff < minDiff) minDiff = diff;
  }
  if (!Number.isFinite(minDiff)) return fallback;
  return Math.min(maxSpacing, Math.max(minSpacing, minDiff));
}

export function normalizeCellBox(part: SliceablePartInput, allParts?: SliceablePartInput[]): NormalizedBox2d {
  if (
    part.bboxYmin != null &&
    part.bboxXmin != null &&
    part.bboxYmax != null &&
    part.bboxXmax != null &&
    part.bboxXmax > part.bboxXmin &&
    part.bboxYmax > part.bboxYmin
  ) {
    return {
      ymin: Math.max(0, Math.min(965, Math.round(part.bboxYmin))),
      xmin: Math.max(0, Math.min(965, Math.round(part.bboxXmin))),
      ymax: Math.max(35, Math.min(1000, Math.round(part.bboxYmax))),
      xmax: Math.max(35, Math.min(1000, Math.round(part.bboxXmax))),
    };
  }

  const cx = Math.min(95, Math.max(5, Number(part.coordX) || 50)) * 10;
  const cy = Math.min(95, Math.max(5, Number(part.coordY) || 50)) * 10;

  let halfX = 140;
  let halfY = 140;

  if (allParts && allParts.length >= 2) {
    const xs = clusterAxisCoords(allParts.map((p) => Number(p.coordX) || 50));
    const ys = clusterAxisCoords(allParts.map((p) => Number(p.coordY) || 50));
    const dx = inferMinAxisSpacing(xs, 12, 42, 28);
    const dy = inferMinAxisSpacing(ys, 12, 46, 28);
    halfX = Math.round(dx * 5);
    halfY = Math.round(dy * 5);
  }

  const xmin = Math.max(0, Math.round(cx - halfX));
  const ymin = Math.max(0, Math.round(cy - halfY));
  const xmax = Math.min(1000, Math.max(xmin + 60, Math.round(cx + halfX)));
  const ymax = Math.min(1000, Math.max(ymin + 60, Math.round(cy + halfY)));
  return { ymin, xmin, ymax, xmax };
}

export interface RenderedSliceRect {
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
}

export function renderSlicedCellToCanvas(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  box: NormalizedBox2d,
): RenderedSliceRect | null {
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (!natW || !natH) return null;

  const cssW = Math.max(280, canvas.clientWidth || 640);
  const cssH = Math.max(360, canvas.clientHeight || 460);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);

  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cssW, cssH);

  const srcX = Math.round((box.xmin / 1000) * natW);
  const srcY = Math.round((box.ymin / 1000) * natH);
  const srcW = Math.max(12, Math.round(((box.xmax - box.xmin) / 1000) * natW));
  const srcH = Math.max(12, Math.round(((box.ymax - box.ymin) / 1000) * natH));

  const pad = 4;
  const availW = Math.max(40, cssW - pad * 2);
  const availH = Math.max(40, cssH - pad * 2);
  const scale = Math.min(availW / srcW, availH / srcH);
  const dstW = srcW * scale;
  const dstH = srcH * scale;
  const dstX = (cssW - dstW) / 2;
  const dstY = (cssH - dstH) / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, srcX, srcY, srcW, srcH, dstX, dstY, dstW, dstH);

  return { dstX, dstY, dstW, dstH, srcX, srcY, srcW, srcH };
}

export function computeCssSliceStyle(
  box: NormalizedBox2d,
  natW: number,
  natH: number,
  containerW: number,
  containerH: number,
): { width: number; height: number; left: number; top: number } | null {
  if (!natW || !natH || !containerW || !containerH) return null;
  const srcX = (box.xmin / 1000) * natW;
  const srcY = (box.ymin / 1000) * natH;
  const srcW = Math.max(12, ((box.xmax - box.xmin) / 1000) * natW);
  const srcH = Math.max(12, ((box.ymax - box.ymin) / 1000) * natH);

  const pad = 8;
  const availW = Math.max(40, containerW - pad * 2);
  const availH = Math.max(40, containerH - pad * 2);
  const scale = Math.min(availW / srcW, availH / srcH);

  const dstW = srcW * scale;
  const dstH = srcH * scale;
  const dstX = (containerW - dstW) / 2;
  const dstY = (containerH - dstH) / 2;

  return {
    width: Math.round(natW * scale),
    height: Math.round(natH * scale),
    left: Math.round(dstX - srcX * scale),
    top: Math.round(dstY - srcY * scale),
  };
}

export function renderMagnifierToCanvas(
  lensCanvas: HTMLCanvasElement,
  img: HTMLImageElement,
  sliceRect: RenderedSliceRect,
  pointerX: number,
  pointerY: number,
  zoom = 4,
): boolean {
  const relX = (pointerX - sliceRect.dstX) / sliceRect.dstW;
  const relY = (pointerY - sliceRect.dstY) / sliceRect.dstH;
  if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return false;

  const size = 196;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  lensCanvas.width = Math.round(size * dpr);
  lensCanvas.height = Math.round(size * dpr);

  const ctx = lensCanvas.getContext('2d');
  if (!ctx) return false;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);

  const centerSrcX = sliceRect.srcX + relX * sliceRect.srcW;
  const centerSrcY = sliceRect.srcY + relY * sliceRect.srcH;
  const sampleW = Math.max(24, sliceRect.srcW / zoom);
  const sampleH = Math.max(24, sliceRect.srcH / zoom);

  const sx = Math.max(0, Math.min(img.naturalWidth - sampleW, centerSrcX - sampleW / 2));
  const sy = Math.max(0, Math.min(img.naturalHeight - sampleH, centerSrcY - sampleH / 2));

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sampleW, sampleH, 0, 0, size, size);
  return true;
}
