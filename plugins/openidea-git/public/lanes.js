import { computeGraph, compactLanes, straightenLaneChanges, laneColor } from './graph.js'

// Blend the original OpenIDEA hue toward the text color on both light and dark backgrounds.
const ink = id => `color-mix(in srgb, ${laneColor(id)} 87%, var(--ink))`

/** Git supplies children before parents with --topo-order. */
export function lanes(commits, height=44) {
  const mid = height/2
  const visible = new Set(commits.map(c => c.hash))
  const nodes = commits.map(({ hash, parents, refs }) => ({
    id: hash,
    parents,
    refs: refs ? refs.split(/, | -> /) : [],
    remoteNames: ['origin'],
    // Stop at the visible boundary instead of drawing phantom lanes through filtered rows.
    edgeTypes: parents.map(id => visible.has(id) ? 'normal' : 'shallow')
  }))
  const rows = straightenLaneChanges(compactLanes(computeGraph(nodes).rows))
  const intervals = rows.reduce((max, row) => Math.max(max, row.width - 1), 0)
  const span = Math.min(104, 16 * intervals)
  const width = 26 + span
  const step = span / (intervals || 1)
  const x = lane => 13 + Math.round(lane * step * 100) / 100

  // Only computed coordinates and colors enter markup. Never interpolate Git text or IDs.
  const edge = (s, y) => {
    const start = x(s.fromX ?? s.from)
    const end = x(s.toX ?? s.to)
    const dash = s.kind === 'shallow' ? ' stroke-dasharray="3 4"' : ''
    // Ease into each node, keeping a common tangent at adjacent row boundaries.
    const curve=start===end?`V${y+mid}`:y===0
      ?`Q${end} ${mid*.46} ${end} ${mid}`
      :`Q${start} ${height-mid*.46} ${end} ${height}`
    return `<path d="M${start} ${y}${curve}" stroke="${ink(s.color)}"${dash}/>`
  }
  return rows.map((row, i) => {
    const cx = x(row.lane)
    const color = ink(row.color)
    const head = nodes[i].refs.includes('HEAD')
    return `<svg class="lanes" aria-hidden="true" width="${width}" height="${height}" fill="none" stroke-width="1.8" stroke-linecap="round">` +
      row.up.map(s => edge(s, 0)).join('') + row.down.map(s => edge(s, mid)).join('') +
      (head ? `<circle cx="${cx}" cy="${mid}" r="6.5" fill="var(--paper)" stroke="${color}"/>` : '') +
      `<circle cx="${cx}" cy="${mid}" r="${head?3.4:4.3}" fill="${color}" stroke="var(--paper)" stroke-width="${head?0:1.3}"/></svg>`
  })
}
