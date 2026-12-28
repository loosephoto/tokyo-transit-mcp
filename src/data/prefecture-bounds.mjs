// Auto-generated prefecture bounds lazy loader (Douglas-Peucker ~0.001deg).
// Data lives in prefecture-bounds.json so server startup does not synchronously
// parse ~1 MB of polygon vertices when coordinate fallback is not needed.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const JSON_PATH = fileURLToPath(new URL('./prefecture-bounds.json', import.meta.url));
// 関東＋隣接県を先に走査して平均探索コストを下げる
const PRIORITY_CODES = new Set([13, 14, 11, 12, 8, 9, 10, 19, 20, 22]);

let _cached = null;

function computeRingBbox(ring) {
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const lon = ring[i][0], lat = ring[i][1];
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, maxLon, minLat, maxLat };
}

export function getPrefectureBounds() {
  if (_cached) return _cached;
  const raw = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
  const enriched = raw.map((f) => {
    const rings = f.rings.map((ring) => ({ ring, bbox: computeRingBbox(ring) }));
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const r of rings) {
      if (r.bbox.minLon < minLon) minLon = r.bbox.minLon;
      if (r.bbox.maxLon > maxLon) maxLon = r.bbox.maxLon;
      if (r.bbox.minLat < minLat) minLat = r.bbox.minLat;
      if (r.bbox.maxLat > maxLat) maxLat = r.bbox.maxLat;
    }
    return {
      code: f.code,
      bbox: { minLon, maxLon, minLat, maxLat },
      rings,
    };
  });
  enriched.sort((a, b) => {
    const ap = PRIORITY_CODES.has(a.code) ? 0 : 1;
    const bp = PRIORITY_CODES.has(b.code) ? 0 : 1;
    return ap - bp || a.code - b.code;
  });
  _cached = enriched;
  return _cached;
}
