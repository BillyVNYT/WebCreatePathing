import { angularDeltaDeg, fieldToStartLocal, wrapDeg } from './geometry.js'

const fmt = value => {
  if (!Number.isFinite(Number(value))) throw new Error('Java export gặp số không hữu hạn.')
  return Number(Number(value).toFixed(3)).toString()
}
const javaKeywords = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null record sealed permits var yield'.split(' '))
const identifier = (value, fallback) => {
  let name = String(value || fallback).replace(/[^A-Za-z0-9_$]/g, '_')
  if (!/^[A-Za-z_$]/.test(name)) name = `_${name}`
  if (javaKeywords.has(name) || ['runOpMode', 'wait', 'notify', 'notifyAll', 'getClass', 'hashCode', 'equals', 'toString', 'clone', 'finalize'].includes(name)) name = `on_${name}`
  return name || fallback
}
const safeClass = value => {
  return identifier(value, 'BillyAuto')
}
const javaString = value => `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n\u2028\u2029]/g, ' ')}"`
const idOf = value => {
  return identifier(value, 'onPathAction')
}

export function generateJava(steps, startPose, className = 'BillyAuto', options = {}) {
  const safe = safeClass(className), warnings = [], errors = [], helpers = [], usedHelpers = new Set()
  const local = p => fieldToStartLocal(p, startPose)
  const headingLocal = degrees => wrapDeg(Number(degrees || 0) - startPose.heading * 180 / Math.PI)
  const coordinate = p => local(p)
  const actionCode = action => {
    if (!action) return null
    if (action.type === 'wait') return `BillyDriveLib.Actions.waitSeconds(${fmt(action.seconds)})`
    if (action.type === 'hook') {
      const base = idOf(action.name || 'onPathAction'), name = base
      if (!usedHelpers.has(name)) { usedHelpers.add(name); helpers.push(name) }
      return `BillyDriveLib.Actions.instant(() -> ${name}())`
    }
    errors.push(`Action “${action.name || action.type || 'không tên'}” chưa có adapter Java đã xác minh.`)
    return null
  }
  const cubicParts = s => {
    if (s.type === 'bezier') return [{ p1: s.p1, p2: s.p2, p3: s.p3 }]
    if (s.type === 'arc') {
      const c = s.center || { x: (s.p0.x + s.p3.x) / 2, y: (s.p0.y + s.p3.y) / 2 }
      return [{ p1: { x: s.p0.x + 2 * (c.x - s.p0.x) / 3, y: s.p0.y + 2 * (c.y - s.p0.y) / 3 }, p2: { x: s.p3.x + 2 * (c.x - s.p3.x) / 3, y: s.p3.y + 2 * (c.y - s.p3.y) / 3 }, p3: s.p3 }]
    }
    const points = s.waypoints || []
    if (s.type === 'smart' && s.smartCurve === false && points.length >= 2) return points.slice(1).map(p3 => ({ line: true, p3 }))
    if ((s.type === 'smart' || s.type === 'spline') && points.length >= 2) return points.slice(0, -1).map((p1, i) => {
      const p0 = points[Math.max(0, i - 1)], p2 = points[i + 1], p3 = points[Math.min(points.length - 1, i + 2)]
      return { p1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 }, p2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 }, p3: p2 }
    })
    return null
  }
  const lines = []
  const chain = []
  const flush = () => {
    if (!chain.length) return
    const names = [...new Set(chain.map(x => x.step.name || 'Path'))].join(' / ')
    const corridor = Math.max(0, ...chain.map(x => Number(x.step.corridorMm) || 0))
    const commands = []
    for (const entry of chain) {
      const s = entry.step
      if (s.type === 'linear' || s.type === 'line') {
        const p = coordinate(s.p3); commands.push(`.lineTo(${fmt(p.x)}, ${fmt(p.y)})`)
      } else if (s.type === 'bezier' || s.type === 'arc' || s.type === 'smart' || s.type === 'spline') {
        const parts = cubicParts(s)
        if (!parts) errors.push(`${s.name || s.type}: missing curve waypoints.`)
        else for (const part of parts) {
          const end = coordinate(part.p3)
          if (part.line) commands.push(`.lineTo(${fmt(end.x)}, ${fmt(end.y)})`)
          else { const a = coordinate(part.p1), b = coordinate(part.p2); commands.push(`.splineTo(${fmt(a.x)}, ${fmt(a.y)}, ${fmt(b.x)}, ${fmt(b.y)}, ${fmt(end.x)}, ${fmt(end.y)})`) }
        }
      }
      const parallel = [ ...(s.parallelActions || []), ...(s.parallelAction ? [s.parallelAction] : []) ]
      for (const action of parallel) {
        const code = actionCode(action); if (code) commands.push(`.parallel(${code})`)
      }
    }
    lines.push(`        pathCompleted = drive.path()`)
    lines.push(`                .named(${javaString(names)})`)
    lines.push(`                .corridor(${fmt(corridor)})`)
    for (const command of commands) lines.push(`                ${command}`)
    lines.push('                .waitToFinish(this);')
    lines.push('        if (!pathCompleted || isStopRequested()) return;')
    chain.length = 0
  }
  for (const step of steps) {
    if (step.type === 'linear' || step.type === 'line' || step.type === 'bezier' || step.type === 'arc' || step.type === 'smart' || step.type === 'spline') {
      chain.push({ step })
      if (step.actions?.length) {
        flush()
        for (const action of step.actions) {
          const code = actionCode(action)
          if (code) lines.push(`        pathCompleted = drive.path().named(${javaString(step.name || 'Action')}).corridor(${fmt(step.corridorMm || 0)}).then(${code}).waitToFinish(this);`)
          lines.push('        if (!pathCompleted || isStopRequested()) return;')
        }
      }
      continue
    }
    flush()
    if (step.type === 'pose') {
      const p = coordinate(step.p3)
      lines.push(`        pathCompleted = drive.path().named(${javaString(step.name || 'Pose')}).corridor(${fmt(step.corridorMm || 0)})`)
      lines.push(`                .lineToPose(${fmt(p.x)}, ${fmt(p.y)}, ${fmt(headingLocal(step.headingEnd))})`)
      lines.push('                .waitToFinish(this);')
    } else if (step.type === 'turn') {
      lines.push(`        pathCompleted = drive.path().named(${javaString(step.name || 'Turn')}).corridor(0)`)
      lines.push(`                .turnTo(${fmt(headingLocal(step.headingEnd))})`)
      lines.push('                .waitToFinish(this);')
    } else if (step.type === 'wait') {
      const seconds = Number(step.durationSeconds)
      if (!Number.isFinite(seconds) || seconds < 0) errors.push(`${step.name || 'Wait'}: thời gian phải hữu hạn và không âm.`)
      else lines.push(`        pathCompleted = drive.path().named(${javaString(step.name || 'Wait')}).corridor(0).waitSeconds(${fmt(seconds)}).waitToFinish(this);`)
    } else if (step.type === 'action') {
      const code = actionCode(step.action)
      if (code) lines.push(`        pathCompleted = drive.path().named(${javaString(step.name || 'Action')}).corridor(0).then(${code}).waitToFinish(this);`)
    } else errors.push(`${step.name || step.type}: loại step chưa có cách xuất Java.`)
    if (['pose', 'turn', 'wait', 'action'].includes(step.type)) lines.push('        if (!pathCompleted || isStopRequested()) return;')
  }
  flush()
  if (helpers.length) warnings.push('Các hook được sinh dưới dạng TODO; hãy thêm mã cơ cấu thật trước khi chạy.')
  if (options.shadowOnly !== false) warnings.push('VirtualConfig.SHADOW_ONLY giữ điều khiển legacy; mô phỏng Active trên web không phải cam kết quỹ đạo thực.')
  const body = lines.length ? lines.join('\n') : '        pathCompleted = true; // Chưa có step.'
  const helperMethods = helpers.map(name => `\n    private void ${name}() {\n        // TODO: Gắn mã cơ cấu đã cấu hình trong OpMode của bạn.\n    }`).join('\n')
  const code = `// Generated by BillyPath Studio · BillyDriveLib v2.4\n// Field frame: +X forward, +Y right, heading CCW.\n// drive.resetPose() assumes robot already occupies the selected start pose.\n// Start-local coordinates are transformed from the field frame at reset.\n${warnings.map(w => `// NOTE: ${w}`).join('\n')}\npackage org.firstinspires.ftc.teamcode.JavaOnRobot.JavaOnRobot;\n\nimport com.qualcomm.robotcore.eventloop.opmode.Autonomous;\nimport com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;\n\n@Autonomous(name = ${javaString(safe)}, group = "BillyPath")\npublic class ${safe} extends LinearOpMode {\n    @Override\n    public void runOpMode() {\n        BillyDriveLib.BillyDrive drive = null;\n        try {\n            drive = new BillyDriveLib.BillyDrive(hardwareMap);\n            drive.setMaxPowers(BillyDriveLib.BillyDrive.ConfigValues.MAX_MOVE_POWER, BillyDriveLib.BillyDrive.ConfigValues.MAX_TURN_POWER);\n            drive.resetPose();\n            telemetry.addLine("BillyPath ready · BillyDriveLib v2.4 · SHADOW");\n            telemetry.addLine("Robot must be positioned at the selected start pose before resetPose().");\n            telemetry.update();\n            waitForStart();\n            if (isStopRequested()) return;\n            boolean pathCompleted = true;\n${body.split('\n').map(line => `            ${line.trimStart()}`).join('\n')}\n            telemetry.addData("Path", pathCompleted ? "COMPLETE" : "STOPPED / TIMEOUT");\n            telemetry.update();\n        } finally {\n            if (drive != null) drive.close();\n        }\n    }${helperMethods}\n}\n`
  return { code, errors: [...new Set(errors)], warnings: [...new Set(warnings)] }
}
