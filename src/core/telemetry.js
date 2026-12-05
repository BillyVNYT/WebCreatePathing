import { startLocalToField, wrapRad } from './geometry.js'

export const LOG_SCHEMA_VERSION = 1
export const LIVE_ADAPTER_STATUS = 'UNCONFIGURED: no verified transport endpoint in BillyDriveLib/web repository'
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_SAMPLES = 100_000

const finite = value => Number.isFinite(Number(value))
const asPose = (sample, frame, startPose) => {
  const h = Number(sample.heading)
  const pose = { x: Number(sample.x), y: Number(sample.y), heading: h }
  if (frame === 'start-local') return { ...startLocalToField(pose, startPose), heading: wrapRad(startPose.heading + h) }
  return pose
}

export function validateTelemetry(input) {
  if (!input || typeof input !== 'object') throw new Error('Log phải là JSON object.')
  if (input.schemaVersion !== LOG_SCHEMA_VERSION) throw new Error(`Không hỗ trợ schemaVersion ${input.schemaVersion}; cần ${LOG_SCHEMA_VERSION}.`)
  if (!['field', 'start-local'].includes(input.frame)) throw new Error('frame phải là "field" hoặc "start-local".')
  if (input.units?.distance !== 'mm' || input.units?.angle !== 'rad' || input.units?.time !== 's') throw new Error('Đơn vị log phải khai báo mm, rad, s.')
  if (!input.sessionId || !input.pathId || !Array.isArray(input.samples) || input.samples.length < 2 || input.samples.length > MAX_SAMPLES) throw new Error(`Cần sessionId, pathId và 2..${MAX_SAMPLES} samples.`)
  const startPose = input.startPose
  if (!startPose || !['x', 'y', 'heading'].every(key => finite(startPose[key]))) throw new Error('Log cần startPose hữu hạn (x, y, heading).')
  if (!['measured', 'demo', 'simulation'].includes(input.source)) throw new Error('source phải là measured, demo hoặc simulation.')
  if (!['completed', 'cancelled', 'failed', 'unknown', 'demo'].includes(input.outcome)) throw new Error('outcome phải là completed, cancelled, failed, unknown hoặc demo.')
  const parsed = input.samples.map((sample, index) => {
    if (!finite(sample.t) || !['x', 'y', 'heading'].every(key => finite(sample[key]))) throw new Error(`Sample ${index} thiếu timestamp/pose hữu hạn.`)
    if (Number(sample.t) < 0) throw new Error(`Sample ${index} có timestamp âm.`)
    if (sample.motorPowers !== undefined && (!Array.isArray(sample.motorPowers) || sample.motorPowers.length !== 4 || !sample.motorPowers.every(finite))) throw new Error(`Sample ${index}: motorPowers phải có 4 power hữu hạn.`)
    if (sample.voltage !== undefined && (!finite(sample.voltage) || Number(sample.voltage) < 6 || Number(sample.voltage) > 16.8)) throw new Error(`Sample ${index}: voltage ngoài 6..16.8 V.`)
    const pose = asPose(sample, input.frame, startPose)
    return { ...sample, t: Number(sample.t), ...pose, source: input.source }
  }).sort((a, b) => a.t - b.t)
  const unique = []
  for (const sample of parsed) {
    if (unique.length && unique.at(-1).t === sample.t) unique[unique.length - 1] = sample
    else unique.push(sample)
  }
  if (unique.length < 2) throw new Error('Log cần ít nhất hai timestamp khác nhau.')
  return {
    schemaVersion: 1, sessionId: String(input.sessionId), pathId: String(input.pathId), pathFingerprint: String(input.pathFingerprint || ''),
    source: input.source, outcome: input.outcome, controllerMode: ['SHADOW', 'ACTIVE', 'FALLBACK'].includes(input.controllerMode) ? input.controllerMode : 'unknown',
    frame: 'field', originalFrame: input.frame, startPose: { x: Number(startPose.x), y: Number(startPose.y), heading: Number(startPose.heading) },
    units: { distance: 'mm', angle: 'rad', time: 's' }, samples: unique,
    metadata: input.metadata && typeof input.metadata === 'object' ? input.metadata : {},
    warnings: [...(parsed.length !== unique.length ? [`${parsed.length - unique.length} timestamp trùng đã gộp, giữ mẫu cuối.`] : []), ...(input.outcome === 'unknown' ? ['Không thể suy ra lượt hoàn tất từ log dừng ghi.'] : [])],
  }
}

function parseCsv(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
  if (rows.length < 4 || !rows[0].startsWith('#BillyPathLog ')) throw new Error('CSV must begin with #BillyPathLog {manifest JSON}, then a header and two sample rows.')
  let manifest
  try { manifest = JSON.parse(rows[0].slice('#BillyPathLog '.length)) } catch { throw new Error('CSV manifest JSON is invalid.') }
  const headers = rows[1].split(',').map(h => h.trim())
  const required = ['t_s', 'x_mm', 'y_mm', 'heading_rad']
  if (!required.every(key => headers.includes(key))) throw new Error(`CSV thiếu cột: ${required.filter(x => !headers.includes(x)).join(', ')}.`)
  const index = Object.fromEntries(headers.map((h, i) => [h, i]))
  const samples = rows.slice(2).map(line => {
    const c = line.split(',')
    const get = key => c[index[key]]?.trim()
    const row = { t: Number(get('t_s')), x: Number(get('x_mm')), y: Number(get('y_mm')), heading: Number(get('heading_rad')) }
    if (index.motor_fl !== undefined) row.motorPowers = ['motor_fl', 'motor_fr', 'motor_bl', 'motor_br'].map(k => Number(get(k)))
    if (index.voltage_v !== undefined && get('voltage_v') !== '') row.voltage = Number(get('voltage_v'))
    return row
  })
  return { ...manifest, samples, headers }
}

export async function parseTelemetryFile(file) {
  if (!file || file.size > MAX_FILE_BYTES) throw new Error(`File log tối đa ${MAX_FILE_BYTES / 1024 / 1024} MB.`)
  const text = await file.text()
  if (file.name.toLowerCase().endsWith('.csv')) {
    const { samples, headers, ...manifest } = parseCsv(text)
    if (headers.includes('motor_fl') && !['motor_fr', 'motor_bl', 'motor_br'].every(k => headers.includes(k))) throw new Error('CSV motor columns must include motor_fl, motor_fr, motor_bl and motor_br.')
    return validateTelemetry({ ...manifest, samples })
  }
  return validateTelemetry(JSON.parse(text))
}

export function interpolatePose(samples, t, maxGapSeconds = 0.2) {
  let lo = 0, hi = samples.length - 1
  while (lo < hi) { const m = (lo + hi) >>> 1; if (samples[m].t < t) lo = m + 1; else hi = m }
  const b = samples[lo], a = samples[Math.max(0, lo - 1)]
  if (!a || !b || b.t - a.t > maxGapSeconds || t < a.t || t > b.t) return null
  const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t), dH = wrapRad(b.heading - a.heading)
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, heading: wrapRad(a.heading + dH * f), t }
}

export function compareTrace(actualLog, virtualSamples, maxGapSeconds = 0.2) {
  const errors = []
  for (const actual of actualLog.samples) {
    const virtual = interpolatePose(virtualSamples, actual.t, maxGapSeconds)
    if (!virtual) continue
    const pos = Math.hypot(actual.x - virtual.x, actual.y - virtual.y)
    errors.push({ t: actual.t, positionMm: pos, headingRad: Math.abs(wrapRad(actual.heading - virtual.heading)), actual, virtual })
  }
  const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
  const last = errors.at(-1)
  return { count: errors.length, positionMeanMm: mean(errors.map(e => e.positionMm)), headingMeanRad: mean(errors.map(e => e.headingRad)), positionFinalMm: last?.positionMm ?? null, headingFinalRad: last?.headingRad ?? null, validCoverage: errors.length / Math.max(1, actualLog.samples.length), errors }
}

const statsKey = 'billypath.telemetry.stats.v1'
export function pathFingerprint(project, pathId) {
  const path = project.segments.find(s => s.id === pathId)
  const data = { ns: 'billypath-web-fingerprint-v1', startPose: project.startPose, frame: 'field', robot: project.robot, step: path }
  return JSON.stringify(data)
}
export function readLocalStats() {
  try { const data = JSON.parse(localStorage.getItem(statsKey) || '{"schemaVersion":1,"runs":[]}'); return Array.isArray(data.runs) ? data : { schemaVersion: 1, runs: [] } }
  catch { return { schemaVersion: 1, runs: [] } }
}
export function addCompletedRun(log, comparison, project) {
  if (log.source !== 'measured' || log.outcome !== 'completed' || comparison.count < 2) return { accepted: false, reason: 'Chỉ session measured hoàn tất và có ít nhất hai cặp mẫu hợp lệ được cộng thống kê.' }
  const stats = readLocalStats(), key = `${log.pathFingerprint || pathFingerprint(project, log.pathId)}|${project.robot.profileId}`
  let record = stats.runs.find(r => r.key === key)
  if (!record) { record = { key, pathId: log.pathId, profileId: project.robot.profileId, modelVersion: 'billy-vr-web-1', completed: 0, cancelled: 0, sessions: [], position: { n: 0, mean: 0, m2: 0 }, heading: { n: 0, mean: 0, m2: 0 }, duration: { n: 0, mean: 0, m2: 0 } }; stats.runs.push(record) }
  if (!Array.isArray(record.sessions)) record.sessions = []
  if (record.sessions.includes(log.sessionId)) return { accepted: false, reason: 'Session was already included in local measured stats.' }
  const add = (s, x) => { s.n++; const delta = x - s.mean; s.mean += delta / s.n; s.m2 += delta * (x - s.mean) }
  record.sessions.push(log.sessionId); record.sessions = record.sessions.slice(-64)
  record.completed++; add(record.position, comparison.positionMeanMm); add(record.heading, comparison.headingMeanRad)
  const duration = log.samples.at(-1).t - log.samples[0].t; add(record.duration, duration)
  stats.runs = stats.runs.slice(-32); stats.schemaVersion = 1; stats.updatedAt = new Date().toISOString()
  try { localStorage.setItem(statsKey, JSON.stringify(stats)); return { accepted: true, record } }
  catch { return { accepted: false, reason: 'Browser storage is unavailable or full; this measured session was not added to local stats.' } }
}
export function clearLocalStats() { localStorage.removeItem(statsKey) }
export function exportLocalStats() { return JSON.stringify(readLocalStats(), null, 2) }
