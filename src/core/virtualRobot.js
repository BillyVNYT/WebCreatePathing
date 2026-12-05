import { clamp, headingAt, pathMetrics, pathPoint, wrapRad } from './geometry.js'

export const MODEL_VERSION = 'billy-vr-web-1.0'
export const MODEL_DEFAULTS = Object.freeze({
  robotProfileId: 'billydrive-user-default', usesPinpoint: false, turnSign: 1,
  forwardPerPower: 1 / 0.0011, strafePerPower: 1 / 0.0016, turnPerPower: 4,
  tauForward: 0.18, tauStrafe: 0.22, tauTurn: 0.16,
  maxAccel: 3000, maxLateralAccel: 3000, maxAngularAccel: 12,
  maxJerk: 30000, maxAngularJerk: 50, massKg: 12, inertiaKgM2: 0.4,
  nominalVoltage: 12, maxVelocity: 120, maxAcceleration: 900, maxLateralAcceleration: 1000,
  maxPathJerk: 4500, maxAngularVelocity: 1, maxPathAngularAcceleration: 4, maxPathAngularJerk: 20,
  maxMovePower: 0.35, maxTurnPower: 0.22, positionGain: 1.5, velocityGain: 0.25,
  headingGain: 2.5, angularVelocityGain: 0.2, settlePositionMm: 12, settleHeadingRad: 2 * Math.PI / 180,
  settleVelocity: 15, settleOmega: 8 * Math.PI / 180, stepSeconds: 0.02,
})

const finite = Number.isFinite
const positive = (n, fallback) => finite(n) && n > 0 ? n : fallback
export const createState = (x = 0, y = 0, heading = 0, vx = 0, vy = 0, omega = 0) => ({ x, y, heading, vx, vy, omega, ax: 0, ay: 0, alpha: 0 })

export function motorPowersToBody(wheels) {
  if (!Array.isArray(wheels) || wheels.length !== 4 || !wheels.every(finite)) throw new Error('Cần 4 motor power hữu hạn theo thứ tự FL, FR, BL, BR.')
  const p = wheels.map(v => clamp(v, -1, 1))
  return [(p[0] + p[1] + p[2] + p[3]) * 0.25, (p[0] - p[1] - p[2] + p[3]) * 0.25, (p[0] - p[1] + p[2] - p[3]) * 0.25]
}

export function stepPhysics(initial, wheels, voltage, dt, params = MODEL_DEFAULTS, residual = [0, 0, 0]) {
  if (!initial || !Object.values(initial).every(finite) || !finite(dt) || dt < 0 || dt > 2) throw new Error('Trạng thái/dt không hợp lệ.')
  const u = motorPowersToBody(wheels), r = residual || [0, 0, 0]
  if (r.length !== 3 || !r.every(finite)) throw new Error('Residual phải có 3 thành phần hữu hạn.')
  let s = { ...initial }
  if (dt === 0) return s
  const n = Math.max(1, Math.ceil(dt / 0.02)), h = dt / n
  const ratio = finite(voltage) && voltage >= 6 && voltage <= 16.8 ? voltage / positive(params.nominalVoltage, 12) : 1
  const afMax = positive(params.maxAccel, 900), arMax = positive(params.maxLateralAccel, 1000), awMax = positive(params.maxAngularAccel, 8)
  const jerk = positive(params.maxJerk, 4500), angularJerk = positive(params.maxAngularJerk, 50), turnSign = params.turnSign < 0 ? -1 : 1
  for (let i = 0; i < n; i++) {
    let c = Math.cos(s.heading), sn = Math.sin(s.heading)
    const vf = s.vx * c - s.vy * sn, vr = s.vx * sn + s.vy * c
    let af = (u[0] * positive(params.forwardPerPower, 909) * ratio - vf) / positive(params.tauForward, 0.18) + clamp(r[0], -500, 500)
    let ar = (u[1] * positive(params.strafePerPower, 625) * ratio - vr) / positive(params.tauStrafe, 0.22) + clamp(r[1], -500, 500)
    let aw = (u[2] * positive(params.turnPerPower, 4) * ratio * turnSign - s.omega) / positive(params.tauTurn, 0.16) + clamp(r[2], -3, 3)
    let effort = Math.sqrt((af / afMax) ** 2 + (ar / arMax) ** 2 + (aw / awMax) ** 2)
    if (effort > 1) { af /= effort; ar /= effort; aw /= effort }
    const mid = s.heading + 0.5 * s.omega * h
    c = Math.cos(mid); sn = Math.sin(mid)
    let ax = af * c + ar * sn, ay = -af * sn + ar * c
    const dax = ax - s.ax, day = ay - s.ay, dj = Math.hypot(dax, day)
    if (dj > jerk * h && dj > 0) { const k = jerk * h / dj; ax = s.ax + dax * k; ay = s.ay + day * k }
    aw = s.alpha + clamp(aw - s.alpha, -angularJerk * h, angularJerk * h)
    const bf = ax * c - ay * sn, br = ax * sn + ay * c
    effort = Math.sqrt((bf / afMax) ** 2 + (br / arMax) ** 2 + (aw / awMax) ** 2)
    if (effort > 1) { ax /= effort; ay /= effort; aw /= effort }
    s.x += s.vx * h + 0.5 * ax * h * h; s.y += s.vy * h + 0.5 * ay * h * h
    s.heading = wrapRad(s.heading + s.omega * h + 0.5 * aw * h * h)
    s.vx += ax * h; s.vy += ay * h; s.omega += aw * h
    s.ax = ax; s.ay = ay; s.alpha = aw
  }
  if (!Object.values(s).every(finite)) throw new Error('Physics tạo ra trạng thái không hữu hạn.')
  return s
}

export function bodyCommandFor(fieldVx, fieldVy, omega, heading, voltage, params = MODEL_DEFAULTS) {
  const ratio = finite(voltage) && voltage >= 6 && voltage <= 16.8 ? voltage / positive(params.nominalVoltage, 12) : 1
  const c = Math.cos(heading), s = Math.sin(heading)
  let f = (fieldVx * c - fieldVy * s) / (positive(params.forwardPerPower, 909) * ratio)
  let r = (fieldVx * s + fieldVy * c) / (positive(params.strafePerPower, 625) * ratio)
  let t = omega / (positive(params.turnPerPower, 4) * ratio * (params.turnSign < 0 ? -1 : 1))
  const limit = clamp(Math.abs(params.maxMovePower), 0, 1), magnitude = Math.hypot(f, r)
  if (magnitude > limit && magnitude > 0) { f *= limit / magnitude; r *= limit / magnitude }
  t = clamp(t, -Math.abs(params.maxTurnPower), Math.abs(params.maxTurnPower))
  const wheels = [f + r + t, f - r - t, f - r + t, f + r - t]
  const scale = Math.max(1, ...wheels.map(Math.abs))
  return wheels.map(v => v / scale)
}

function segmentEndHeading(step, previous) {
  if (step.type === 'turn' || step.type === 'pose') return Number(step.headingEnd || 0) * Math.PI / 180
  return Number(step.headingEnd ?? previous * 180 / Math.PI) * Math.PI / 180
}
function buildGeometry(steps, startPose, velocityScale, params) {
  const points = [], events = []
  let current = { x: startPose.x, y: startPose.y, heading: startPose.heading }, previousHeading = current.heading
  const maxVelocity = positive(params.maxVelocity, 120) * velocityScale
  for (const step of steps) {
    if (step.type === 'wait' || step.type === 'action' || step.type === 'turn') {
      events.push({ type: step.type, step, start: { ...current }, fromIndex: points.length - 1 })
      if (step.type === 'turn') { current.heading = segmentEndHeading(step, previousHeading); previousHeading = current.heading }
      continue
    }
    const metric = pathMetrics(step), n = Math.max(4, Math.min(400, Math.ceil(metric.length / 25)))
    for (let i = points.length ? 1 : 0; i <= n; i++) {
      const t = i / n, pos = pathPoint(step, t), before = pathPoint(step, Math.max(0, t - 0.002)), after = pathPoint(step, Math.min(1, t + 0.002))
      const headingDeg = step.headingMode === 'tangent' ? Math.atan2(-(after.y - before.y), after.x - before.x) * 180 / Math.PI : Number(step.headingStart ?? previousHeading * 180 / Math.PI) + (step.headingMode === 'linear' || step.type === 'pose' ? ((Number(step.headingEnd || 0) - Number(step.headingStart || 0) + 540) % 360 - 180) * t : 0)
      points.push({ x: pos.x, y: pos.y, heading: headingDeg * Math.PI / 180, maxV: Math.min(maxVelocity, Number(step.maxVelocity) || maxVelocity), maxA: Math.min(positive(params.maxAcceleration, 900), Number(step.maxAcceleration) || positive(params.maxAcceleration, 900)), headingGain: step.headingMode === 'tangent' ? 1 : 0 })
      if (i === n) { current = { ...pos, heading: headingDeg * Math.PI / 180 }; previousHeading = current.heading }
    }
  }
  return { points, events, end: current }
}

export function robotFootprintCollision(pose, robot, field, obstacles) {
  const length = robot.lengthMm, width = robot.widthMm, c = Math.cos(pose.heading), s = Math.sin(pose.heading)
  const corners = [[-length / 2, -width / 2], [length / 2, -width / 2], [length / 2, width / 2], [-length / 2, width / 2]].map(([x, y]) => ({ x: pose.x + c * x + s * y, y: pose.y - s * x + c * y }))
  if (corners.some(p => Math.abs(p.x) > field.length / 2 || Math.abs(p.y) > field.width / 2)) return { collision: true, object: 'field-boundary' }
  for (const z of obstacles) {
    const l = z.length || z.size || 420, w = z.width || z.size || 420
    // Rectangle-vs-rectangle SAT over world axes and robot axes.
    const axes = [[1, 0], [0, 1], [c, -s], [s, c]], box = [{ x: z.x - l / 2, y: z.y - w / 2 }, { x: z.x + l / 2, y: z.y - w / 2 }, { x: z.x + l / 2, y: z.y + w / 2 }, { x: z.x - l / 2, y: z.y + w / 2 }]
    let overlaps = true
    for (const [ax, ay] of axes) {
      const a = corners.map(p => p.x * ax + p.y * ay), b = box.map(p => p.x * ax + p.y * ay)
      if (Math.max(...a) < Math.min(...b) || Math.max(...b) < Math.min(...a)) { overlaps = false; break }
    }
    if (overlaps) return { collision: true, object: z.name || 'obstacle' }
  }
  return { collision: false, object: null }
}

async function simulateCandidate(project, scale, params, shouldCancel, yieldControl) {
  const built = buildGeometry(project.segments, project.startPose, scale, params)
  if (!built.points.length && !built.events.length) return { feasible: false, status: 'Path rỗng.' }
  const pts = built.points
  const cumulative = new Array(pts.length).fill(0)
  for (let i = 1; i < pts.length; i++) cumulative[i] = cumulative[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  const distance = cumulative.at(-1) || 0, step = params.stepSeconds || 0.02, samples = [], refSamples = []
  let state = createState(project.startPose.x, project.startPose.y, project.startPose.heading), time = 0, progress = 0, speed = Math.hypot(state.vx, state.vy), accel = 0, collision = null, maxTrackError = 0
  const unknownActions = project.segments.filter(s => s.type === 'action' && !Number.isFinite(Number(s.estimatedSeconds))).length
  let iterations = 0, limit = Math.ceil(120 / step)
  while (progress < distance - 1 || Math.hypot(state.vx, state.vy) > params.settleVelocity || Math.abs(state.omega) > params.settleOmega) {
    if (++iterations > limit) return { feasible: false, status: 'Vượt giới hạn thời gian mô phỏng 120 s.', samples, refSamples, duration: time, collision }
    if ((iterations & 63) === 0) { if (shouldCancel()) return { cancelled: true }; await yieldControl() }
    const i = Math.min(pts.length - 2, Math.max(0, cumulative.findIndex(s => s >= progress) - 1)), a = pts[i] || pts[0], b = pts[i + 1] || a
    const ds = Math.max(1e-6, cumulative[i + 1] - cumulative[i]), f = clamp((progress - cumulative[i]) / ds, 0, 1)
    const ref = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, heading: wrapRad(a.heading + wrapRad(b.heading - a.heading) * f) }
    const remaining = Math.max(0, distance - progress), maxV = Math.min(a.maxV || params.maxVelocity, b.maxV || params.maxVelocity) * scale
    const targetSpeed = Math.min(maxV, Math.sqrt(2 * positive(a.maxA, params.maxAcceleration) * remaining))
    const desiredAccel = clamp((targetSpeed - speed) / step, -positive(params.maxAcceleration, 900), positive(params.maxAcceleration, 900))
    accel += clamp(desiredAccel - accel, -positive(params.maxPathJerk, 4500) * step, positive(params.maxPathJerk, 4500) * step)
    speed = clamp(speed + accel * step, 0, maxV)
    const vxRef = b.x === a.x && b.y === a.y ? 0 : (b.x - a.x) / ds * speed
    const vyRef = b.x === a.x && b.y === a.y ? 0 : (b.y - a.y) / ds * speed
    const ex = ref.x - state.x, ey = ref.y - state.y
    maxTrackError = Math.max(maxTrackError, Math.hypot(ex, ey))
    const command = bodyCommandFor(vxRef + params.positionGain * ex, vyRef + params.positionGain * ey, params.headingGain * wrapRad(ref.heading - state.heading) - params.angularVelocityGain * state.omega, state.heading, project.voltage || params.nominalVoltage, params)
    state = stepPhysics(state, command, project.voltage || params.nominalVoltage, step, params)
    progress = Math.min(distance, progress + speed * step)
    time += step
    const sample = { t: time, ...state, progressMm: progress, reference: ref }
    samples.push(sample); refSamples.push({ t: time, ...ref })
    const hit = robotFootprintCollision(state, project.robot, project.field, project.obstacles || [])
    if (hit.collision && !collision) collision = { t: time, ...hit }
  }
  // Known waits/actions contribute explicitly. Unknown hardware actions remain unknown, never zero-time claims.
  let knownWait = 0
  for (const s of project.segments) if (s.type === 'wait') knownWait += Math.max(0, Number(s.durationSeconds) || 0); else if (s.type === 'action' && Number.isFinite(Number(s.estimatedSeconds))) knownWait += Math.max(0, Number(s.estimatedSeconds))
  time += knownWait
  const endError = Math.hypot(state.x - built.end.x, state.y - built.end.y), headingError = Math.abs(wrapRad(state.heading - built.end.heading))
  const feasible = !collision && endError <= Math.max(project.robot.positionToleranceMm || params.settlePositionMm, 20) && headingError <= Math.max(project.robot.headingToleranceRad || params.settleHeadingRad, 0.05)
  return { feasible, status: collision ? `Footprint va chạm ${collision.object} (lấy mẫu ${step * 1000} ms).` : feasible ? 'Ứng viên đạt điều kiện rollout của browser.' : `Sai số cuối ${endError.toFixed(1)} mm / ${(headingError * 180 / Math.PI).toFixed(1)}° vượt ngưỡng.`, duration: time, knownWait, unknownActions, endErrorMm: endError, endHeadingErrorRad: headingError, maxTrackErrorMm: maxTrackError, collision, samples, refSamples, cost: time + endError * 0.002 + maxTrackError * 0.001 }
}

export async function planAndSimulate(project, options = {}) {
  const params = { ...MODEL_DEFAULTS, ...project.model, ...options.params, maxMovePower: project.maxMovePower || MODEL_DEFAULTS.maxMovePower, maxTurnPower: project.maxTurnPower || MODEL_DEFAULTS.maxTurnPower }
  const candidates = options.candidateScales || [1, 0.85, 0.7, 0.55]
  let best = null, examined = 0
  for (const scale of candidates) {
    if (options.shouldCancel?.()) return { cancelled: true }
    const result = await simulateCandidate(project, scale, params, options.shouldCancel || (() => false), options.yieldControl || (() => new Promise(r => setTimeout(r, 0))))
    if (result.cancelled) return result
    examined++
    result.speedScale = scale
    if (result.feasible && (!best || result.cost < best.cost)) best = result
  }
  return { ...best, feasible: Boolean(best), status: best?.status || 'Không có phương án đạt giới hạn trong các ứng viên đã thử.', candidatesExamined: examined, modelVersion: MODEL_VERSION, model: params, source: 'virtual-plan', sourceNote: 'Mô hình bước vật lý được port từ BillyDriveLib VRPhysics v2.4; chọn timing bằng rollout ứng viên trên browser, không phải VRPlanner.java được port nguyên thuật toán.' }
}

export async function replayMotorLog(log, params = MODEL_DEFAULTS, shouldCancel = () => false, yieldControl = () => new Promise(r => setTimeout(r, 0))) {
  const events = log.samples.filter(s => Array.isArray(s.motorPowers))
  if (!events.length) return { samples: [], status: 'Log không có motorPowers; chỉ có thể so sánh measured pose với planned simulation.' }
  const dt = params.stepSeconds || 0.02, start = log.startPose
  let state = createState(start.x, start.y, start.heading), wheels = [0, 0, 0, 0], t = events[0].t
  const endT = events.at(-1).t, samples = [{ t: 0, ...state }], times = events.map(e => e.t)
  let ei = 0, n = 0
  while (t < endT - 1e-9) {
    if ((++n & 63) === 0) { if (shouldCancel()) return { cancelled: true }; await yieldControl() }
    while (ei < events.length && events[ei].t <= t + 1e-9) { wheels = events[ei].motorPowers; ei++ }
    const nextEvent = times.find(x => x > t + 1e-9) ?? endT, h = Math.min(dt, nextEvent - t, endT - t)
    state = stepPhysics(state, wheels, events[Math.max(0, ei - 1)]?.voltage || params.nominalVoltage, h, params)
    t += h
    if (Math.abs(t / dt - Math.round(t / dt)) < 1e-6 || Math.abs(t - nextEvent) < 1e-9) samples.push({ t, ...state })
  }
  return { samples, status: 'Replay tích phân lệnh motor theo timestamp; timestamp đổi lệnh được giữ chính xác và tích phân chia bước không quá 20 ms.', source: 'motor-replay' }
}
