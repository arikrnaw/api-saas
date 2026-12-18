/**
 * Scheduler Uptime & Server Health Check otomatis setiap 5 menit.
 */
const logger = require('../../utils/logger')
const service = require('./service')

const INTERVAL_MS = 5 * 60 * 1000
let timer = null

const start = () => {
  if (timer) return
  timer = setInterval(() => {
    service.runAllChecks().catch((err) => {
      if (!String(err.message || '').includes('uptime_monitors')) {
        logger.error(`Uptime scheduler error: ${err.message}`)
      }
    })
  }, INTERVAL_MS)
  timer.unref()

  // Cek awal 30 detik setelah server start
  setTimeout(() => {
    service.runAllChecks().catch(() => {})
  }, 30 * 1000).unref()

  logger.info('Uptime & Server Health Alert scheduler initialized (every 5 minutes)')
}

const stop = () => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

module.exports = { start, stop }
