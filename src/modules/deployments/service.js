const crypto = require('crypto')
const config = require('../../config')
const db = require('../../database')
const { decrypt } = require('../../lib/crypto')
const waha = require('../../lib/waha')
const realtimeMonitor = require('../../lib/realtime-monitor')
const logger = require('../../utils/logger')
const { AppError } = require('../../utils/errors')

const STALE_BUILD_MS = 25 * 60 * 1000 // 25 menit dianggap gagal/timeout jika tidak ada laporan selesai

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a || ''))
  const bb = Buffer.from(String(b || ''))
  if (!ba.length || ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

const verifyDeployKey = (providedKey) => {
  const key = String(providedKey || '').trim()
  if (!key) throw new AppError('INVALID_INTERNAL_KEY', { message: 'Header X-Deploy-Key wajib diisi.' })
  const allowed = [
    config.internal.deployWebhookSecret,
    config.internal.apiKey,
    config.internal.provisioningKey,
  ].filter(Boolean)
  const matched = allowed.some((expected) => safeEqual(key, expected))
  if (!matched) {
    throw new AppError('INVALID_INTERNAL_KEY', { message: 'Deploy webhook key tidak valid.' })
  }
}

const safeDecrypt = (enc) => {
  if (!enc) return ''
  try {
    return decrypt(enc)
  } catch (e) {
    return ''
  }
}

const formatDurationShort = (ms) => {
  if (!ms || ms < 0) return '-'
  if (ms < 1000) return `${ms} ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)} dtk`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${min}m ${rem}d`
}

const formatWibNow = () => new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
}).format(new Date())

const resolveWahaForDeploy = async () => {
  let row = null
  try {
    row = await db('backup_configs').where({ code: 'default' }).first()
  } catch (e) {
    row = null
  }
  const baseUrl = String(row?.wa_waha_url || config.waha.baseUrl || '').trim()
  const apiKey = String(safeDecrypt(row?.wa_waha_api_key_enc) || config.waha.apiKey || '').trim()
  const session = String(row?.wa_waha_session || config.waha.session || 'default').trim() || 'default'
  const chatId = String(row?.wa_target_chat_id || config.waha.defaultChatId || '').trim()
  return {
    baseUrl,
    apiKey,
    session,
    chatId,
    ready: Boolean((baseUrl || waha.isAiHubWaEnabled()) && chatId),
  }
}

const notifyWhatsappDeploy = async (record) => {
  try {
    const wa = await resolveWahaForDeploy()
    if (!wa.ready) return

    const shortSha = record.commit_sha ? String(record.commit_sha).slice(0, 7) : ''
    const commitFirstLine = record.commit_message
      ? String(record.commit_message).split('\n')[0].trim().slice(0, 140)
      : ''

    let header = '🔨 *Build & Deploy Dimulai*'
    if (record.status === 'success') header = '✅ *Deploy Berhasil & Live!*'
    else if (record.status === 'failed') header = '❌ *Deploy Gagal!*'

    const lines = [
      header,
      `🕒 ${formatWibNow()} WIB`,
      `📦 *${record.repo}* (${record.branch || 'main'})`,
    ]
    if (commitFirstLine) {
      lines.push(`📝 ${commitFirstLine}${shortSha ? ` (\`${shortSha}\`)` : ''}`)
    } else if (shortSha) {
      lines.push(`📝 Commit: \`${shortSha}\``)
    }
    if (record.actor) {
      lines.push(`👤 Oleh: ${record.actor}`)
    }
    if (record.status !== 'building' && record.duration_ms) {
      lines.push(`⏱ Durasi: ${formatDurationShort(record.duration_ms)}`)
    }
    if (record.error_message) {
      lines.push(`⚠️ Error: ${String(record.error_message).slice(0, 220)}`)
    }
    if (record.run_url) {
      lines.push(`🔗 Log: ${record.run_url}`)
    }

    await waha.sendText({
      baseUrl: wa.baseUrl,
      apiKey: wa.apiKey,
      session: wa.session,
      chatId: wa.chatId,
      text: lines.join('\n'),
    })
  } catch (err) {
    logger.warn(`Gagal kirim notif WA deploy (${record.repo}): ${err.message}`)
  }
}

const expireStaleBuilds = async () => {
  const cutoff = new Date(Date.now() - STALE_BUILD_MS)
  await db('deployment_events')
    .where({ status: 'building' })
    .where('started_at', '<', cutoff)
    .update({
      status: 'failed',
      error_message: 'Build timeout / tidak ada laporan selesai dari GitHub Actions (>25 menit).',
      finished_at: db.fn.now(),
      updated_at: db.fn.now(),
    })
}

const recordWebhook = async (body, providedKey) => {
  verifyDeployKey(providedKey)

  const now = new Date()
  const runId = body.run_id ? String(body.run_id).trim() : null
  const status = body.status || 'building'

  let existing = null
  if (runId) {
    existing = await db('deployment_events')
      .where({ repo: body.repo, run_id: runId })
      .orderBy('created_at', 'desc')
      .first()
  }

  let record
  if (existing) {
    const startedMs = new Date(existing.started_at).getTime()
    const computedDuration = status !== 'building' && Number.isFinite(startedMs)
      ? Math.max(0, now.getTime() - startedMs)
      : existing.duration_ms

    const [updated] = await db('deployment_events')
      .where({ id: existing.id })
      .update({
        status,
        service_code: body.service_code || existing.service_code,
        component: body.component || existing.component,
        branch: body.branch || existing.branch,
        commit_sha: body.commit_sha || existing.commit_sha,
        commit_message: body.commit_message || existing.commit_message,
        actor: body.actor || existing.actor,
        run_url: body.run_url || existing.run_url,
        error_message: body.error_message || existing.error_message,
        finished_at: status === 'building' ? null : now,
        duration_ms: body.duration_ms ?? computedDuration,
        updated_at: now,
      })
      .returning('*')
    record = updated
  } else {
    const [inserted] = await db('deployment_events')
      .insert({
        run_id: runId,
        service_code: body.service_code,
        repo: body.repo,
        component: body.component || 'api',
        status,
        branch: body.branch || 'main',
        commit_sha: body.commit_sha || null,
        commit_message: body.commit_message || null,
        actor: body.actor || null,
        run_url: body.run_url || null,
        error_message: body.error_message || null,
        started_at: now,
        finished_at: status === 'building' ? null : now,
        duration_ms: body.duration_ms ?? null,
      })
      .returning('*')
    record = inserted
  }

  logger.info(`Deployment webhook: repo=${record.repo} service=${record.service_code} status=${record.status} sha=${record.commit_sha?.slice(0, 7) || '-'}`)

  // Broadcast live ke semua admin yang membuka ui-saas
  realtimeMonitor.broadcastDeployment(record)

  // Kirim notifikasi WhatsApp secara non-blocking
  if (body.notify_whatsapp !== false) {
    notifyWhatsappDeploy(record).catch(() => {})
  }

  return record
}

const listDeployments = async ({ service_code: serviceCode, repo, limit = 20 } = {}) => {
  await expireStaleBuilds()

  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20))
  const q = db('deployment_events').orderBy('started_at', 'desc').limit(safeLimit)
  if (serviceCode) q.where({ service_code: serviceCode })
  if (repo) q.where({ repo })

  const activeQ = db('deployment_events')
    .where({ status: 'building' })
    .orderBy('started_at', 'desc')
  if (serviceCode) activeQ.where({ service_code: serviceCode })
  if (repo) activeQ.where({ repo })

  const [items, activeBuilds] = await Promise.all([q, activeQ])
  return {
    active_builds: activeBuilds,
    items,
  }
}

module.exports = {
  recordWebhook,
  listDeployments,
}
