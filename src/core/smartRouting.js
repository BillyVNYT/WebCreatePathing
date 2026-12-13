import { pathMetrics } from './geometry.js'
import { roundedParts, smartParts, splitPart } from './curves.js'

const EPS = 1e-7
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const bounds = (zone, margin) => ({
  minX: zone.x - (zone.length || zone.size || 420) / 2 - margin,
  maxX: zone.x + (zone.length || zone.size || 420) / 2 + margin,
  minY: zone.y - (zone.width || zone.size || 420) / 2 - margin,
  maxY: zone.y + (zone.width || zone.size || 420) / 2 + margin,
})
const inside = (p, r) => p.x > r.minX + EPS && p.x < r.maxX - EPS && p.y > r.minY + EPS && p.y < r.maxY - EPS

export function routingSpace(zones, field, clearance = 300, extraMargin = 0) {
  const fieldBox = { minX: -field.length / 2 + clearance, maxX: field.length / 2 - clearance, minY: -field.width / 2 + clearance, maxY: field.width / 2 - clearance }
  const boxes = zones.map(z => bounds(z, clearance + extraMargin))
  const pointSafe = p => Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= fieldBox.minX - EPS && p.x <= fieldBox.maxX + EPS && p.y >= fieldBox.minY - EPS && p.y <= fieldBox.maxY + EPS && !boxes.some(b => inside(p, b))
  const segmentSafe = (a, b) => {
    if (!pointSafe(a) || !pointSafe(b)) return false
    for (const box of boxes) {
      let low = 0, high = 1
      for (const axis of ['X', 'Y']) {
        const key = axis.toLowerCase(), delta = b[key] - a[key], min = box[`min${axis}`] + EPS, max = box[`max${axis}`] - EPS
        if (Math.abs(delta) < EPS) {
          if (a[key] <= min || a[key] >= max) { high = -1; break }
        } else {
          const t1 = (min - a[key]) / delta, t2 = (max - a[key]) / delta
          low = Math.max(low, Math.min(t1, t2)); high = Math.min(high, Math.max(t1, t2))
        }
      }
      if (low < high && high > 0 && low < 1) return false
    }
    return true
  }
  return { fieldBox, boxes, pointSafe, segmentSafe }
}

function visibilityGraph(space) {
  const nodes = [], seen = new Set(), all = [...space.boxes, space.fieldBox]
  const add = p => {
    const key = `${p.x.toFixed(6)},${p.y.toFixed(6)}`
    if (!seen.has(key) && space.pointSafe(p)) { seen.add(key); nodes.push(p) }
  }
  for (const a of all) {
    for (const x of [a.minX, a.maxX]) for (const y of [a.minY, a.maxY]) add({ x, y })
    for (const b of all) {
      if (a === b) continue
      for (const x of [a.minX, a.maxX]) for (const y of [b.minY, b.maxY]) {
        if (x >= b.minX && x <= b.maxX && y >= a.minY && y <= a.maxY) add({ x, y })
      }
    }
  }
  const edges = nodes.map(() => [])
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    if (space.segmentSafe(nodes[i], nodes[j])) {
      const weight = distance(nodes[i], nodes[j])
      edges[i].push([j, weight]); edges[j].push([i, weight])
    }
  }
  return { nodes, edges, space }
}

function shortestLeg(graph, start, end) {
  const { space } = graph
  if (!space.pointSafe(start) || !space.pointSafe(end)) return null
  if (space.segmentSafe(start, end)) return [start, end]
  const nodes = [start, end, ...graph.nodes], edges = [[], [], ...graph.edges.map(list => list.map(([i, w]) => [i + 2, w]))]
  for (let i = 0; i < 2; i++) for (let j = 2; j < nodes.length; j++) {
    if (space.segmentSafe(nodes[i], nodes[j])) {
      const weight = distance(nodes[i], nodes[j]); edges[i].push([j, weight]); edges[j].push([i, weight])
    }
  }
  const costs = nodes.map(() => Infinity), previous = nodes.map(() => -1), visited = new Set()
  costs[0] = 0
  // Dense visibility graph: O(V²) Dijkstra avoids sorting the queue on every step.
  for (let n = 0; n < nodes.length; n++) {
    let current = -1
    for (let i = 0; i < nodes.length; i++) if (!visited.has(i) && (current < 0 || costs[i] < costs[current])) current = i
    if (current < 0 || !Number.isFinite(costs[current])) return null
    if (current === 1) {
      const route = []
      for (let i = 1; i >= 0; i = previous[i]) route.push(nodes[i])
      return route.reverse()
    }
    visited.add(current)
    for (const [next, weight] of edges[current]) if (costs[current] + weight < costs[next] - EPS) {
      costs[next] = costs[current] + weight; previous[next] = current
    }
  }
  return null
}

// Subdivision uses Bezier convex hulls, so a curve cannot skip a thin obstacle.
export function curveIsSafe(part, space, depth = 0) {
  if (part.line) return space.segmentSafe(part.p0, part.p3)
  const hull = [part.p0, part.p1, part.p2, part.p3]
  if (!space.pointSafe(part.p0) || !space.pointSafe(part.p3)) return false
  const minX = Math.min(...hull.map(p => p.x)), maxX = Math.max(...hull.map(p => p.x)), minY = Math.min(...hull.map(p => p.y)), maxY = Math.max(...hull.map(p => p.y))
  const f = space.fieldBox
  const hullSafe = minX >= f.minX - EPS && maxX <= f.maxX + EPS && minY >= f.minY - EPS && maxY <= f.maxY + EPS && space.boxes.every(b => maxX <= b.minX + EPS || minX >= b.maxX - EPS || maxY <= b.minY + EPS || minY >= b.maxY - EPS)
  if (hullSafe) return true
  if (depth >= 16) return false
  return splitPart(part).every(piece => curveIsSafe(piece, space, depth + 1))
}

export function createSmartRoute(start, smartPoints, zones, field, options = {}) {
  if (!smartPoints.length) return { error: 'Thêm ít nhất một Smart Point trước.' }
  const clearance = options.clearance ?? 300, objective = options.objective || 'distance'
  const baseSpace = routingSpace(zones, field, clearance), destinations = [start, ...smartPoints]
  const invalidIndex = destinations.findIndex(p => !baseSpace.pointSafe(p))
  if (invalidIndex >= 0) return { error: invalidIndex === 0 ? 'Vị trí bắt đầu không đủ khoảng trống cho robot.' : `${smartPoints[invalidIndex - 1].name || `Smart Point ${invalidIndex}`} nằm trong vùng cấm hoặc quá sát biên sân.` }
  let best = null, shortestLength = Infinity
  for (const margin of objective === 'distance' ? [0] : [0, 40, 100, 200]) {
    const graph = visibilityGraph(routingSpace(zones, field, clearance, margin)), route = [start], mandatory = new Set([0])
    let failed = false
    for (let i = 1; i < destinations.length; i++) {
      const leg = shortestLeg(graph, destinations[i - 1], destinations[i])
      if (!leg) { failed = true; break }
      for (const point of leg.slice(1)) if (distance(route.at(-1), point) > EPS) route.push(point)
      mandatory.add(route.length - 1)
    }
    if (failed) continue
    if (route.length < 2) route.push({ ...start })
    const makeStep = radii => ({ type: 'smart', p0: { ...start }, p3: { ...route.at(-1) }, waypoints: route.map(p => ({ x: p.x, y: p.y })), cornerRadii: radii, smartCurve: radii.some(r => r > 0), maxVelocity: options.maxVelocity || 250, maxAcceleration: options.maxAcceleration || 450, maxAngularVelocity: options.maxAngularVelocity || 180, headingMode: options.headingMode || 'constant', headingStart: options.headingStart || 0, headingEnd: options.headingEnd ?? options.headingStart ?? 0 })
    const radii = route.map(() => 0)
    if (margin === 0) shortestLength = pathMetrics(makeStep(radii)).length
    if (objective === 'time') {
      for (let i = 1; i < route.length - 1; i++) {
        if (mandatory.has(i)) continue
        for (const radius of [400, 250, 150, 80, 40, 15]) {
          const trial = [...radii]; trial[i] = radius
          if (roundedParts(route, trial).every(part => curveIsSafe(part, baseSpace))) { radii[i] = radius; break }
        }
      }
    }
    let step = makeStep(radii), metric = pathMetrics(step)
    if (objective === 'time' && route.length > 2) {
      const interpolated = { ...step, cornerRadii: undefined, smartCurve: true }
      if (smartParts(interpolated).every(part => curveIsSafe(part, baseSpace))) {
        const smoothMetric = pathMetrics(interpolated)
        if (smoothMetric.time < metric.time) { step = interpolated; metric = smoothMetric }
      }
    }
    if (!best || (objective === 'distance' ? metric.length < best.metric.length - EPS || Math.abs(metric.length - best.metric.length) <= EPS && metric.time < best.metric.time : metric.time < best.metric.time)) best = { step, metric }
  }
  return best ? { ...best, shortestLength } : { error: 'Không có đường nối tới các Smart Point. Hãy kiểm tra vùng cấm và khoảng trống cho robot.' }
}
