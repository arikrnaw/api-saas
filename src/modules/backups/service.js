const fs = require('fs/promises')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const jwt = require('jsonwebtoken')
const config = require('../../config')
const db = require('../../database')
const { encrypt, decrypt } = require('../../lib/crypto')
const gdrive = require('../../lib/gdrive')
const waha = require('../../lib/waha')
const audit = require('../../lib/audit')
const logger = require('../../utils/logger')
const { AppError } = require('../../utils/errors')

const CONFIG_CODE = 'default'
const TZ_DEFAULT = 'Asia/Jakarta'
const DAY_NAMES_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']

let runningBatch = null

const safeDecrypt = (enc) => {
  if (!enc) return ''
  try {
    return decrypt(enc)
  } catch (e) {
    return ''
  }
}

const getPgConnectionParams = () => {
  const conn = config.db.connection || {}
  if (conn.connectionString) {
    const parsed = new URL(conn.connectionString)
    return {
      host: parsed.hostname || 'localhost',
      port: Number(parsed.port || 5432),
      user: decodeURIComponent(parsed.username || 'postgres'),
      password: decodeURIComponent(parsed.password || ''),
    }
  }
  return {
    host: conn.host || 'localhost',
    port: Number(conn.port || 5432),
    user: conn.user || 'postgres',
    password: conn.password || '',
  }
}

const getTimeParts = (date = new Date(), timeZone = TZ_DEFAULT) => {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]))
  const weekdayMap = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  }
  const hour = Number(parts.hour) === 24 ? 0 : Number(parts.hour)
  const minute = Number(parts.minute)
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    dayOfWeek: weekdayMap[parts.weekday] ?? 0,
    hour,
    minute,
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    stamp: `${parts.year}-${parts.month}-${parts.day}_${String(hour).padStart(2, '0')}-${String(minute).padStart(2, '0')}-WIB`,
  }
}

const computeNextRunLabel = (row) => {
  if (!row?.enabled) return null
  const freq = row.schedule_frequency || 'weekly'
  const hh = String(row.schedule_hour ?? 2).padStart(2, '0')
  const mm = String(row.schedule_minute ?? 0).padStart(2, '0')
  if (freq === 'daily') return `Setiap hari, ${hh}:${mm} WIB`
  if (freq === 'monthly') return `Setiap tanggal ${row.schedule_day_of_month ?? 1}, ${hh}:${mm} WIB`
  const dayName = DAY_NAMES_ID[row.schedule_day] || 'Minggu'
  return `Setiap ${dayName}, ${hh}:${mm} WIB`
}

const ensureConfigRow = async () => {
  let row = await db('backup_configs').where({ code: CONFIG_CODE }).first()
  if (!row) {
    const [inserted] = await db('backup_configs')
      .insert({
        code: CONFIG_CODE,
        enabled: false,
        schedule_day: 0,
        schedule_hour: 2,
        schedule_minute: 0,
        timezone: TZ_DEFAULT,
        databases: JSON.stringify(['money_tracking', 'saas_core']),
        retention_count: 8,
        gdrive_folder_name: 'VPS Backups',
      })
      .onConflict('code')
      .ignore()
      .returning('*')
    row = inserted || await db('backup_configs').where({ code: CONFIG_CODE }).first()
  }
  return row
}

const resolveOAuthCredentials = (row, req) => {
  const clientId = String(row.gdrive_client_id || config.googleDrive.clientId || '').trim()
  const clientSecret = String(safeDecrypt(row.gdrive_client_secret_enc) || config.googleDrive.clientSecret || '').trim()
  let redirectUri = String(row.gdrive_redirect_uri || config.googleDrive.redirectUri || '').trim()
  if (!redirectUri && req) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim()
    const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim()
    if (host) {
      redirectUri = `${proto}://${host}/api/v1/backups/google/callback`
    }
  }
  return { clientId, clientSecret, redirectUri }
}

const parseDatabasesField = (raw) => {
  if (Array.isArray(raw)) return raw.filter(Boolean).map(String)
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(String)
    } catch (e) {
      return []
    }
  }
  return []
}

const listAvailableDatabases = async () => {
  try {
    const res = await db.raw(
      `SELECT datname AS name,
              pg_size_pretty(pg_database_size(datname)) AS size_pretty,
              pg_database_size(datname)::bigint AS size_bytes
       FROM pg_database
       WHERE datistemplate = false
         AND datname NOT IN ('postgres')
       ORDER BY datname ASC`,
    )
    return (res.rows || []).map((r) => ({
      name: r.name,
      size_pretty: r.size_pretty,
      size_bytes: Number(r.size_bytes || 0),
    }))
  } catch (err) {
    logger.warn(`Backup: gagal list pg_database: ${err.message}`)
    return []
  }
}

const resolveWahaSettings = (row) => {
  const baseUrl = String(row.wa_waha_url || config.waha.baseUrl || '').trim()
  const apiKey = String(safeDecrypt(row.wa_waha_api_key_enc) || config.waha.apiKey || '').trim()
  const session = String(row.wa_waha_session || config.waha.session || 'default').trim() || 'default'
  const chatId = String(row.wa_target_chat_id || config.waha.defaultChatId || '').trim()
  return {
    baseUrl,
    apiKey,
    session,
    chatId,
    ready: Boolean((baseUrl || waha.isAiHubWaEnabled()) && chatId),
  }
}

const formatBytesShort = (bytes) => {
  const n = Number(bytes || 0)
  if (!n || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let val = n
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`
}

const notifyBackupResult = async ({
  row, triggerType, results = [], prepError = null, folderUrl = null,
}) => {
  if (!row?.wa_notify_enabled) return
  const wa = resolveWahaSettings(row)
  if (!wa.ready) return

  try {
    const timeLabel = getTimeParts(new Date(), row.timezone || TZ_DEFAULT)
    const freqMap = { daily: 'Harian', weekly: 'Mingguan', monthly: 'Bulanan' }
    const triggerLabel = triggerType === 'scheduled'
      ? `Otomatis (${freqMap[row.schedule_frequency] || 'Mingguan'})`
      : 'Manual'

    const lines = []
    if (prepError) {
      lines.push('❌ *Backup Database Gagal*')
      lines.push(`🕒 ${timeLabel.isoDate} ${String(timeLabel.hour).padStart(2, '0')}:${String(timeLabel.minute).padStart(2, '0')} WIB`)
      lines.push(`⚙️ Pemicu: ${triggerLabel}`)
      lines.push('')
      lines.push(`Alasan: ${String(prepError.message || prepError).slice(0, 300)}`)
    } else {
      const okCount = results.filter((r) => r.status === 'success').length
      const failCount = results.filter((r) => r.status === 'failed').length
      let header = '✅ *Backup Database Berhasil*'
      if (failCount > 0 && okCount > 0) header = '⚠️ *Backup Database Sebagian Gagal*'
      else if (failCount > 0 && okCount === 0) header = '❌ *Backup Database Gagal*'

      lines.push(header)
      lines.push(`🕒 ${timeLabel.isoDate} ${String(timeLabel.hour).padStart(2, '0')}:${String(timeLabel.minute).padStart(2, '0')} WIB`)
      lines.push(`⚙️ Pemicu: ${triggerLabel}`)
      lines.push('')
      results.forEach((r) => {
        if (r.status === 'success') {
          const dur = r.duration_ms ? `${(r.duration_ms / 1000).toFixed(1)} dtk` : '-'
          const pruned = r.pruned_count > 0 ? `, -${r.pruned_count} lama` : ''
          lines.push(`✅ *${r.database_name}* — ${formatBytesShort(r.file_size_bytes)} (${dur}${pruned})`)
        } else {
          lines.push(`❌ *${r.database_name}* — ${String(r.error_message || 'Gagal').slice(0, 160)}`)
        }
      })
      if (folderUrl) {
        lines.push('')
        lines.push(`📁 Google Drive: ${folderUrl}`)
      }
    }

    await waha.sendText({
      baseUrl: wa.baseUrl,
      apiKey: wa.apiKey,
      session: wa.session,
      chatId: wa.chatId,
      text: lines.join('\n'),
    })
    logger.info(`Backup WhatsApp notification sent to ${waha.normalizeChatId(wa.chatId)}`)
  } catch (err) {
    logger.warn(`Gagal kirim notif WA backup: ${err.message}`)
  }
}

const formatConfigResponse = async (row, req) => {
  const { clientId, clientSecret, redirectUri } = resolveOAuthCredentials(row, req)
  const wa = resolveWahaSettings(row)
  const availableDatabases = await listAvailableDatabases()
  const [statsRow] = await db('backup_runs')
    .select(
      db.raw("count(*) FILTER (WHERE status = 'success')::int AS success_count"),
      db.raw("count(*) FILTER (WHERE status = 'failed')::int AS failed_count"),
      db.raw("count(*) FILTER (WHERE status = 'running')::int AS running_count"),
      db.raw("COALESCE(SUM(file_size_bytes) FILTER (WHERE status = 'success'), 0)::bigint AS total_bytes"),
    )

  return {
    enabled: Boolean(row.enabled),
    schedule_frequency: row.schedule_frequency || 'weekly',
    schedule_day: Number(row.schedule_day ?? 0),
    schedule_day_of_month: Number(row.schedule_day_of_month ?? 1),
    schedule_hour: Number(row.schedule_hour ?? 2),
    schedule_minute: Number(row.schedule_minute ?? 0),
    timezone: row.timezone || TZ_DEFAULT,
    schedule_label: computeNextRunLabel(row),
    databases: parseDatabasesField(row.databases),
    retention_count: Number(row.retention_count ?? 8),
    last_run_at: row.last_run_at,
    last_scheduled_key: row.last_scheduled_key,
    is_running: Boolean(runningBatch) || Number(statsRow?.running_count || 0) > 0,
    gdrive: {
      connected: Boolean(row.gdrive_refresh_token_enc),
      email: row.gdrive_email || null,
      folder_id: row.gdrive_folder_id || null,
      folder_name: row.gdrive_folder_name || 'VPS Backups',
      folder_url: row.gdrive_folder_id
        ? `https://drive.google.com/drive/folders/${row.gdrive_folder_id}`
        : null,
      client_id: row.gdrive_client_id || '',
      has_client_secret: Boolean(row.gdrive_client_secret_enc || config.googleDrive.clientSecret),
      using_env_credentials: !row.gdrive_client_id && Boolean(config.googleDrive.clientId),
      oauth_ready: Boolean(clientId && clientSecret),
      redirect_uri: row.gdrive_redirect_uri || '',
      suggested_redirect_uri: redirectUri || '',
    },
    whatsapp: {
      enabled: Boolean(row.wa_notify_enabled),
      waha_url: row.wa_waha_url || '',
      effective_waha_url: wa.baseUrl,
      has_api_key: Boolean(row.wa_waha_api_key_enc || config.waha.apiKey),
      session: row.wa_waha_session || config.waha.session || 'default',
      target_chat_id: row.wa_target_chat_id || '',
      ready: wa.ready,
    },
    available_databases: availableDatabases,
    stats: {
      success_count: Number(statsRow?.success_count || 0),
      failed_count: Number(statsRow?.failed_count || 0),
      running_count: Number(statsRow?.running_count || 0),
      total_bytes: Number(statsRow?.total_bytes || 0),
    },
  }
}

const getConfig = async (req) => {
  const row = await ensureConfigRow()
  return formatConfigResponse(row, req)
}

const updateConfig = async (body, ctx, req) => {
  const row = await ensureConfigRow()
  const patch = { updated_at: db.fn.now() }

  if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled)
  if (body.schedule_frequency !== undefined) patch.schedule_frequency = body.schedule_frequency
  if (body.schedule_day !== undefined) patch.schedule_day = Number(body.schedule_day)
  if (body.schedule_day_of_month !== undefined) {
    patch.schedule_day_of_month = Number(body.schedule_day_of_month)
  }
  if (body.schedule_hour !== undefined) patch.schedule_hour = Number(body.schedule_hour)
  if (body.schedule_minute !== undefined) patch.schedule_minute = Number(body.schedule_minute)
  if (body.retention_count !== undefined) patch.retention_count = Number(body.retention_count)
  if (body.databases !== undefined) {
    const cleaned = [...new Set(body.databases.map((d) => String(d).trim()).filter(Boolean))]
    patch.databases = JSON.stringify(cleaned)
  }
  if (body.gdrive_folder_name !== undefined) {
    const nextName = String(body.gdrive_folder_name || '').trim() || 'VPS Backups'
    patch.gdrive_folder_name = nextName
    if (nextName !== row.gdrive_folder_name && !body.gdrive_folder_id) {
      patch.gdrive_folder_id = null
    }
  }
  if (body.gdrive_folder_id !== undefined) {
    patch.gdrive_folder_id = String(body.gdrive_folder_id || '').trim() || null
  }
  if (body.gdrive_client_id !== undefined) {
    patch.gdrive_client_id = String(body.gdrive_client_id || '').trim() || null
  }
  if (body.gdrive_client_secret !== undefined) {
    const sec = String(body.gdrive_client_secret || '').trim()
    if (sec) patch.gdrive_client_secret_enc = encrypt(sec)
  }
  if (body.gdrive_redirect_uri !== undefined) {
    patch.gdrive_redirect_uri = String(body.gdrive_redirect_uri || '').trim() || null
  }
  if (body.wa_notify_enabled !== undefined) {
    patch.wa_notify_enabled = Boolean(body.wa_notify_enabled)
  }
  if (body.wa_waha_url !== undefined) {
    patch.wa_waha_url = String(body.wa_waha_url || '').trim() || null
  }
  if (body.wa_waha_api_key !== undefined) {
    const key = String(body.wa_waha_api_key || '').trim()
    if (key) patch.wa_waha_api_key_enc = encrypt(key)
  }
  if (body.wa_waha_session !== undefined) {
    patch.wa_waha_session = String(body.wa_waha_session || '').trim() || 'default'
  }
  if (body.wa_target_chat_id !== undefined) {
    patch.wa_target_chat_id = String(body.wa_target_chat_id || '').trim() || null
  }

  const [updated] = await db('backup_configs')
    .where({ id: row.id })
    .update(patch)
    .returning('*')

  if (ctx) {
    await audit.fromRequest(ctx, 'backup.config.update', { type: 'backup_config', id: updated.id }, {
      enabled: updated.enabled,
      schedule_frequency: updated.schedule_frequency,
      schedule_day: updated.schedule_day,
      schedule_day_of_month: updated.schedule_day_of_month,
      schedule_hour: updated.schedule_hour,
      databases: parseDatabasesField(updated.databases),
      retention_count: updated.retention_count,
    })
  }

  return formatConfigResponse(updated, req)
}

const getGoogleAuthUrl = async ({ returnTo }, ctx, req) => {
  const row = await ensureConfigRow()
  const { clientId, clientSecret, redirectUri } = resolveOAuthCredentials(row, req)

  if (!clientId || !clientSecret) {
    throw new AppError('BAD_REQUEST', {
      message: 'Google Client ID & Client Secret belum diisi. Simpan kredensial OAuth terlebih dahulu.',
    })
  }
  if (!redirectUri) {
    throw new AppError('BAD_REQUEST', {
      message: 'Redirect URI tidak dapat ditentukan. Isi Redirect URI secara manual.',
    })
  }

  const state = jwt.sign(
    {
      purpose: 'gdrive_oauth',
      actor_id: ctx?.actorId || null,
      return_to: returnTo || '',
      redirect_uri: redirectUri,
    },
    config.jwt.accessSecret,
    { expiresIn: '15m' },
  )

  return {
    auth_url: gdrive.buildAuthUrl({ clientId, redirectUri, state }),
    redirect_uri: redirectUri,
  }
}

const handleGoogleCallback = async ({ code, state, error: oauthError }) => {
  let statePayload = null
  try {
    statePayload = jwt.verify(String(state || ''), config.jwt.accessSecret)
  } catch (err) {
    throw new AppError('BAD_REQUEST', { message: 'State OAuth Google tidak valid atau kedaluwarsa.' })
  }
  if (statePayload?.purpose !== 'gdrive_oauth') {
    throw new AppError('BAD_REQUEST', { message: 'State OAuth Google tidak sesuai.' })
  }

  const returnTo = String(statePayload.return_to || '').trim()
  const redirectWith = (params) => {
    if (!returnTo) return null
    try {
      const u = new URL(returnTo)
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
      })
      return u.toString()
    } catch (e) {
      return null
    }
  }

  if (oauthError) {
    return {
      ok: false,
      redirectUrl: redirectWith({ gdrive: 'error', reason: oauthError }),
      error: oauthError,
    }
  }
  if (!code) {
    return {
      ok: false,
      redirectUrl: redirectWith({ gdrive: 'error', reason: 'missing_code' }),
      error: 'Kode otorisasi Google tidak ditemukan.',
    }
  }

  const row = await ensureConfigRow()
  const { clientId, clientSecret } = resolveOAuthCredentials(row)
  const redirectUri = statePayload.redirect_uri || row.gdrive_redirect_uri || config.googleDrive.redirectUri

  try {
    const tokens = await gdrive.exchangeCode({
      code,
      clientId,
      clientSecret,
      redirectUri,
    })

    const refreshToken = tokens.refresh_token || safeDecrypt(row.gdrive_refresh_token_enc)
    if (!refreshToken) {
      throw new Error('Google tidak mengembalikan refresh_token. Cabut akses app di akun Google lalu coba hubungkan ulang.')
    }

    const email = await gdrive.getUserEmail(tokens.access_token)
    const folder = await gdrive.ensureFolder({
      accessToken: tokens.access_token,
      folderId: row.gdrive_folder_id,
      folderName: row.gdrive_folder_name || 'VPS Backups',
    })

    const expiryDate = new Date(Date.now() + Math.max(60, Number(tokens.expires_in || 3600) - 60) * 1000)

    await db('backup_configs').where({ id: row.id }).update({
      gdrive_refresh_token_enc: encrypt(refreshToken),
      gdrive_access_token_enc: encrypt(tokens.access_token),
      gdrive_token_expiry: expiryDate,
      gdrive_email: email || row.gdrive_email,
      gdrive_folder_id: folder?.id || row.gdrive_folder_id,
      gdrive_folder_name: folder?.name || row.gdrive_folder_name || 'VPS Backups',
      updated_at: db.fn.now(),
    })

    logger.info(`Google Drive backup connected: email=${email || '-'} folder=${folder?.name || '-'}`)

    return {
      ok: true,
      email,
      folder,
      redirectUrl: redirectWith({ gdrive: 'connected' }),
    }
  } catch (err) {
    logger.error(`Google Drive OAuth callback gagal: ${err.message}`)
    return {
      ok: false,
      error: err.message,
      redirectUrl: redirectWith({ gdrive: 'error', reason: err.message.slice(0, 180) }),
    }
  }
}

const disconnectGoogle = async (ctx, req) => {
  const row = await ensureConfigRow()
  const [updated] = await db('backup_configs')
    .where({ id: row.id })
    .update({
      gdrive_refresh_token_enc: null,
      gdrive_access_token_enc: null,
      gdrive_token_expiry: null,
      gdrive_email: null,
      updated_at: db.fn.now(),
    })
    .returning('*')

  if (ctx) {
    await audit.fromRequest(ctx, 'backup.gdrive.disconnect', { type: 'backup_config', id: updated.id }, {})
  }
  return formatConfigResponse(updated, req)
}

const getFreshAccessToken = async (row) => {
  const refreshToken = safeDecrypt(row.gdrive_refresh_token_enc)
  if (!refreshToken) {
    throw new Error('Google Drive belum terhubung. Silakan hubungkan akun Google Drive terlebih dahulu.')
  }

  const cachedAccess = safeDecrypt(row.gdrive_access_token_enc)
  const expiryMs = row.gdrive_token_expiry ? new Date(row.gdrive_token_expiry).getTime() : 0
  if (cachedAccess && expiryMs > Date.now() + 120_000) {
    return cachedAccess
  }

  const { clientId, clientSecret } = resolveOAuthCredentials(row)
  if (!clientId || !clientSecret) {
    throw new Error('Google Client ID / Secret tidak tersedia untuk refresh token.')
  }

  const refreshed = await gdrive.refreshAccessToken({
    refreshToken,
    clientId,
    clientSecret,
  })
  const nextExpiry = new Date(Date.now() + Math.max(60, Number(refreshed.expires_in || 3600) - 60) * 1000)
  await db('backup_configs').where({ id: row.id }).update({
    gdrive_access_token_enc: encrypt(refreshed.access_token),
    gdrive_token_expiry: nextExpiry,
    updated_at: db.fn.now(),
  })

  return refreshed.access_token
}

const runPgDump = ({ database, outFile }) => new Promise((resolve, reject) => {
  const pg = getPgConnectionParams()
  const args = [
    '-Fc',
    '-Z', '6',
    '-h', pg.host,
    '-p', String(pg.port),
    '-U', pg.user,
    '-d', database,
    '-f', outFile,
  ]
  const child = spawn(config.worker.pgDumpPath || 'pg_dump', args, {
    env: { ...process.env, PGPASSWORD: pg.password },
  })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d.toString() })
  child.on('error', (err) => reject(new Error(`pg_dump gagal dijalankan: ${err.message}`)))
  child.on('close', (code) => {
    if (code === 0) return resolve()
    return reject(new Error(`pg_dump gagal (exit ${code}): ${stderr.trim().slice(-600) || 'tanpa detail'}`))
  })
})

const executeBackupBatch = async ({
  batchId,
  databases,
  triggerType = 'manual',
  actorId = null,
}) => {
  const row = await ensureConfigRow()
  const backupDir = config.worker.backupDir || '/backups'
  await fs.mkdir(backupDir, { recursive: true })

  let accessToken
  let folder
  try {
    accessToken = await getFreshAccessToken(row)
    folder = await gdrive.ensureFolder({
      accessToken,
      folderId: row.gdrive_folder_id,
      folderName: row.gdrive_folder_name || 'VPS Backups',
    })
    if (folder?.id && folder.id !== row.gdrive_folder_id) {
      await db('backup_configs').where({ id: row.id }).update({
        gdrive_folder_id: folder.id,
        gdrive_folder_name: folder.name || row.gdrive_folder_name,
        updated_at: db.fn.now(),
      })
    }
  } catch (prepErr) {
    // Tandai semua DB gagal jika koneksi/auth Drive bermasalah
    const now = new Date()
    // eslint-disable-next-line no-restricted-syntax
    for (const dbName of databases) {
      // eslint-disable-next-line no-await-in-loop
      await db('backup_runs').insert({
        batch_id: batchId,
        database_name: dbName,
        trigger_type: triggerType,
        triggered_by: actorId,
        status: 'failed',
        error_message: prepErr.message.slice(0, 1500),
        started_at: now,
        finished_at: now,
        duration_ms: 0,
      })
    }
    await notifyBackupResult({ row, triggerType, prepError: prepErr })
    throw prepErr
  }

  const results = []
  // eslint-disable-next-line no-restricted-syntax
  for (const dbName of databases) {
    const startedMs = Date.now()
    const timeParts = getTimeParts(new Date(), row.timezone || TZ_DEFAULT)
    const safeDb = String(dbName).replace(/[^a-zA-Z0-9_-]/g, '_')
    const fileName = `${safeDb}_${timeParts.stamp}.dump`
    const tempFile = path.join(backupDir, `${batchId}_${fileName}`)

    // eslint-disable-next-line no-await-in-loop
    const [runRow] = await db('backup_runs')
      .insert({
        batch_id: batchId,
        database_name: dbName,
        trigger_type: triggerType,
        triggered_by: actorId,
        status: 'running',
        file_name: fileName,
        started_at: new Date(startedMs),
      })
      .returning('*')

    try {
      // 1. Dump PostgreSQL database
      // eslint-disable-next-line no-await-in-loop
      await runPgDump({ database: dbName, outFile: tempFile })
      // eslint-disable-next-line no-await-in-loop
      const stat = await fs.stat(tempFile)

      // 2. Upload ke Google Drive (resumable upload)
      // eslint-disable-next-line no-await-in-loop
      const uploaded = await gdrive.uploadFileResumable({
        accessToken,
        filePath: tempFile,
        fileName,
        mimeType: 'application/octet-stream',
        folderId: folder.id,
      })

      // 3. Bersihkan backup lama sesuai retention_count
      // eslint-disable-next-line no-await-in-loop
      const prunedCount = await gdrive.pruneOldBackups({
        accessToken,
        folderId: folder.id,
        dbName: safeDb,
        keepCount: Number(row.retention_count || 8),
      }).catch((e) => {
        logger.warn(`Backup prune gagal (${dbName}): ${e.message}`)
        return 0
      })

      const durationMs = Date.now() - startedMs
      // eslint-disable-next-line no-await-in-loop
      const [doneRow] = await db('backup_runs')
        .where({ id: runRow.id })
        .update({
          status: 'success',
          file_size_bytes: stat.size,
          drive_file_id: uploaded.id,
          drive_web_url: uploaded.webViewLink,
          pruned_count: prunedCount,
          finished_at: db.fn.now(),
          duration_ms: durationMs,
        })
        .returning('*')

      logger.info(`Backup sukses: db=${dbName} size=${stat.size}B drive_id=${uploaded.id} pruned=${prunedCount} (${durationMs}ms)`)
      results.push(doneRow)
    } catch (err) {
      const durationMs = Date.now() - startedMs
      logger.error(`Backup gagal: db=${dbName} err=${err.message}`)
      // eslint-disable-next-line no-await-in-loop
      const [failRow] = await db('backup_runs')
        .where({ id: runRow.id })
        .update({
          status: 'failed',
          error_message: String(err.message || 'Backup gagal').slice(0, 2000),
          finished_at: db.fn.now(),
          duration_ms: durationMs,
        })
        .returning('*')
      results.push(failRow)
    } finally {
      // Selalu hapus file dump sementara agar disk VPS tidak penuh
      // eslint-disable-next-line no-await-in-loop
      await fs.rm(tempFile, { force: true }).catch(() => {})
    }
  }

  await db('backup_configs').where({ id: row.id }).update({
    last_run_at: db.fn.now(),
    updated_at: db.fn.now(),
  })

  const folderUrl = folder?.webViewLink
    || (folder?.id ? `https://drive.google.com/drive/folders/${folder.id}` : null)
  await notifyBackupResult({
    row,
    triggerType,
    results,
    folderUrl,
  })

  return results
}

const triggerBackup = async (opts, ctx) => {
  const { database, triggerType = 'manual', asyncMode = true } = opts || {}
  if (runningBatch) {
    throw new AppError('JOB_ALREADY_RUNNING', {
      message: 'Proses backup sedang berjalan. Tunggu hingga selesai.',
    })
  }

  const row = await ensureConfigRow()
  if (!row.gdrive_refresh_token_enc) {
    throw new AppError('BAD_REQUEST', {
      message: 'Google Drive belum terhubung. Hubungkan Google Drive terlebih dahulu sebelum menjalankan backup.',
    })
  }

  const configuredDbs = parseDatabasesField(row.databases)
  const targetDbs = database ? [String(database).trim()] : configuredDbs
  if (!targetDbs.length) {
    throw new AppError('BAD_REQUEST', {
      message: 'Belum ada database yang dipilih untuk dibackup.',
    })
  }

  const batchId = crypto.randomUUID()
  const actorId = ctx?.actorId || null

  if (ctx) {
    await audit.fromRequest(ctx, 'backup.run.trigger', { type: 'backup_batch', id: batchId }, {
      databases: targetDbs,
      trigger_type: triggerType,
    })
  }

  const runPromise = executeBackupBatch({
    batchId,
    databases: targetDbs,
    triggerType,
    actorId,
  }).finally(() => {
    if (runningBatch === batchId) runningBatch = null
  })

  runningBatch = batchId

  if (asyncMode) {
    runPromise.catch((err) => logger.error(`Backup batch ${batchId} error: ${err.message}`))
    return {
      batch_id: batchId,
      databases: targetDbs,
      status: 'running',
      message: `Backup dimulai untuk ${targetDbs.join(', ')}.`,
    }
  }

  const results = await runPromise
  return {
    batch_id: batchId,
    databases: targetDbs,
    results,
  }
}

const listRuns = async ({
  page = 1, limit = 20, database, status,
}) => {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20))
  const safePage = Math.max(1, Number(page) || 1)
  const offset = (safePage - 1) * safeLimit

  const base = db('backup_runs as r')
    .leftJoin('admin_users as a', 'a.id', 'r.triggered_by')

  if (database) base.where('r.database_name', database)
  if (status) base.where('r.status', status)

  const [{ count }] = await base.clone().count('r.id as count')
  const rows = await base
    .select(
      'r.*',
      'a.email as triggered_by_email',
      'a.name as triggered_by_name',
    )
    .orderBy('r.started_at', 'desc')
    .limit(safeLimit)
    .offset(offset)

  return {
    items: rows.map((r) => ({
      ...r,
      file_size_bytes: r.file_size_bytes !== null ? Number(r.file_size_bytes) : null,
    })),
    total: Number(count || 0),
    page: safePage,
    limit: safeLimit,
  }
}

const deleteRun = async (id, opts, ctx) => {
  const { deleteFromDrive = false } = opts || {}
  const runRow = await db('backup_runs').where({ id }).first()
  if (!runRow) throw new AppError('NOT_FOUND', { message: 'Riwayat backup tidak ditemukan.' })
  if (runRow.status === 'running') {
    throw new AppError('CONFLICT', { message: 'Tidak bisa menghapus backup yang sedang berjalan.' })
  }

  let deletedFromDrive = false
  if (deleteFromDrive && runRow.drive_file_id) {
    try {
      const cfg = await ensureConfigRow()
      if (cfg.gdrive_refresh_token_enc) {
        const accessToken = await getFreshAccessToken(cfg)
        deletedFromDrive = await gdrive.deleteFile({ accessToken, fileId: runRow.drive_file_id })
      }
    } catch (err) {
      logger.warn(`Gagal hapus file Drive ${runRow.drive_file_id}: ${err.message}`)
    }
  }

  await db('backup_runs').where({ id }).delete()
  if (ctx) {
    await audit.fromRequest(ctx, 'backup.run.delete', { type: 'backup_run', id }, {
      database_name: runRow.database_name,
      deleted_from_drive: deletedFromDrive,
    })
  }
  return { id, deleted: true, deleted_from_drive: deletedFromDrive }
}

const testWhatsappNotification = async (ctx) => {
  const row = await ensureConfigRow()
  const wa = resolveWahaSettings(row)
  if (!wa.baseUrl && !waha.isAiHubWaEnabled()) {
    throw new AppError('BAD_REQUEST', {
      message: 'WAHA URL belum diisi (atau isi AI_HUB_APP_KEY di .env api-saas).',
    })
  }
  if (!wa.chatId) {
    throw new AppError('BAD_REQUEST', {
      message: 'Nomor WA atau ID Grup tujuan belum diisi.',
    })
  }

  const timeLabel = getTimeParts(new Date(), row.timezone || TZ_DEFAULT)
  const text = [
    '✅ *Tes Notifikasi Backup Berhasil*',
    `🕒 ${timeLabel.isoDate} ${String(timeLabel.hour).padStart(2, '0')}:${String(timeLabel.minute).padStart(2, '0')} WIB`,
    '',
    'Notifikasi WhatsApp dari *api-saas Backup & Drive* sudah terhubung dengan WAHA.',
  ].join('\n')

  await waha.sendText({
    baseUrl: wa.baseUrl,
    apiKey: wa.apiKey,
    session: wa.session,
    chatId: wa.chatId,
    text,
  })

  if (ctx) {
    await audit.fromRequest(ctx, 'backup.whatsapp.test', { type: 'backup_config', id: row.id }, {
      chat_id: waha.normalizeChatId(wa.chatId),
    })
  }

  return {
    sent: true,
    chat_id: waha.normalizeChatId(wa.chatId),
    session: wa.session,
  }
}

module.exports = {
  ensureConfigRow,
  getConfig,
  updateConfig,
  getGoogleAuthUrl,
  handleGoogleCallback,
  disconnectGoogle,
  triggerBackup,
  listRuns,
  deleteRun,
  testWhatsappNotification,
  getTimeParts,
  parseDatabasesField,
}
