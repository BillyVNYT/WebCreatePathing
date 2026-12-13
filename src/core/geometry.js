import { smartParts, partPoint } from './curves.js'

export const FIELD_MM = 3657.6
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
export const uid = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2, 10)
export const wrapRad = a => Math.atan2(Math.sin(a), Math.cos(a))
export const wrapDeg = a => ((a + 540) % 360) - 180
export const angularDeltaDeg = (a, b) => wrapDeg(b - a)

export const STEP_TYPES = [
  { value: 'linear', label: 'Line', description: 'Straight translation, hold heading' },
  { value: 'pose', label: 'Line to pose', description: 'Translate and turn together' },
  { value: 'bezier', label: 'Cubic Bezier', description: 'Two control points' },
  { value: 'turn', label: 'Turn', description: 'Rotate in place' },
  { value: 'wait', label: 'Wait', description: 'Wait for a known duration' },
  { value: 'action', label: 'Action', description: 'Sequential typed action' },
]

export function newStep(start = { x: 0, y: 0, heading: 0 }, index = 0, type = 'bezier') {
  const end = { x: start.x + 800, y: start.y + 260 }
  return {
    id: uid(), name: `Step ${index + 1}`, type,
    p0: { x: start.x, y: start.y }, p1: { x: start.x + 260, y: start.y },
    p2: { x: start.x + 540, y: start.y + 220 }, p3: end,
    center: { x: start.x + 400, y: start.y + 360 },
    headingMode: type === 'pose' ? 'linear' : 'constant',
    headingStart: start.heading || 0, headingEnd: start.heading || 0,
    maxVelocity: 250, maxAcceleration: 450,
    durationSeconds: 1, action: null, actions: [], corridorMm: 0,
  }
}

export const bezierPoint = (s, t) => {
  const u = 1 - t
  return {
    x: u ** 3 * s.p0.x + 3 * u * u * t * s.p1.x + 3 * u * t * t * s.p2.x + t ** 3 * s.p3.x,
    y: u ** 3 * s.p0.y + 3 * u * u * t * s.p1.y + 3 * u * t * t * s.p2.y + t ** 3 * s.p3.y,
  }
}

export function catmullRom(points, t) {
  if (points.length < 2) return points[0] || { x: 0, y: 0 }
  const scaled = t * (points.length - 1)
  const i = Math.min(points.length - 2, Math.floor(scaled)), u = scaled - i
  const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(points.length - 1, i + 2)]
  const f = (p0, p1, p2, p3) => 0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u)
  return { x: f(a.x, b.x, c.x, d.x), y: f(a.y, b.y, c.y, d.y) }
}

export function pathPoint(step, t) {
  if (step.type === 'turn' || step.type === 'wait' || step.type === 'action') return { ...step.p0 }
  if (step.type === 'pose' || step.type === 'linear' || step.type === 'line') return {
    x: step.p0.x + (step.p3.x - step.p0.x) * t,
    y: step.p0.y + (step.p3.y - step.p0.y) * t,
  }
  if (step.type === 'arc') {
    const u = 1 - t, c = step.center || { x: (step.p0.x + step.p3.x) / 2, y: (step.p0.y + step.p3.y) / 2 }
    return { x: u * u * step.p0.x + 2 * u * t * c.x + t * t * step.p3.x, y: u * u * step.p0.y + 2 * u * t * c.y + t * t * step.p3.y }
  }
  if (['smart', 'spline', 'polyline'].includes(step.type)) {
    const parts = smartParts(step.type === 'polyline' ? { ...step, smartCurve: false } : step)
    if (!parts.length) return { ...step.p0 }
    const z = clamp(t, 0, 1) * parts.length, i = Math.min(parts.length - 1, Math.floor(z))
    return partPoint(parts[i], z - i)
  }
  return bezierPoint(step, t)
}

export function samplePath(step, n = 120) {
  if (['smart', 'spline', 'polyline'].includes(step.type)) {
    const parts = smartParts(step.type === 'polyline' ? { ...step, smartCurve: false } : step)
    if (!parts.length) return [{ ...step.p0 }, { ...step.p3 }]
    const count = Math.max(4, Math.ceil(n / parts.length)), points = [{ ...parts[0].p0, pathT: 0 }]
    parts.forEach((part, i) => {
      const next = parts[i + 1], a = part.line ? part.p0 : part.p2, b = next && (next.line ? next.p3 : next.p1)
      const dx = part.p3.x - a.x, dy = part.p3.y - a.y, ex = next ? b.x - next.p0.x : 0, ey = next ? b.y - next.p0.y : 0
      const sharp = next && Math.abs(Math.atan2(dx * ey - dy * ex, dx * ex + dy * ey)) > 1e-4
      for (let j = 1; j <= count; j++) points.push({ ...partPoint(part, j / count), pathT: (i + j / count) / parts.length, sharp: j === count && sharp })
    })
    return points
  }
  return Array.from({ length: n + 1 }, (_, i) => ({ ...pathPoint(step, i / n), pathT: i / n }))
}

const metricCache = new WeakMap()
const positive = (v, fallback) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback
export function motionTime(distance, velocity, acceleration) {
  if (distance <= 1e-8) return 0
  const v = positive(velocity, 250), a = positive(acceleration, 450)
  return distance <= v * v / a ? 2 * Math.sqrt(distance / a) : distance / v + v / a
}

export function pathMetrics(step) {
  if (metricCache.has(step)) return metricCache.get(step)
  const metric = calculateMetrics(step)
  metricCache.set(step, metric)
  return metric
}

function calculateMetrics(step) {
  const stationary = time => ({ length: 0, time, pts: [step.p0, step.p0], cumulative: [0, 0], times: [0, time], speeds: [0, 0] })
  if (step.type === 'wait' || step.type === 'action') return stationary(Math.max(0, Number(step.type === 'wait' ? step.durationSeconds : step.action?.estimatedSeconds ?? step.estimatedSeconds) || 0))
  if (step.type === 'turn') return stationary(motionTime(Math.abs(angularDeltaDeg(step.headingStart || 0, step.headingEnd || 0)), step.maxAngularVelocity || 180, step.maxAngularAcceleration || 360))
  const pts = samplePath(step, 240), cumulative = [0]
  for (let i = 1; i < pts.length; i++) cumulative.push(cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y))
  const length = cumulative.at(-1), v = positive(step.maxVelocity, 250), a = positive(step.maxAcceleration, 450)
  const lateral = positive(step.maxLateralAcceleration, a), omega = positive(step.maxAngularVelocity, 180) * Math.PI / 180
  const speeds = pts.map(() => v)
  if (['linear', 'interpolated'].includes(step.headingMode) || step.type === 'pose') {
    const angle = Math.abs(angularDeltaDeg(step.headingStart || 0, step.headingEnd || 0)) * Math.PI / 180
    if (angle > 1e-8) for (let i = 1; i < pts.length; i++) {
      const delta = angle * (pts[i].pathT - pts[i - 1].pathT), ds = cumulative[i] - cumulative[i - 1]
      if (delta > 1e-8) { const cap = omega * ds / delta; speeds[i] = Math.min(speeds[i], cap); speeds[i - 1] = Math.min(speeds[i - 1], cap) }
    }
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const before = pts[i - 1], p = pts[i], after = pts[i + 1]
    const dx = p.x - before.x, dy = p.y - before.y, ex = after.x - p.x, ey = after.y - p.y
    const d1 = Math.hypot(dx, dy), d2 = Math.hypot(ex, ey), chord = Math.hypot(after.x - before.x, after.y - before.y)
    if (d1 < 1e-8 || d2 < 1e-8) continue
    // A discontinuous tangent requires a stop; rounded joins remain continuous.
    const curvature = 2 * Math.abs(dx * ey - dy * ex) / Math.max(1e-8, d1 * d2 * chord)
    if (p.sharp) speeds[i] = 0
    else if (curvature > 1e-8) speeds[i] = Math.min(speeds[i], Math.sqrt(lateral / curvature), step.headingMode === 'tangent' ? omega / curvature : Infinity)
  }
  speeds[0] = 0; speeds[speeds.length - 1] = 0
  for (let i = 1; i < speeds.length; i++) speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i - 1] ** 2 + 2 * a * (cumulative[i] - cumulative[i - 1])))
  for (let i = speeds.length - 2; i >= 0; i--) speeds[i] = Math.min(speeds[i], Math.sqrt(speeds[i + 1] ** 2 + 2 * a * (cumulative[i + 1] - cumulative[i])))
  const times = [0], intervals = []
  for (let i = 1; i < pts.length; i++) {
    const ds = cumulative[i] - cumulative[i - 1], v0 = speeds[i - 1], v1 = speeds[i]
    const limit = Math.max(v0, v1, Math.min(v, (v0 + v1) / 2 || v))
    const peak = Math.min(limit, Math.sqrt(Math.max(0, a * ds + (v0 * v0 + v1 * v1) / 2)))
    const up = (peak - v0) / a, down = (peak - v1) / a
    const cruiseDistance = Math.max(0, ds - (peak * peak - v0 * v0) / (2 * a) - (peak * peak - v1 * v1) / (2 * a))
    const cruise = peak > 1e-8 ? cruiseDistance / peak : 0, duration = up + cruise + down
    intervals.push({ up, cruise, down, peak, a, v0, ds })
    times.push(times.at(-1) + duration)
  }
  return { length, time: times.at(-1), pts, cumulative, times, speeds, intervals }
}

export function headingAt(step, t, dx = 0, dy = 0, fallback = 0) {
  if (step.headingMode === 'tangent') return Math.atan2(-dy, dx) * 180 / Math.PI
  const start = Number(step.headingStart ?? fallback), end = Number(step.headingEnd ?? start)
  if (step.headingMode === 'linear' || step.headingMode === 'interpolated') return start + angularDeltaDeg(start, end) * t
  return start
}

export function poseAtTime(steps, time, startPose) {
  let elapsed = Math.max(0, time), pose = { ...startPose }
  for (const step of steps) {
    const m = pathMetrics(step)
    if (step.type === 'wait' || step.type === 'action') {
      const duration = m.time
      if (elapsed >= duration) { elapsed -= duration; continue }
      return pose
    }
    if (step.type === 'turn') {
      const duration = m.time || 1e-6
      const angle = Math.abs(angularDeltaDeg(step.headingStart || 0, step.headingEnd || 0))
      const f = angle > 1e-8 ? motionDistance(elapsed, angle, step.maxAngularVelocity || 180, step.maxAngularAcceleration || 360) / angle : 1
      if (elapsed >= duration) { elapsed -= duration; pose = { ...step.p0, heading: step.headingEnd }; continue }
      return { ...step.p0, heading: step.headingStart + angularDeltaDeg(step.headingStart, step.headingEnd) * f }
    }
    if (elapsed >= m.time) { elapsed -= m.time; const last = m.pts.at(-1), before = m.pts.at(-2); pose = { ...step.p3, heading: headingAt(step, 1, last.x - before.x, last.y - before.y, pose.heading) }; continue }
    const { point, tangent, pathT } = sampleMotion(m, elapsed)
    return { ...point, heading: headingAt(step, pathT, tangent.x, tangent.y, pose.heading) }
  }
  return pose
}

export function motionDistance(time, distance, velocity, acceleration) {
  const v = positive(velocity, 250), a = positive(acceleration, 450), peak = Math.min(v, Math.sqrt(distance * a))
  const ramp = peak / a, cruise = peak > 0 ? Math.max(0, (distance - peak * peak / a) / peak) : 0
  const t = clamp(time, 0, 2 * ramp + cruise)
  if (t < ramp) return 0.5 * a * t * t
  if (t < ramp + cruise) return 0.5 * peak * ramp + peak * (t - ramp)
  return distance - 0.5 * a * (2 * ramp + cruise - t) ** 2
}

export function sampleMotion(metric, time) {
  let lo = 1, hi = metric.times.length - 1
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (metric.times[mid] < time) lo = mid + 1; else hi = mid }
  const i = lo, segment = metric.intervals?.[i - 1], p = metric.pts[i - 1], q = metric.pts[i]
  let travelled = 0
  if (segment) {
    const { up, cruise, peak, a, v0, ds } = segment, t = clamp(time - metric.times[i - 1], 0, metric.times[i] - metric.times[i - 1])
    if (t < up) travelled = v0 * t + 0.5 * a * t * t
    else if (t < up + cruise) travelled = (v0 + peak) * up / 2 + peak * (t - up)
    else { const down = t - up - cruise; travelled = (v0 + peak) * up / 2 + peak * cruise + peak * down - 0.5 * a * down * down }
    travelled = ds > 1e-8 ? clamp(travelled / ds, 0, 1) : 1
  }
  const pathT = (p.pathT || 0) + ((q.pathT ?? 1) - (p.pathT || 0)) * travelled
  return { point: { x: p.x + (q.x - p.x) * travelled, y: p.y + (q.y - p.y) * travelled }, tangent: { x: q.x - p.x, y: q.y - p.y }, pathT }
}

export function zoomCameraAt(camera, field, point, deltaY, deltaMode = 0, pageSize = 1000) {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? pageSize : 1)
  const zoom = clamp(camera.zoom * Math.exp(-clamp(pixels, -240, 240) * 0.0015), 0.25, 8)
  if (zoom === camera.zoom) return camera
  const anchor = screenToWorld(point, camera, field), scale = 900 * zoom / Math.max(field.length, field.width)
  return { zoom, x: anchor.x - (500 - point.y) / scale, y: anchor.y - (point.x - 500) / scale }
}

// BillyDriveLib field convention: +X forward, +Y right, heading radians CCW.
export function fieldToStartLocal(point, start) {
  const h = start.heading, dx = point.x - start.x, dy = point.y - start.y, c = Math.cos(h), s = Math.sin(h)
  return { x: c * dx - s * dy, y: s * dx + c * dy }
}
export function startLocalToField(point, start) {
  const h = start.heading, c = Math.cos(h), s = Math.sin(h)
  return { x: start.x + c * point.x + s * point.y, y: start.y - s * point.x + c * point.y }
}

export function worldToScreen(point, camera, field) {
  const scale = 900 * camera.zoom / Math.max(field.length, field.width)
  return { x: 500 + (point.y - camera.y) * scale, y: 500 - (point.x - camera.x) * scale }
}
export function screenToWorld(point, camera, field) {
  const scale = 900 * camera.zoom / Math.max(field.length, field.width)
  return { x: camera.x + (500 - point.y) / scale, y: camera.y + (point.x - 500) / scale }
}

export function migrateProject(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.segments)) throw new Error('Project JSON phải có danh sách path/step.')
  const field = input.field || { length: FIELD_MM, width: FIELD_MM, preset: 'custom' }
  const robot = input.startPose || input.robot || { x: 0, y: 0, heading: 0 }
  const startPose = input.startPose
    ? { x: Number(robot.x) || 0, y: Number(robot.y) || 0, heading: Number(robot.heading) || 0 }
    : { x: Number(robot.x) || 0, y: Number(robot.y) || 0, heading: (Number(robot.heading) || 0) * Math.PI / 180 }
  const steps = input.segments.map((s, i) => {
    const type = s.type === 'polyline' || s.type === 'spline' ? 'smart' : s.type
    const fallback = newStep(s.p0 || robot, i, type)
    return { ...fallback, ...s, type, ...(s.type === 'polyline' || s.type === 'spline' ? { smartCurve: s.type === 'spline' } : {}), p0: { ...fallback.p0, ...s.p0 }, p1: { ...fallback.p1, ...s.p1 }, p2: { ...fallback.p2, ...s.p2 }, p3: { ...fallback.p3, ...s.p3 }, actions: Array.isArray(s.actions) ? s.actions.map((a, j) => ({ ...a, type: a.type || 'hook', name: a.name || `onPathAction${j + 1}` })) : [] }
  })
  return {
    schemaVersion: 3, format: 'billypath-project', name: input.name || 'FTC Autonomous',
    field: { length: Number(field.length) || FIELD_MM, width: Number(field.width) || FIELD_MM, preset: field.preset || 'custom' },
    startPose,
    robot: { lengthMm: Number(input.robotProfile?.lengthMm) || 430, widthMm: Number(input.robotProfile?.widthMm) || 380, profileId: input.robotProfile?.profileId || 'user-default' },
    segments: steps, obstacles: Array.isArray(input.obstacles) ? input.obstacles : [], smartPoints: Array.isArray(input.smartPoints) ? input.smartPoints : [],
    imageData: typeof input.imageData === 'string' ? input.imageData : null,
    planner: { corridorMm: Number(input.planner?.corridorMm) || 0, allowCornerRounding: input.planner?.allowCornerRounding === true },
    metadata: { createdAt: input.metadata?.createdAt || new Date().toISOString(), migratedFrom: input.schemaVersion || input.version || 1 },
  }
}

export function rectangleCorners(pose, lengthMm, widthMm) {
  const c = Math.cos(pose.heading), s = Math.sin(pose.heading), hx = lengthMm / 2, hy = widthMm / 2
  return [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([x, y]) => ({ x: pose.x + c * x + s * y, y: pose.y - s * x + c * y }))
}
