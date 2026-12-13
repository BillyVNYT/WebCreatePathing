const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y)
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

// Cubic pieces are shared by rendering, collision checks, timing and Java export.
export function roundedParts(points, radii = []) {
  if (points.length < 2) return []
  const parts = []
  let cursor = points[0]
  const lineTo = end => {
    if (distance(cursor, end) > 1e-8) parts.push({ line: true, p0: cursor, p3: end })
    cursor = end
  }
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1]
    const incoming = distance(a, b), outgoing = distance(b, c)
    const trim = Math.min(Math.max(0, radii[i] || 0), incoming * 0.45, outgoing * 0.45)
    if (trim < 1e-6) { lineTo(b); continue }
    const entry = lerp(b, a, trim / incoming), exit = lerp(b, c, trim / outgoing)
    lineTo(entry)
    parts.push({ p0: entry, p1: lerp(entry, b, 2 / 3), p2: lerp(exit, b, 2 / 3), p3: exit })
    cursor = exit
  }
  lineTo(points.at(-1))
  return parts
}

export function smartParts(step) {
  const points = step.waypoints?.length >= 2 ? step.waypoints : [step.p0, step.p3]
  if (step.smartCurve === false) return roundedParts(points)
  if (Array.isArray(step.cornerRadii)) return roundedParts(points, step.cornerRadii)
  // Preserve legacy Catmull-Rom projects exactly.
  return points.slice(0, -1).map((b, i) => {
    const a = points[Math.max(0, i - 1)], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)]
    return { p0: b, p1: { x: b.x + (c.x - a.x) / 6, y: b.y + (c.y - a.y) / 6 }, p2: { x: c.x - (d.x - b.x) / 6, y: c.y - (d.y - b.y) / 6 }, p3: c }
  })
}

export function partPoint(part, t) {
  if (part.line) return lerp(part.p0, part.p3, t)
  const u = 1 - t
  return { x: u ** 3 * part.p0.x + 3 * u * u * t * part.p1.x + 3 * u * t * t * part.p2.x + t ** 3 * part.p3.x,
    y: u ** 3 * part.p0.y + 3 * u * u * t * part.p1.y + 3 * u * t * t * part.p2.y + t ** 3 * part.p3.y }
}

export function splitPart(part) {
  const a = lerp(part.p0, part.p1, 0.5), b = lerp(part.p1, part.p2, 0.5), c = lerp(part.p2, part.p3, 0.5)
  const d = lerp(a, b, 0.5), e = lerp(b, c, 0.5), mid = lerp(d, e, 0.5)
  return [{ p0: part.p0, p1: a, p2: d, p3: mid }, { p0: mid, p1: e, p2: c, p3: part.p3 }]
}
