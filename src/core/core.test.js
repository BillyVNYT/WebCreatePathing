import test from 'node:test'
import assert from 'node:assert/strict'
import { fieldToStartLocal, startLocalToField, migrateProject } from './geometry.js'
import { createState, stepPhysics, motorPowersToBody, robotFootprintCollision, replayMotorLog } from './virtualRobot.js'
import { generateJava } from './javaExporter.js'
import { validateTelemetry, parseTelemetryFile, compareTrace } from './telemetry.js'

test('field and start-local coordinates round-trip across headings', () => {
  const point = { x: 732, y: -418 }
  for (const heading of [0, Math.PI / 2, -Math.PI / 2, Math.PI, 2.4]) {
    const start = { x: -910, y: 117, heading }
    const local = fieldToStartLocal(point, start)
    const world = startLocalToField(local, start)
    assert.ok(Math.abs(world.x - point.x) < 1e-8)
    assert.ok(Math.abs(world.y - point.y) < 1e-8)
  }
})

test('project migration converts legacy degree headings once and old curves to smart routes', () => {
  const old = { format: 'billypath-project', version: 2, field: { length: 3657.6, width: 3657.6 }, robot: { x: 10, y: 20, heading: 90 }, segments: [{ id: 's', type: 'spline', p0: { x: 10, y: 20 }, p3: { x: 30, y: 40 }, waypoints: [{ x: 10, y: 20 }, { x: 30, y: 40 }] }] }
  const migrated = migrateProject(old)
  assert.equal(migrated.startPose.heading, Math.PI / 2)
  assert.equal(migrated.segments[0].type, 'smart')
  const reopened = migrateProject({ ...migrated, startPose: { x: 10, y: 20, heading: Math.PI / 2 } })
  assert.equal(reopened.startPose.heading, Math.PI / 2)
})

test('physics uses FL FR BL BR wheel mix and zero power brakes toward rest', () => {
  assert.deepEqual(motorPowersToBody([1, 1, 1, 1]), [1, 0, 0])
  const moved = stepPhysics(createState(), [0.3, 0.3, 0.3, 0.3], 12, 0.1)
  assert.ok(moved.x > 0)
  let braking = moved
  for (let i = 0; i < 100; i++) braking = stepPhysics(braking, [0, 0, 0, 0], 12, 0.02)
  assert.ok(Math.hypot(braking.vx, braking.vy) < Math.hypot(moved.vx, moved.vy))
})

test('oriented footprint rejects field and rectangle collisions', () => {
  const robot = { lengthMm: 430, widthMm: 380 }, field = { length: 1000, width: 1000 }
  assert.equal(robotFootprintCollision({ x: 0, y: 0, heading: 0 }, robot, field, []).collision, false)
  assert.equal(robotFootprintCollision({ x: 420, y: 0, heading: Math.PI / 4 }, robot, field, []).object, 'field-boundary')
  assert.equal(robotFootprintCollision({ x: 0, y: 0, heading: Math.PI / 4 }, robot, field, [{ x: 0, y: 0, length: 100, width: 100 }]).collision, true)
})

test('Java export uses verified PathBuilder calls, start-local transform, waits and typed hooks', () => {
  const steps = [
    { id: '1', name: 'Line', type: 'linear', p0: { x: 100, y: 100 }, p3: { x: 100, y: 300 }, corridorMm: 0, actions: [] },
    { id: '2', name: 'Wait', type: 'wait', p0: { x: 100, y: 300 }, p3: { x: 100, y: 300 }, durationSeconds: 0.5, actions: [] },
    { id: '3', name: 'Hook', type: 'action', action: { type: 'hook', name: 'raiseClaw' }, actions: [] },
  ]
  const result = generateJava(steps, { x: 100, y: 100, heading: Math.PI / 2 }, 'TestAuto')
  assert.deepEqual(result.errors, [])
  assert.match(result.code, /\.lineTo\(-200, 0\)/)
  assert.match(result.code, /\.waitSeconds\(0\.5\)/)
  assert.match(result.code, /BillyDriveLib\.Actions\.instant\(\(\) -> raiseClaw\(\)\)/)
  assert.match(result.code, /finally \{/)
  const reserved = generateJava([{ id: 'x', type: 'action', name: 'call', action: { type: 'hook', name: 'class' } }], { x: 0, y: 0, heading: 0 }, 'class')
  assert.match(reserved.code, /public class on_class/)
  assert.match(reserved.code, /private void on_class\(\)/)
  assert.ok(generateJava([{ id: 'x', type: 'unsupported' }], { x: 0, y: 0, heading: 0 }).errors.length)
})

test('telemetry validates measured logs, rejects false completion assumptions and compares aligned samples', () => {
  const log = validateTelemetry({ schemaVersion: 1, sessionId: 'session-1', pathId: 'path-1', source: 'measured', outcome: 'completed', frame: 'field', startPose: { x: 0, y: 0, heading: 0 }, units: { distance: 'mm', angle: 'rad', time: 's' }, samples: [{ t: 0, x: 0, y: 0, heading: 0 }, { t: 0.1, x: 100, y: 0, heading: 0 }] })
  const metrics = compareTrace(log, [{ t: 0, x: 0, y: 0, heading: 0 }, { t: 0.1, x: 95, y: 0, heading: 0 }])
  assert.equal(metrics.count, 2)
  assert.equal(metrics.positionFinalMm, 5)
  assert.throws(() => validateTelemetry({ ...log, outcome: 'stopped' }), /outcome/)
})

test('CSV import requires an explicit manifest and preserves motor sample fields', async () => {
  const manifest = { schemaVersion: 1, sessionId: 'csv-1', pathId: 'p', source: 'demo', outcome: 'demo', frame: 'field', startPose: { x: 0, y: 0, heading: 0 }, units: { distance: 'mm', angle: 'rad', time: 's' } }
  const text = `#BillyPathLog ${JSON.stringify(manifest)}\nt_s,x_mm,y_mm,heading_rad,motor_fl,motor_fr,motor_bl,motor_br,voltage_v\n0,0,0,0,0,0,0,0,12\n0.1,1,0,0,0.2,0.2,0.2,0.2,12\n`
  const file = { size: text.length, name: 'sample.csv', text: async () => text }
  const parsed = await parseTelemetryFile(file)
  assert.equal(parsed.samples.length, 2)
  assert.deepEqual(parsed.samples[1].motorPowers, [0.2, 0.2, 0.2, 0.2])
})

test('motor log replay keeps command event timestamps and integrates no larger than 20ms', async () => {
  const log = { startPose: { x: 0, y: 0, heading: 0 }, samples: [{ t: 0, motorPowers: [0.25, 0.25, 0.25, 0.25], voltage: 12 }, { t: 0.055, motorPowers: [0, 0, 0, 0], voltage: 12 }] }
  const result = await replayMotorLog(log)
  assert.equal(result.samples.at(-1).t, 0.055)
  assert.ok(result.samples.every((sample, i, arr) => i === 0 || sample.t - arr[i - 1].t <= 0.02 + 1e-9))
})
