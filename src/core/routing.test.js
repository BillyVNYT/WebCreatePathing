import test from 'node:test'
import assert from 'node:assert/strict'
import { createSmartRoute, routingSpace, curveIsSafe } from './smartRouting.js'
import { smartParts, partPoint } from './curves.js'
import { pathMetrics, motionTime, poseAtTime, screenToWorld, zoomCameraAt, migrateProject } from './geometry.js'
import { generateJava } from './javaExporter.js'
import { planAndSimulate } from './virtualRobot.js'

const field = { length: 3657.6, width: 3657.6 }
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`)
const line = (length, options = {}) => ({ type: 'linear', p0: { x: 0, y: 0 }, p3: { x: length, y: 0 }, maxVelocity: 250, maxAcceleration: 450, headingMode: 'constant', headingStart: 0, headingEnd: 0, ...options })

test('Dijkstra gives the exact Euclidean shortest route around an expanded rectangle', () => {
  const result = createSmartRoute({ x: -1200, y: 0 }, [{ x: 1200, y: 0 }], [{ x: 0, y: 0, length: 400, width: 400 }], field)
  assert.equal(result.error, undefined)
  near(result.metric.length, 2 * Math.hypot(700, 500) + 1000)
  assert.deepEqual(result.step.p0, { x: -1200, y: 0 })
  assert.deepEqual(result.step.p3, { x: 1200, y: 0 })
})

test('free-space routing preserves exact points, their order and narrow off-grid passages', () => {
  const points = [{ x: -112.3, y: 62.7 }, { x: 600.5, y: 62.7 }, { x: 600.5, y: 900.6 }]
  const route = createSmartRoute({ x: -900.8, y: 62.7 }, points, [], field)
  assert.deepEqual(route.step.waypoints.slice(1), points)
  const zones = [{ x: 0, y: -450, length: 1000, width: 850 }, { x: 0, y: 450, length: 1000, width: 850 }]
  // 50 mm channel, offset from the old 100 mm grid.
  const narrow = createSmartRoute({ x: -1000, y: 7 }, [{ x: 1000, y: 7 }], zones, field, { clearance: 0 })
  assert.equal(narrow.error, undefined)
  near(narrow.metric.length, 2000)
})

test('overlapping obstacles and obstacles clipped by the field keep every edge collision-free', () => {
  const zones = [{ x: -200, y: 0, length: 500, width: 600 }, { x: 200, y: 200, length: 500, width: 600 }, { x: 1300, y: 1350, length: 600, width: 600 }]
  const result = createSmartRoute({ x: -1200, y: 0 }, [{ x: 1200, y: 0 }], zones, field)
  assert.equal(result.error, undefined)
  const space = routingSpace(zones, field)
  assert.ok(smartParts(result.step).every(part => curveIsSafe(part, space)))
})

test('blocked start, blocked destination and a full-width barrier return errors without moving points', () => {
  const point = { x: 0, y: 0, name: 'Target' }, snapshot = { ...point }, zones = [{ x: 0, y: 0, length: 400, width: 400 }]
  assert.ok(createSmartRoute({ x: -1200, y: 0 }, [point], zones, field).error)
  assert.deepEqual(point, snapshot)
  assert.ok(createSmartRoute({ x: 0, y: 0 }, [{ x: 1200, y: 0 }], zones, field).error)
  assert.ok(createSmartRoute({ x: -1200, y: 0 }, [{ x: 1200, y: 0 }], [{ x: 0, y: 0, length: 100, width: 4000 }], field).error)
})

test('time routing uses safe curves when they beat stopping at corners', () => {
  const start = { x: -1200, y: 0 }, points = [{ x: 1200, y: 0 }], zones = [{ x: 0, y: 0, length: 400, width: 400 }]
  const short = createSmartRoute(start, points, zones, field)
  const fast = createSmartRoute(start, points, zones, field, { objective: 'time' })
  assert.ok(fast.step.smartCurve)
  assert.ok(fast.metric.time < short.metric.time)
  assert.ok(smartParts(fast.step).every(part => curveIsSafe(part, routingSpace(zones, field))))
  const via = [{ x: 0, y: 0 }, { x: 900, y: 800 }]
  const smooth = createSmartRoute({ x: -900, y: 0 }, via, [], field, { objective: 'time' })
  assert.ok(smooth.step.smartCurve)
  // Interpolating curves still pass through every required destination.
  for (const point of via) assert.ok(smartParts(smooth.step).some(part => Math.hypot(part.p3.x - point.x, part.p3.y - point.y) < 1e-7))
})

test('continuous curve checking catches collisions between endpoints and sparse samples', () => {
  const space = routingSpace([{ x: 0, y: 300, length: 2, width: 2 }], field, 0)
  const part = { p0: { x: -600, y: 0 }, p1: { x: -200, y: 400 }, p2: { x: 200, y: 400 }, p3: { x: 600, y: 0 } }
  assert.ok(space.segmentSafe(part.p0, part.p3))
  assert.equal(curveIsSafe(part, space), false)
})

test('motion timing matches triangular/trapezoidal profiles and samples accelerated motion', () => {
  for (const length of [0, 10, 137.5, 1000]) near(pathMetrics(line(length)).time, motionTime(length, 250, 450), 0.002)
  const step = line(1000), metric = pathMetrics(step)
  near(poseAtTime([step], 0.1, { x: 0, y: 0, heading: 0 }).x, 0.5 * 450 * 0.1 ** 2)
  near(poseAtTime([step], metric.time, { x: 0, y: 0, heading: 0 }).x, 1000)
  assert.ok(metric.times.every((t, i) => Number.isFinite(t) && (!i || t >= metric.times[i - 1])))
})

test('sharp corners stop, curves obey lateral speed limits, and endpoint duplicates remain finite', () => {
  const waypoints = [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 500 }]
  const sharp = pathMetrics({ ...line(500), type: 'smart', waypoints, smartCurve: false })
  const cornerIndex = sharp.pts.findIndex(p => p.sharp)
  assert.ok(cornerIndex > 0)
  assert.equal(sharp.speeds[cornerIndex], 0)
  const curve = { ...line(500), type: 'smart', waypoints, cornerRadii: [0, 180, 0], smartCurve: true, maxVelocity: 1000 }
  assert.ok(pathMetrics({ ...curve, maxLateralAcceleration: 40 }).time > pathMetrics({ ...curve, maxLateralAcceleration: 1000 }).time)
  const duplicate = pathMetrics({ ...curve, waypoints: [waypoints[0], waypoints[0], ...waypoints.slice(1)] })
  assert.ok(Number.isFinite(duplicate.time))
})

test('saved routes and Java export preserve the same rounded Bezier geometry', () => {
  const step = { ...line(600), type: 'smart', p3: { x: 600, y: 600 }, waypoints: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 600 }], cornerRadii: [0, 200, 0], smartCurve: true }
  const reopened = migrateProject(JSON.parse(JSON.stringify({ segments: [step], field, robot: { x: 0, y: 0, heading: 0 } }))).segments[0]
  assert.deepEqual(reopened.cornerRadii, step.cornerRadii)
  const exported = generateJava([step], { x: 0, y: 0, heading: 0 })
  assert.deepEqual(exported.errors, [])
  const parts = smartParts(step), curves = parts.filter(p => !p.line)
  assert.equal((exported.code.match(/\.splineTo\(/g) || []).length, curves.length)
  const args = [...exported.code.matchAll(/\.splineTo\(([^)]+)\)/g)][0][1].split(',').map(Number)
  const c = curves[0]
  for (const [i, coordinate] of [c.p1.x, c.p1.y, c.p2.x, c.p2.y, c.p3.x, c.p3.y].entries()) near(args[i], coordinate, 0.001)
  near(partPoint(c, 0.5).x, 550)
})

test('zoom stays anchored under the cursor for rapid events, modes and scale limits', () => {
  const point = { x: 217, y: 719 }, initial = { x: 100, y: -80, zoom: 1 }
  const anchor = screenToWorld(point, initial, field)
  let camera = initial
  for (let i = 0; i < 100; i++) {
    camera = zoomCameraAt(camera, field, point, i < 50 ? -80 : 80)
    const world = screenToWorld(point, camera, field)
    near(world.x, anchor.x); near(world.y, anchor.y)
    assert.ok(camera.zoom >= 0.25 && camera.zoom <= 8)
  }
  near(zoomCameraAt(initial, field, point, 3, 1).zoom, zoomCameraAt(initial, field, point, 48).zoom)
  near(zoomCameraAt(initial, field, point, 0.1, 2, 480).zoom, zoomCameraAt(initial, field, point, 48).zoom)
})

test('rollout executes waits and turns in order and applies speed scaling once', async () => {
  const step = line(120), end = { x: 120, y: 0 }
  const project = { segments: [step, { type: 'wait', p0: end, p3: end, durationSeconds: 0.5 }, { type: 'turn', p0: end, p3: end, headingStart: 0, headingEnd: 90, maxAngularVelocity: 90, maxAngularAcceleration: 180 }], startPose: { x: 0, y: 0, heading: 0 }, robot: { lengthMm: 430, widthMm: 380 }, field, obstacles: [] }
  const options = { candidateScales: [1], yieldControl: () => Promise.resolve() }
  const result = await planAndSimulate(project, options)
  assert.ok(result.feasible, result.status)
  assert.equal(result.samples[0].t, 0)
  assert.equal(result.segmentTimings.length, 3)
  const wait = result.segmentTimings[1]
  near(wait.end - wait.start, 0.5)
  assert.ok(result.samples.filter(s => s.t >= wait.start && s.t <= wait.end).every(s => Math.abs(s.x - 120) < 12 && Math.abs(s.heading) < 0.04))
  near(result.samples.at(-1).heading, Math.PI / 2, 0.04)
  const scaled = await planAndSimulate({ ...project, segments: [step] }, { ...options, candidateScales: [0.5] })
  assert.ok(scaled.feasible)
  const movedRefs = scaled.refSamples.filter(s => s.x > 20 && s.x < 100)
  const peak = Math.max(...movedRefs.slice(1).map((p, i) => (p.x - movedRefs[i].x) / (p.t - movedRefs[i].t)))
  near(peak, 60, 0.1)
})
