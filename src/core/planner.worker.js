import { planAndSimulate, replayMotorLog } from './virtualRobot.js'

const cancelled = new Set()
self.onmessage = async event => {
  const message = event.data || {}
  if (message.type === 'cancel') { cancelled.add(message.revision); return }
  const { type, revision } = message
  const shouldCancel = () => cancelled.has(revision)
  try {
    const result = type === 'replay'
      ? await replayMotorLog(message.log, message.params, shouldCancel)
      : await planAndSimulate(message.project, { shouldCancel })
    if (!shouldCancel()) self.postMessage({ revision, type, result })
  } catch (error) {
    if (!shouldCancel()) self.postMessage({ revision, type, error: error?.message || String(error) })
  } finally { cancelled.delete(revision) }
}
