// The plan symbols of SketchUp MCP plan_symbols (its JSON file) as blocks and inserts for AutoCAD: one block per kind of
// piece, one insert per piece at its place, turn and mirror, on its layer.

const BAD = /[<>\\/":;?*|,=`]/g;

/** A block or layer name AutoCAD takes: no reserved characters, no ends of spaces, at most 255 characters. */
export function cadName(s, fallback = 'SYMBOL') {
  const n = String(s ?? '').replace(BAD, '_').replace(/\s+/g, ' ').trim().slice(0, 255);
  return n || fallback;
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const pt = (p) => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);

/** The entity specs of a symbol, as define_block takes them: what is not a known drawable spec is left out. */
function symbolEntities(list, layerOf) {
  const out = [];
  let dropped = 0;
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') { dropped++; continue; }
    const layer = e.layer && e.layer !== '0' ? layerOf(e.layer) : '0';
    if ((e.type === 'polyline' || e.type === 'lwpolyline') && Array.isArray(e.points)) {
      const points = e.points.filter(pt).map((p) => [p[0], p[1]]);
      if (points.length < 2) { dropped++; continue; }
      out.push({ type: 'polyline', points, closed: !!e.closed, ...(Array.isArray(e.bulges) ? { bulges: e.bulges } : {}), layer });
    } else if (e.type === 'line' && pt(e.from) && pt(e.to)) {
      out.push({ type: 'line', from: [e.from[0], e.from[1]], to: [e.to[0], e.to[1]], layer });
    } else if (e.type === 'circle' && pt(e.center) && num(e.radius) && e.radius > 0) {
      out.push({ type: 'circle', center: [e.center[0], e.center[1]], radius: e.radius, layer });
    } else if (e.type === 'arc' && pt(e.center) && num(e.radius) && num(e.start_angle) && num(e.end_angle)) {
      out.push({ type: 'arc', center: [e.center[0], e.center[1]], radius: e.radius, start_angle: e.start_angle, end_angle: e.end_angle, layer });
    } else dropped++;
  }
  return { entities: out, dropped };
}

/**
 * Blocks and inserts from the data of plan_symbols.
 * opts: prefix (put before every block name, so pieces of two models never share a name), offset [dx, dy] (moves every
 * insert), layers {from: to} (renames layers: the default layers, tag names or A-FURN-CUT), tag_layers (the tag of the
 * model as the layer of its pieces, where it has one), only [symbol names] (just these kinds).
 */
export function planSymbolBlocks(data, opts = {}) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.symbols) || !Array.isArray(data.instances))
    throw new Error('not a plan_symbols file: it has no symbols and instances');
  const warnings = [];
  if (data.unit && String(data.unit).toLowerCase() !== 'mm') warnings.push(`the file is in ${data.unit}, not mm: check the size after the insert`);
  const prefix = opts.prefix ?? '';
  const rename = opts.layers ?? {};
  const layerOf = (l) => cadName(rename[l] ?? l, 'A-FURN');
  const [dx, dy] = pt(opts.offset) ? opts.offset : [0, 0];
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;

  const names = new Map();
  const used = new Set();
  const blocks = [];
  let dropped = 0;
  for (const s of data.symbols) {
    if (!s || !s.name || (only && !only.has(s.name))) continue;
    if (names.has(s.name)) { warnings.push(`symbol ${s.name} is in the file twice: the first is used`); continue; }
    // two names that become the same once cleaned get a number
    const r = symbolEntities(s.entities, layerOf);
    dropped += r.dropped;
    if (!r.entities.length) {
      // AutoCAD takes no empty block: the kind and its pieces are left out
      warnings.push(`symbol ${s.name} has nothing to draw: it and its pieces are left out`);
      names.set(s.name, null);
      continue;
    }
    let n = cadName(prefix + s.name);
    for (let i = 2; used.has(n.toUpperCase()); i++) n = cadName(`${prefix}${s.name}_${i}`);
    used.add(n.toUpperCase());
    names.set(s.name, n);
    const base = pt(s.base) ? [s.base[0], s.base[1]] : [0, 0];
    blocks.push({
      name: n, base, entities: r.entities,
      description: [s.label, Array.isArray(s.size) ? s.size.map((v) => Math.round(v)).join('x') : null].filter(Boolean).join(' ').slice(0, 250) || undefined,
    });
  }
  if (dropped) warnings.push(`${dropped} entities of the symbols were not lines, polylines, circles or arcs and were left out`);

  const inserts = [];
  const counts = new Map();
  const byLayer = {};
  let missing = 0;
  for (const it of data.instances) {
    if (!it || (only && !only.has(it.symbol))) continue;
    const name = names.get(it.symbol);
    if (name === null) continue;
    if (!name || !pt(it.at)) { missing++; continue; }
    const layer = layerOf(opts.tag_layers && it.tag ? it.tag : (it.layer ?? 'A-FURN'));
    // the scale as the file gives it: a mirrored piece is [1, -1] with its turn worked out for that
    const scale = Array.isArray(it.scale) && it.scale.length >= 2 && it.scale.every(num) && it.scale[0] && it.scale[1]
      ? [it.scale[0], it.scale[1]] : num(it.scale) && it.scale ? it.scale : 1;
    inserts.push({ type: 'block', name, at: [it.at[0] + dx, it.at[1] + dy], rotation: num(it.rotation) ? it.rotation : 0, scale, layer });
    counts.set(name, (counts.get(name) ?? 0) + 1);
    byLayer[layer] = (byLayer[layer] ?? 0) + 1;
  }
  if (missing) warnings.push(`${missing} pieces name no symbol of the file or have no place, and were left out`);
  const used2 = blocks.filter((b) => counts.has(b.name));
  if (used2.length < blocks.length) warnings.push(`${blocks.length - used2.length} symbols have no piece: defined, not inserted`);

  const layers = new Set(Object.keys(byLayer));
  for (const b of blocks) for (const e of b.entities) if (e.layer !== '0') layers.add(e.layer);
  return {
    blocks, inserts, layers: [...layers],
    summary: {
      symbols: blocks.length, pieces: inserts.length, by_layer: byLayer,
      by_symbol: [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      unnamed: Array.isArray(data.unnamed) && data.unnamed.length ? data.unnamed.reduce((s, u) => s + (u.count ?? 1), 0) : undefined,
    },
    warnings,
  };
}
