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
  if (step.type === 'smart') {
    const pts = step.waypoints?.length >= 2 ? step.waypoints : [step.p0, step.p3]
    if (step.smartCurve === false) {
      const z = t * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(z)), u = z - i
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * u, y: pts[i].y + (pts[i + 1].y - pts[i].y) * u }
    }
    return catmullRom(pts, t)
  }
  return bezierPoint(step, t)
}

export const samplePath = (step, n = 120) => Array.from({ length: n + 1 }, (_, i) => pathPoint(step, i / n))

export function pathMetrics(step) {
  if (step.type === 'wait' || step.type === 'action') return { length: 0, time: step.type === 'wait' ? Math.max(0, Number(step.durationSeconds) || 0) : null, pts: [step.p0, step.p0] }
  if (step.type === 'turn') return { length: 0, time: Math.abs(angularDeltaDeg(step.headingStart || 0, step.headingEnd || 0)) / Math.max(1, step.maxAngularVelocity || 90), pts: [step.p0, step.p0] }
  const pts = samplePath(step, 180)
  const length = pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0)
  const v = Math.max(1, Number(step.maxVelocity) || 250), a = Math.max(1, Number(step.maxAcceleration) || 450)
  const t = length < 1e-8 ? 0 : length <= v * v / a ? 2 * Math.sqrt(length / a) : 2 * v / a + (length - v * v / a) / v
  return { length, time: t, pts }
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
      const duration = step.type === 'wait' ? Math.max(0, Number(step.durationSeconds) || 0) : 0
      if (elapsed >= duration) { elapsed -= duration; continue }
      return pose
    }
    if (step.type === 'turn') {
      const duration = m.time || 1e-6, f = clamp(elapsed / duration, 0, 1)
      if (elapsed >= duration) { elapsed -= duration; pose = { ...step.p0, heading: step.headingEnd }; continue }
      return { ...step.p0, heading: step.headingStart + angularDeltaDeg(step.headingStart, step.headingEnd) * f }
    }
    if (elapsed >= m.time) { elapsed -= m.time; const last = m.pts.at(-1), before = m.pts.at(-2); pose = { ...step.p3, heading: headingAt(step, 1, last.x - before.x, last.y - before.y, pose.heading) }; continue }
    const f = m.time > 0 ? clamp(elapsed / m.time, 0, 1) : 1, p = pathPoint(step, f), q = pathPoint(step, Math.min(1, f + 0.001))
    return { ...p, heading: headingAt(step, f, q.x - p.x, q.y - p.y, pose.heading) }
  }
  return pose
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
