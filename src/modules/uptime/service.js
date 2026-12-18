const tls = require('tls')
const { execFile } = require('child_process')
const config = require('../../config')
const db = require('../../database')
const { alive } = require('../../database')
const { decrypt } = require('../../lib/crypto')
const waha = require('../../lib/waha')
const serviceApiClient = require('../../clients/service-api.client')
const logger = require('../../utils/logger')
const { AppError } = require('../../utils/errors')

const ALERT_COOLDOWN_MS = 30 * 60 * 1000 // 30 menit anti-spam saat status masih bermasalah

const safeDecrypt = (enc) => {
  if (!enc) return ''
  try {
    return decrypt(enc)
  } catch (e) {
    return ''
  }
}

const formatWibNow = () => new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
}).format(new Date())

const resolveWaha = async () => {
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
    ready: Boolean(baseUrl && chatId),
  }
}

const sendUptimeAlert = async ({
  monitor, status, previousStatus, message, latencyMs,
}) => {
  try {
    const wa = await resolveWaha()
    if (!wa.ready) return false

    let header = '🚨 *ALERT SERVER DOWN!*'
    if (status === 'degraded') header = '⚠️ *PERINGATAN KESEHATAN SERVER*'
    else if (status === 'up') header = '✅ *SERVER KEMBALI NORMAL (RECOVERED)*'

    const lines = [
      header,
      `🕒 ${formatWibNow()} WIB`,
      `🖥 Monitor: *${monitor.name}*`,
      `📊 Status: *${String(previousStatus || 'unknown').toUpperCase()}* → *${status.toUpperCase()}*`,
    ]
    if (latencyMs !== null && latencyMs !== undefined) {
      lines.push(`⚡ Latency: ${latencyMs} ms`)
    }
    if (message) {
      lines.push(`📝 Detail: ${String(message).slice(0, 320)}`)
    }

    await waha.sendText({
      baseUrl: wa.baseUrl,
      apiKey: wa.apiKey,
      session: wa.session,
      chatId: wa.chatId,
      text: lines.join('\n'),
    })
    logger.info(`Uptime WA alert sent: monitor="${monitor.name}" ${previousStatus}->${status}`)
    return true
  } catch (err) {
    logger.warn(`Gagal kirim WA alert uptime (${monitor.name}): ${err.message}`)
    return false
  }
}

// ==================== PROBES ====================

const probePostgres = async () => {
  const started = Date.now()
  try {
    const [sizeRes, connRes] = await Promise.all([
      db.raw('SELECT pg_size_pretty(pg_database_size(current_database())) AS size, current_database() AS db_name'),
      db.raw('SELECT count(*)::int AS active_connections FROM pg_stat_activity'),
    ])
    const dbName = sizeRes.rows?.[0]?.db_name || 'postgres'
    const size = sizeRes.rows?.[0]?.size || '-'
    const conns = connRes.rows?.[0]?.active_connections ?? 0
    return {
      status: 'up',
      latencyMs: Date.now() - started,
      message: `PostgreSQL sehat (${dbName}, ${size}, ${conns} koneksi aktif)`,
      details: { database: dbName, size, active_connections: conns },
    }
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      message: `PostgreSQL error: ${err.message}`,
      details: { error: err.message },
    }
  }
}

const probeDisk = (thresholdPct = 85) => new Promise((resolve) => {
  const started = Date.now()
  execFile('df', ['-Pk', '/'], { timeout: 5000 }, (err, stdout) => {
    if (err) {
      resolve({
        status: 'degraded',
        latencyMs: Date.now() - started,
        message: `Gagal membaca penggunaan disk: ${err.message}`,
        details: { error: err.message },
      })
      return
    }
    const lines = String(stdout || '').trim().split('\n')
    const cols = (lines[1] || '').trim().split(/\s+/)
    const totalKb = Number(cols[1] || 0)
    const usedKb = Number(cols[2] || 0)
    const availKb = Number(cols[3] || 0)
    const pct = Number(String(cols[4] || '0').replace('%', '')) || (totalKb > 0 ? Math.round((usedKb / totalKb) * 100) : 0)

    const totalGb = (totalKb / (1024 * 1024)).toFixed(1)
    const availGb = (availKb / (1024 * 1024)).toFixed(1)
    let status = 'up'
    if (pct >= 95) status = 'down'
    else if (pct >= thresholdPct) status = 'degraded'

    resolve({
      status,
      latencyMs: Date.now() - started,
      message: `Disk terpakai ${pct}% (tersisa ${availGb} GB dari ${totalGb} GB)`,
      details: {
        used_percent: pct,
        threshold_percent: thresholdPct,
        free_gb: Number(availGb),
        total_gb: Number(totalGb),
      },
    })
  })
})

const probeSsl = (targetUrl, warnDays = 14) => new Promise((resolve) => {
  const started = Date.now()
  let hostname = String(targetUrl || '').trim()
  let port = 443
  try {
    const u = new URL(hostname.includes('://') ? hostname : `https://${hostname}`)
    hostname = u.hostname
    port = Number(u.port || 443)
  } catch (e) {
    resolve({
      status: 'down',
      latencyMs: 0,
      message: `URL SSL tidak valid: ${targetUrl}`,
      details: { error: 'invalid_url' },
    })
    return
  }

  let settled = false
  const done = (result) => {
    if (settled) return
    settled = true
    resolve(result)
  }

  const socket = tls.connect({
    host: hostname,
    port,
    servername: hostname,
    rejectUnauthorized: false,
    timeout: 10000,
  }, () => {
    try {
      const cert = socket.getPeerCertificate()
      socket.end()
      if (!cert || !cert.valid_to) {
        done({
          status: 'down',
          latencyMs: Date.now() - started,
          message: `Sertifikat SSL tidak ditemukan untuk ${hostname}`,
          details: { hostname },
        })
        return
      }
      const expiresAt = new Date(cert.valid_to)
      const daysLeft = Math.floor((expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000))
      let status = 'up'
      if (daysLeft <= 0) status = 'down'
      else if (daysLeft <= warnDays) status = 'degraded'

      done({
        status,
        latencyMs: Date.now() - started,
        message: daysLeft <= 0
          ? `SSL ${hostname} SUDAH KEDALUWARSA!`
          : `SSL ${hostname} valid ${daysLeft} hari lagi (s/d ${expiresAt.toISOString().slice(0, 10)})`,
        details: {
          hostname,
          days_left: daysLeft,
          valid_to: expiresAt.toISOString(),
          issuer: cert.issuer?.O || cert.issuer?.CN || null,
        },
      })
    } catch (err) {
      socket.destroy()
      done({
        status: 'down',
        latencyMs: Date.now() - started,
        message: `Gagal memeriksa SSL ${hostname}: ${err.message}`,
        details: { hostname, error: err.message },
      })
    }
  })

  socket.setTimeout(10000, () => {
    socket.destroy()
    done({
      status: 'down',
      latencyMs: Date.now() - started,
      message: `Timeout koneksi TLS ke ${hostname}`,
      details: { hostname, error: 'timeout' },
    })
  })

  socket.on('error', (err) => {
    done({
      status: 'down',
      latencyMs: Date.now() - started,
      message: `SSL error (${hostname}): ${err.message}`,
      details: { hostname, error: err.message },
    })
  })
})

const probeHttp = async (targetUrl) => {
  const started = Date.now()
  try {
    const res = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    })
    const latencyMs = Date.now() - started
    const ok = res.status >= 200 && res.status < 400
    return {
      status: ok ? 'up' : 'down',
      latencyMs,
      message: ok ? `HTTP ${res.status} OK (${latencyMs} ms)` : `HTTP ${res.status} ${res.statusText}`,
      details: { http_status: res.status, url: targetUrl },
    }
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      message: `HTTP gagal: ${err.cause?.message || err.message}`,
      details: { url: targetUrl, error: err.message },
    }
  }
}

const probeServiceInternal = async (serviceId) => {
  const started = Date.now()
  const svc = await alive(db('services')).where({ id: serviceId }).first()
  if (!svc) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      message: 'Service tidak ditemukan di registry.',
      details: { service_id: serviceId },
    }
  }

  try {
    const res = await serviceApiClient.proxy(svc, 'GET', '/monitor/live', { timeoutMs: 8000 })
    const latencyMs = Date.now() - started
    const live = res.body?.data || res.body || {}
    const deps = live.dependencies || {}

    const issues = []
    if (deps.postgres?.status && deps.postgres.status !== 'up') {
      issues.push(`PostgreSQL: ${deps.postgres.status}`)
    }
    if (deps.waha?.status && deps.waha.status !== 'up' && deps.waha.status !== 'disabled') {
      issues.push(`WAHA: ${deps.waha.session_status || deps.waha.status}`)
    }
    if (deps.storage?.enabled && deps.storage?.status !== 'up') {
      issues.push(`RustFS/S3: ${deps.storage.status}`)
    }

    if (issues.length) {
      return {
        status: 'degraded',
        latencyMs,
        message: `API online, tapi dependensi bermasalah: ${issues.join(', ')}`,
        details: {
          service_code: svc.code,
          postgres: deps.postgres?.status || null,
          waha: deps.waha?.session_status || deps.waha?.status || null,
          storage: deps.storage?.status || null,
        },
      }
    }

    const wahaNote = deps.waha?.session_status ? ` · WAHA ${deps.waha.session_status}` : ''
    const s3Note = deps.storage?.enabled ? ` · RustFS ${deps.storage.status}` : ''
    return {
      status: 'up',
      latencyMs,
      message: `API & dependensi sehat (PG up${wahaNote}${s3Note})`,
      details: {
        service_code: svc.code,
        postgres: deps.postgres?.status || 'up',
        waha: deps.waha?.session_status || deps.waha?.status || null,
        storage: deps.storage?.status || null,
      },
    }
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - started,
      message: `Service ${svc.code} tidak merespons: ${err.message}`,
      details: { service_code: svc.code, error: err.message },
    }
  }
}

const executeProbe = async (monitor) => {
  if (monitor.target_type === 'postgres') return probePostgres()
  if (monitor.target_type === 'disk') return probeDisk(monitor.disk_threshold_pct || 85)
  if (monitor.target_type === 'ssl') return probeSsl(monitor.target_url, monitor.ssl_warn_days || 14)
  if (monitor.target_type === 'service_internal') return probeServiceInternal(monitor.service_id)
  return probeHttp(monitor.target_url)
}

// ==================== SEED DEFAULTS ====================

const ensureDefaultMonitors = async () => {
  const [{ count }] = await db('uptime_monitors').count('id as count')
  if (Number(count || 0) > 0) return

  const defaults = [
    {
      name: 'PostgreSQL Server (vps-postgres)',
      target_type: 'postgres',
      enabled: true,
    },
    {
      name: 'Disk VPS (/)',
      target_type: 'disk',
      disk_threshold_pct: 85,
      enabled: true,
    },
  ]

  const services = await alive(db('services')).where({ status: 'active' }).orderBy('created_at', 'asc')
  services.forEach((svc) => {
    defaults.push({
      name: `${svc.name} (API, WAHA & Storage)`,
      target_type: 'service_internal',
      service_id: svc.id,
      target_url: svc.internal_url,
      enabled: true,
    })
  })

  // Tambahkan monitor SSL domain dari CORS_ORIGINS jika pakai HTTPS
  const httpsDomains = [...new Set(
    (config.app.corsOrigins || [])
      .filter((o) => /^https:\/\//i.test(o))
      .map((o) => {
        try { return new URL(o).origin } catch { return null }
      })
      .filter(Boolean),
  )]
  httpsDomains.forEach((origin) => {
    const host = new URL(origin).hostname
    defaults.push({
      name: `SSL ${host}`,
      target_type: 'ssl',
      target_url: origin,
      ssl_warn_days: 14,
      enabled: true,
    })
  })

  await db('uptime_monitors').insert(defaults)
}

// ==================== CHECK & ALERT ENGINE ====================

const checkMonitor = async (monitor) => {
  const result = await executeProbe(monitor)
  const prevStatus = monitor.last_status || 'unknown'
  const isProblem = result.status === 'down' || result.status === 'degraded'
  const nextFailures = isProblem ? Number(monitor.consecutive_failures || 0) + 1 : 0
  const now = new Date()

  let shouldAlert = false
  const lastAlertMs = monitor.last_alerted_at ? new Date(monitor.last_alerted_at).getTime() : 0
  const cooldownExpired = !lastAlertMs || (now.getTime() - lastAlertMs >= ALERT_COOLDOWN_MS)

  if (isProblem) {
    // Disk & SSL langsung alert; HTTP/Service alert setelah 2x gagal beruntun (anti false-positive restart sesaat)
    const minFailures = ['disk', 'ssl'].includes(monitor.target_type) ? 1 : 2
    if (nextFailures >= minFailures) {
      if (monitor.last_alert_status !== result.status || cooldownExpired) {
        shouldAlert = true
      }
    }
  } else if (result.status === 'up' && ['down', 'degraded'].includes(monitor.last_alert_status)) {
    // Recovered!
    shouldAlert = true
  }

  let alertSent = false
  if (shouldAlert) {
    alertSent = await sendUptimeAlert({
      monitor,
      status: result.status,
      previousStatus: prevStatus,
      message: result.message,
      latencyMs: result.latencyMs,
    })
  }

  const updatePatch = {
    last_status: result.status,
    last_latency_ms: result.latencyMs,
    last_message: result.message,
    last_details: result.details ? JSON.stringify(result.details) : null,
    last_checked_at: now,
    consecutive_failures: nextFailures,
    updated_at: now,
  }
  if (alertSent) {
    updatePatch.last_alerted_at = now
    updatePatch.last_alert_status = result.status
  } else if (result.status === 'up' && monitor.last_alert_status === 'up') {
    updatePatch.last_alert_status = 'up'
  }

  const [updated] = await db('uptime_monitors')
    .where({ id: monitor.id })
    .update(updatePatch)
    .returning('*')

  // Catat incident saat status berubah (atau saat alert terkirim)
  if (prevStatus !== result.status || alertSent) {
    await db('uptime_incidents').insert({
      monitor_id: monitor.id,
      status: result.status,
      previous_status: prevStatus,
      latency_ms: result.latencyMs,
      message: result.message,
      alert_sent: alertSent,
    })
  }

  return updated
}

let checkAllBusy = false

const runAllChecks = async () => {
  if (checkAllBusy) return { checked: 0, skipped: true }
  checkAllBusy = true
  try {
    await ensureDefaultMonitors()
    const monitors = await db('uptime_monitors').where({ enabled: true }).orderBy('created_at', 'asc')
    const results = []
    // eslint-disable-next-line no-restricted-syntax
    for (const m of monitors) {
      // eslint-disable-next-line no-await-in-loop
      const updated = await checkMonitor(m)
      results.push(updated)
    }
    return {
      checked: results.length,
      up: results.filter((r) => r.last_status === 'up').length,
      degraded: results.filter((r) => r.last_status === 'degraded').length,
      down: results.filter((r) => r.last_status === 'down').length,
      items: results,
    }
  } finally {
    checkAllBusy = false
  }
}

const runSingleCheck = async (id) => {
  const monitor = await db('uptime_monitors').where({ id }).first()
  if (!monitor) throw new AppError('NOT_FOUND', { message: 'Monitor tidak ditemukan.' })
  return checkMonitor(monitor)
}

// ==================== CRUD ====================

const listMonitors = async () => {
  await ensureDefaultMonitors()
  const monitors = await db('uptime_monitors').orderBy('created_at', 'asc')
  const wa = await resolveWaha()
  return {
    whatsapp_alert_ready: wa.ready,
    summary: {
      total: monitors.length,
      enabled: monitors.filter((m) => m.enabled).length,
      up: monitors.filter((m) => m.enabled && m.last_status === 'up').length,
      degraded: monitors.filter((m) => m.enabled && m.last_status === 'degraded').length,
      down: monitors.filter((m) => m.enabled && m.last_status === 'down').length,
    },
    items: monitors,
  }
}

const createMonitor = async (body) => {
  const [created] = await db('uptime_monitors')
    .insert({
      name: String(body.name).trim(),
      target_type: body.target_type,
      target_url: body.target_url ? String(body.target_url).trim() : null,
      service_id: body.service_id || null,
      enabled: body.enabled !== false,
      disk_threshold_pct: Number(body.disk_threshold_pct || 85),
      ssl_warn_days: Number(body.ssl_warn_days || 14),
    })
    .returning('*')
  return checkMonitor(created)
}

const updateMonitor = async (id, body) => {
  const existing = await db('uptime_monitors').where({ id }).first()
  if (!existing) throw new AppError('NOT_FOUND', { message: 'Monitor tidak ditemukan.' })

  const patch = { updated_at: db.fn.now() }
  if (body.name !== undefined) patch.name = String(body.name).trim()
  if (body.target_url !== undefined) patch.target_url = body.target_url ? String(body.target_url).trim() : null
  if (body.service_id !== undefined) patch.service_id = body.service_id || null
  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled)
  if (body.disk_threshold_pct !== undefined) patch.disk_threshold_pct = Number(body.disk_threshold_pct)
  if (body.ssl_warn_days !== undefined) patch.ssl_warn_days = Number(body.ssl_warn_days)

  const [updated] = await db('uptime_monitors').where({ id }).update(patch).returning('*')
  return updated
}

const deleteMonitor = async (id) => {
  const count = await db('uptime_monitors').where({ id }).delete()
  if (!count) throw new AppError('NOT_FOUND', { message: 'Monitor tidak ditemukan.' })
  return { id, deleted: true }
}

const listIncidents = async ({ limit = 30 } = {}) => {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30))
  return db('uptime_incidents as i')
    .join('uptime_monitors as m', 'm.id', 'i.monitor_id')
    .select(
      'i.*',
      'm.name as monitor_name',
      'm.target_type as monitor_type',
    )
    .orderBy('i.created_at', 'desc')
    .limit(safeLimit)
}

module.exports = {
  listMonitors,
  createMonitor,
  updateMonitor,
  deleteMonitor,
  runAllChecks,
  runSingleCheck,
  listIncidents,
}
