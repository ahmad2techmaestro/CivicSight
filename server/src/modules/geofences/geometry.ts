// Small planar geometry helpers for city-scale zones. Edges are treated as straight lines in lng/lat, which is fine for zones of a few km.
export type Ring = number[]; // flat [lng, lat, lng, lat, ...]
const pts = (r: Ring) => { const o: [number, number][] = []; for (let i = 0; i + 1 < r.length; i += 2) o.push([r[i], r[i + 1]]); return o; };

export function pointInRing(lng: number, lat: number, ring: Ring): boolean {
  const p = pts(ring); let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [xi, yi] = p[i], [xj, yj] = p[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function ringArea(ring: Ring): number {
  const p = pts(ring); let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return Math.abs(a / 2);
}
const orient = (a: number[], b: number[], c: number[]) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const cross = (a: number[], b: number[], c: number[], d: number[]) => orient(a, b, c) !== orient(a, b, d) && orient(c, d, a) !== orient(c, d, b) && orient(a, b, c) !== 0 && orient(a, b, d) !== 0 && orient(c, d, a) !== 0 && orient(c, d, b) !== 0;
/** True when two non-adjacent edges cross (a bow-tie or figure-eight), which would make "inside" ambiguous. */
export function selfIntersects(ring: Ring): boolean {
  const p = pts(ring); const n = p.length;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (j === i + 1 || (i === 0 && j === n - 1)) continue;
    if (cross(p[i], p[(i + 1) % n], p[j], p[(j + 1) % n])) return true;
  }
  return false;
}
export const ringToGeoJSON = (ring: Ring) => { const p = pts(ring); return { type: 'Polygon' as const, coordinates: [[...p, p[0]]] }; };
export function validRing(ring: Ring, minVertices = 3, maxVertices = 200): string | null {
  if (ring.length % 2) return 'ring must be [lng, lat] pairs';
  const n = ring.length / 2;
  if (n < minVertices || n > maxVertices) return `ring needs ${minVertices} to ${maxVertices} points`;
  for (let i = 0; i < ring.length; i += 2) if (!(Math.abs(ring[i]) <= 180 && Math.abs(ring[i + 1]) <= 90)) return 'coordinates out of range';
  if (selfIntersects(ring)) return 'zone edges cross each other';
  if (ringArea(ring) < 1e-10) return 'zone has no area';
  return null;
}
export function haversineM(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const R = 6371008.8, rad = Math.PI / 180, dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
