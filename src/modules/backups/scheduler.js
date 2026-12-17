/**
 * Scheduler mingguan (WIB / Asia/Jakarta) untuk backup PostgreSQL otomatis ke Google Drive.
 * Mengecek setiap 60 detik; deduplikasi lewat kolom `backup_configs.last_scheduled_key` (YYYY-MM-DD)
 * serta Redis lock opsional agar tidak pernah berjalan ganda.
 */
const db = require('../../database')
const cache = require('../../lib/cache')
const logger = require('../../utils/logger')
const service = require('./service')

let timer = null
let tickBusy = false

const acquireDistributedLock = async (key) => {
  try {
    const client = cache.getClient ? cache.getClient() : null
    if (!client) return true
    const res = await client.set(`backup:sched:${key}`, '1', 'EX', 3600, 'NX')
    return res === 'OK'
  } catch (e) {
    return true
  }
}

const tick = async () => {
  if (tickBusy) return
  tickBusy = true
  try {
    const cfg = await service.ensureConfigRow()
    if (!cfg || !cfg.enabled || !cfg.gdrive_refresh_token_enc) return

    const dbs = service.parseDatabasesField(cfg.databases)
    if (!dbs.length) return

    const tz = cfg.timezone || 'Asia/Jakarta'
    const now = service.getTimeParts(new Date(), tz)

    const freq = cfg.schedule_frequency || 'weekly'
    const targetDay = Number(cfg.schedule_day ?? 0)
    const targetDayOfMonth = Number(cfg.schedule_day_of_month ?? 1)
    const targetHour = Number(cfg.schedule_hour ?? 2)
    const targetMinute = Number(cfg.schedule_minute ?? 0)

    // Cocokkan frekuensi (daily / weekly / monthly) & waktu (toleransi window 15 menit WIB)
    if (freq === 'weekly' && now.dayOfWeek !== targetDay) return
    if (freq === 'monthly' && now.day !== targetDayOfMonth) return

    const nowMinutes = now.hour * 60 + now.minute
    const targetMinutes = targetHour * 60 + targetMinute
    if (nowMinutes < targetMinutes || nowMinutes > targetMinutes + 15) return

    const slotKey = now.isoDate
    if (cfg.last_scheduled_key === slotKey) return

    const gotLock = await acquireDistributedLock(slotKey)
    if (!gotLock) return

    // Tandai slot sudah diambil sebelum eksekusi
    const updatedCount = await db('backup_configs')
      .where({ id: cfg.id })
      .andWhere((qb) => qb.whereNull('last_scheduled_key').orWhereNot('last_scheduled_key', slotKey))
      .update({ last_scheduled_key: slotKey, updated_at: db.fn.now() })

    if (!updatedCount) return

    logger.info(`Backup scheduler triggered (${slotKey} ${now.stamp}): dbs=${dbs.join(',')}`)
    await service.triggerBackup({ triggerType: 'scheduled', asyncMode: false })
  } catch (err) {
    // Abaikan kalau memang migrasi backup_configs belum dijalankan
    if (!String(err.message || '').includes('backup_configs')) {
      logger.error(`Backup scheduler error: ${err.message}`)
    }
  } finally {
    tickBusy = false
  }
}

const start = () => {
  if (timer) return
  timer = setInterval(() => {
    tick().catch((err) => logger.error(`Backup scheduler tick error: ${err.message}`))
  }, 60 * 1000)
  timer.unref()
  // Cek pertama 15 detik setelah server siap
  setTimeout(() => {
    tick().catch(() => {})
  }, 15 * 1000).unref()
  logger.info('Weekly PostgreSQL -> Google Drive backup scheduler initialized (Asia/Jakarta)')
}

const stop = () => {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}

module.exports = { start, stop, tick }
