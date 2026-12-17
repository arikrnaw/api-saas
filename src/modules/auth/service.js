const crypto = require('crypto')
const bcrypt = require('bcrypt')
const config = require('../../config')
const db = require('../../database')
const { stamp, alive } = require('../../database')
const { AppError } = require('../../utils/errors')
const { toMs } = require('../../utils/duration')
const { signAccessToken } = require('../../middlewares/auth')
const { sha256 } = require('../../lib/crypto')
const audit = require('../../lib/audit')
const mailer = require('../../lib/mailer')

const PROFILE_COLUMNS = [
  'id', 'email', 'name', 'role', 'is_active', 'login_otp_enabled', 'last_login_at', 'created_at', 'updated_at',
]

// Dipakai saat email tidak ditemukan, supaya waktu respons sama (anti user enumeration)
const DUMMY_HASH = bcrypt.hashSync('dummy-password', 10)

const maskEmail = (email) => {
  const [local = '', domain = ''] = String(email || '').split('@')
  if (!domain) return '***'
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2)
  return `${visible}***@${domain}`
}

const generateOtpCode = () => String(crypto.randomInt(100000, 1000000))

/**
 * Refresh token opaque: "<id row>.<random>" — yang disimpan hanya sha256(random).
 */
const issueTokens = async (admin, ctx, trx = db) => {
  const secret = crypto.randomBytes(32).toString('base64url')
  const refreshTtlMs = toMs(config.jwt.refreshTtl)
  const [row] = await trx('admin_refresh_tokens').insert(stamp.create({
    admin_user_id: admin.id,
    token_hash: sha256(secret),
    expires_at: new Date(Date.now() + refreshTtlMs),
    user_agent: ctx.userAgent?.slice(0, 255) || null,
    ip_address: ctx.ip?.slice(0, 45) || null,
  }, admin.id)).returning(['id'])

  return {
    token_type: 'Bearer',
    access_token: signAccessToken(admin),
    expires_in: Math.floor(toMs(config.jwt.accessTtl) / 1000),
    refresh_token: `${row.id}.${secret}`,
    refresh_expires_in: Math.floor(refreshTtlMs / 1000),
  }
}

const findRefreshToken = async (token) => {
  const [id, secret] = String(token || '').split('.')
  if (!id || !secret || !/^[0-9a-f-]{36}$/i.test(id)) throw new AppError('INVALID_REFRESH_TOKEN')
  const row = await alive(db('admin_refresh_tokens')).where({ id }).first()
  const valid = row
    && !row.revoked_at
    && new Date(row.expires_at) > new Date()
    && crypto.timingSafeEqual(Buffer.from(row.token_hash), Buffer.from(sha256(secret)))
  if (!valid) throw new AppError('INVALID_REFRESH_TOKEN')
  return row
}

const buildAdminSummary = (admin) => ({
  id: admin.id,
  email: admin.email,
  name: admin.name,
  role: admin.role,
  is_active: admin.is_active,
  login_otp_enabled: Boolean(admin.login_otp_enabled),
  last_login_at: admin.last_login_at || null,
  smtp_configured: mailer.isSmtpConfigured(),
})

const completeLogin = async (admin, ctx) => {
  const tokens = await db.transaction(async (trx) => {
    await trx('admin_users').where({ id: admin.id }).update(stamp.update({ last_login_at: trx.fn.now() }, admin.id))
    return issueTokens(admin, ctx, trx)
  })
  await audit.record({
    actorType: 'admin', actorId: admin.id, action: 'auth.login', targetType: 'admin_user', targetId: admin.id, ctx,
  })

  return {
    requires_otp: false,
    ...tokens,
    admin: buildAdminSummary(admin),
  }
}

const login = async ({ email, password }, ctx) => {
  const admin = await alive(db('admin_users')).whereRaw('lower(email) = ?', [email.toLowerCase()]).first()
  const match = await bcrypt.compare(password, admin?.password_hash || DUMMY_HASH)
  if (!admin || !match || !admin.is_active) {
    await audit.record({
      actorType: 'system', action: 'auth.login_failed', targetType: 'admin_user', targetId: admin?.id, after: { email }, ctx,
    })
    throw new AppError('INVALID_CREDENTIALS')
  }

  if (!admin.login_otp_enabled) {
    return completeLogin(admin, ctx)
  }

  const code = generateOtpCode()
  const challengeToken = crypto.randomBytes(32).toString('base64url')
  const ttlSeconds = config.auth.loginOtpTtlSeconds
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

  const mailResult = await mailer.sendLoginOtpEmail({
    to: admin.email,
    name: admin.name,
    code,
    expiresMinutes: Math.max(1, Math.round(ttlSeconds / 60)),
  })

  await db.transaction(async (trx) => {
    await trx('admin_login_otps')
      .where({ admin_user_id: admin.id })
      .whereNull('used_at')
      .update({ used_at: trx.fn.now() })

    await trx('admin_login_otps').insert({
      admin_user_id: admin.id,
      code_hash: sha256(code),
      challenge_hash: sha256(challengeToken),
      attempts: 0,
      max_attempts: config.auth.loginOtpMaxAttempts,
      expires_at: expiresAt,
      last_sent_at: trx.fn.now(),
      user_agent: ctx.userAgent?.slice(0, 255) || null,
      ip_address: ctx.ip?.slice(0, 45) || null,
    })
  })

  await audit.record({
    actorType: 'admin',
    actorId: admin.id,
    action: 'auth.login_otp_sent',
    targetType: 'admin_user',
    targetId: admin.id,
    after: { delivery_mode: mailResult.mode },
    ctx,
  })

  return {
    requires_otp: true,
    challenge_token: challengeToken,
    email_masked: maskEmail(admin.email),
    expires_in: ttlSeconds,
    resend_cooldown: config.auth.loginOtpResendCooldownSeconds,
    delivery_mode: mailResult.mode,
    ...(!config.app.isProduction && mailResult.mode === 'console' ? { dev_otp_code: code } : {}),
  }
}

const verifyOtp = async ({ challenge_token: challengeToken, code }, ctx) => {
  const otpRow = await db('admin_login_otps')
    .where({ challenge_hash: sha256(challengeToken) })
    .first()

  if (!otpRow || otpRow.used_at) {
    throw new AppError('INVALID_OTP', { message: 'Kode verifikasi tidak valid atau sudah digunakan.' })
  }
  if (new Date(otpRow.expires_at) <= new Date()) {
    throw new AppError('OTP_EXPIRED', { message: 'Kode verifikasi sudah kedaluwarsa. Silakan kirim ulang kode.' })
  }
  if (otpRow.attempts >= otpRow.max_attempts) {
    throw new AppError('OTP_TOO_MANY_ATTEMPTS', { message: 'Terlalu banyak percobaan kode salah. Silakan login ulang.' })
  }

  const matched = crypto.timingSafeEqual(Buffer.from(otpRow.code_hash), Buffer.from(sha256(code)))
  if (!matched) {
    const nextAttempts = otpRow.attempts + 1
    await db('admin_login_otps')
      .where({ id: otpRow.id })
      .update({ attempts: nextAttempts })

    if (nextAttempts >= otpRow.max_attempts) {
      throw new AppError('OTP_TOO_MANY_ATTEMPTS', { message: 'Terlalu banyak percobaan kode salah. Silakan login ulang.' })
    }
    throw new AppError('INVALID_OTP', {
      message: `Kode verifikasi salah. Sisa percobaan: ${otpRow.max_attempts - nextAttempts}.`,
    })
  }

  const admin = await alive(db('admin_users')).where({ id: otpRow.admin_user_id, is_active: true }).first()
  if (!admin) throw new AppError('INVALID_CREDENTIALS')

  const claimed = await db('admin_login_otps')
    .where({ id: otpRow.id })
    .whereNull('used_at')
    .update({ used_at: db.fn.now() })
  if (!claimed) {
    throw new AppError('INVALID_OTP', { message: 'Kode verifikasi sudah digunakan.' })
  }

  return completeLogin(admin, ctx)
}

const resendOtp = async ({ challenge_token: challengeToken }, ctx) => {
  const otpRow = await db('admin_login_otps')
    .where({ challenge_hash: sha256(challengeToken) })
    .whereNull('used_at')
    .first()

  if (!otpRow) {
    throw new AppError('INVALID_OTP', { message: 'Sesi verifikasi tidak ditemukan. Silakan login ulang.' })
  }

  const cooldownSec = config.auth.loginOtpResendCooldownSeconds
  const elapsedSec = Math.floor((Date.now() - new Date(otpRow.last_sent_at).getTime()) / 1000)
  if (elapsedSec < cooldownSec) {
    throw new AppError('OTP_RESEND_COOLDOWN', {
      message: `Tunggu ${cooldownSec - elapsedSec} detik sebelum mengirim ulang kode.`,
      details: { retry_after_seconds: cooldownSec - elapsedSec },
    })
  }

  const admin = await alive(db('admin_users')).where({ id: otpRow.admin_user_id, is_active: true }).first()
  if (!admin) throw new AppError('INVALID_CREDENTIALS')

  const code = generateOtpCode()
  const ttlSeconds = config.auth.loginOtpTtlSeconds
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000)

  const mailResult = await mailer.sendLoginOtpEmail({
    to: admin.email,
    name: admin.name,
    code,
    expiresMinutes: Math.max(1, Math.round(ttlSeconds / 60)),
  })

  await db('admin_login_otps')
    .where({ id: otpRow.id })
    .update({
      code_hash: sha256(code),
      attempts: 0,
      expires_at: expiresAt,
      last_sent_at: db.fn.now(),
    })

  await audit.record({
    actorType: 'admin',
    actorId: admin.id,
    action: 'auth.login_otp_resent',
    targetType: 'admin_user',
    targetId: admin.id,
    after: { delivery_mode: mailResult.mode },
    ctx,
  })

  return {
    sent: true,
    email_masked: maskEmail(admin.email),
    expires_in: ttlSeconds,
    resend_cooldown: cooldownSec,
    delivery_mode: mailResult.mode,
    ...(!config.app.isProduction && mailResult.mode === 'console' ? { dev_otp_code: code } : {}),
  }
}

/** Rotasi: token lama dicabut, token baru diterbitkan */
const refresh = async ({ refresh_token }, ctx) => {
  const row = await findRefreshToken(refresh_token)
  const admin = await alive(db('admin_users')).where({ id: row.admin_user_id, is_active: true }).first()
  if (!admin) throw new AppError('INVALID_REFRESH_TOKEN')

  return db.transaction(async (trx) => {
    const revoked = await trx('admin_refresh_tokens')
      .where({ id: row.id }).whereNull('revoked_at')
      .update(stamp.update({ revoked_at: trx.fn.now() }, admin.id))
    if (!revoked) throw new AppError('INVALID_REFRESH_TOKEN') // dipakai bersamaan
    return issueTokens(admin, ctx, trx)
  })
}

const logout = async ({ refresh_token }, ctx) => {
  const row = await findRefreshToken(refresh_token).catch(() => null)
  if (row && row.admin_user_id === ctx.actorId) {
    await db('admin_refresh_tokens').where({ id: row.id }).update(stamp.update({ revoked_at: db.fn.now() }, ctx.actorId))
  }
  await audit.fromRequest(ctx, 'auth.logout', { type: 'admin_user', id: ctx.actorId })
  return { logged_out: true }
}

const me = async (adminId) => {
  const admin = await alive(db('admin_users')).where({ id: adminId }).first(PROFILE_COLUMNS)
  if (!admin || !admin.is_active) throw new AppError('UNAUTHORIZED')
  return {
    ...admin,
    smtp_configured: mailer.isSmtpConfigured(),
  }
}

const updateMe = async (adminId, body, ctx) => {
  const before = await me(adminId)
  const data = {}
  if (body.name !== undefined) data.name = body.name
  if (body.email !== undefined) {
    const email = body.email.toLowerCase()
    const dup = await alive(db('admin_users')).whereRaw('lower(email) = ?', [email]).whereNot({ id: adminId }).first('id')
    if (dup) throw new AppError('EMAIL_TAKEN')
    data.email = email
  }
  if (body.login_otp_enabled !== undefined) {
    data.login_otp_enabled = Boolean(body.login_otp_enabled)
  }
  const [row] = await db('admin_users').where({ id: adminId }).update(stamp.update(data, adminId)).returning(PROFILE_COLUMNS)
  await audit.fromRequest(ctx, 'auth.update_me', { type: 'admin_user', id: adminId }, { before, after: row })
  return {
    ...row,
    smtp_configured: mailer.isSmtpConfigured(),
  }
}

const changePassword = async (adminId, { current_password: currentPassword, new_password: newPassword }, ctx) => {
  const admin = await alive(db('admin_users')).where({ id: adminId, is_active: true }).first()
  if (!admin) throw new AppError('UNAUTHORIZED')
  const match = await bcrypt.compare(currentPassword, admin.password_hash)
  if (!match) throw new AppError('INVALID_CREDENTIALS')

  const hash = await bcrypt.hash(newPassword, config.auth.bcryptRounds)
  await db.transaction(async (trx) => {
    await trx('admin_users').where({ id: adminId }).update(stamp.update({ password_hash: hash }, adminId))
    await trx('admin_refresh_tokens').where({ admin_user_id: adminId }).whereNull('revoked_at')
      .update(stamp.update({ revoked_at: trx.fn.now() }, adminId))
  })
  await audit.fromRequest(ctx, 'auth.change_password', { type: 'admin_user', id: adminId })
  return { changed: true }
}

module.exports = {
  login, verifyOtp, resendOtp, refresh, logout, me, updateMe, changePassword, PROFILE_COLUMNS,
}
