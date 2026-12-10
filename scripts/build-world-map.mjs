/**
 * One-off generator: converts Natural Earth 110m country outlines (world-atlas)
 * into a compact SVG path string for the Daily tab world clock. Public domain.
 * Run: node scripts/build-world-map.mjs (needs `npm i --no-save world-atlas topojson-client`)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';

const topo = JSON.parse(readFileSync(new URL('../node_modules/world-atlas/countries-110m.json', import.meta.url), 'utf8'));
const geo = feature(topo, topo.objects.countries);
const W = 1000;
const H = 500;
const project = ([lon, lat]) => [
  Math.round(((lon + 180) / 360) * W * 10) / 10,
  Math.round(((90 - lat) / 180) * H * 10) / 10,
];

function ringPath(ring) {
  const out = [];
  let segment = [];
  let prevLon = null;
  const flush = () => {
    if (segment.length > 2) out.push(`M${segment.map((p) => p.join(' ')).join('L')}Z`);
    segment = [];
  };
  for (const coord of ring) {
    const lon = coord[0];
    if (prevLon != null && Math.abs(lon - prevLon) > 180) flush();
    segment.push(project(coord));
    prevLon = lon;
  }
  flush();
  return out.join('');
}

const parts = [];
for (const f of geo.features) {
  const g = f.geometry;
  if (!g) continue;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  for (const poly of polys) {
    for (const ring of poly) parts.push(ringPath(ring));
  }
}

const d = parts.join('');
const out = `/**
 * World land outlines for the Daily tab map (equirectangular, 1000x500).
 * Generated from Natural Earth 110m via world-atlas (public domain).
 * Regenerate with scripts/build-world-map.mjs.
 */
export const WORLD_MAP = Object.freeze({ width: ${W}, height: ${H}, path: ${JSON.stringify(d)} });
`;
writeFileSync(new URL('../src/daily/worldMap.js', import.meta.url), out);
console.log(`worldMap.js written: ${(out.length / 1024).toFixed(1)} KB, ${parts.length} rings`);
