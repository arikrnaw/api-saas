const nodemailer = require('nodemailer')
const config = require('../config')
const logger = require('../utils/logger')
const { AppError } = require('../utils/errors')

let cachedTransport = null

const isSmtpConfigured = () => Boolean(config.mail.host)

const getTransport = () => {
  if (!isSmtpConfigured()) return null
  if (!cachedTransport) {
    cachedTransport = nodemailer.createTransport({
      host: config.mail.host,
      port: config.mail.port,
      secure: config.mail.secure,
      ...(config.mail.user ? { auth: { user: config.mail.user, pass: config.mail.pass } } : {}),
    })
  }
  return cachedTransport
}

const sendMail = async ({ to, subject, text, html }) => {
  if (!isSmtpConfigured()) {
    if (config.app.isProduction) {
      throw new AppError('MAIL_NOT_CONFIGURED', {
        message: 'Konfigurasi SMTP belum diatur di server.',
      })
    }
    logger.warn(`[MAIL DEV CONSOLE] To: ${to} | Subject: ${subject}\n${text}`)
    return { delivered: false, mode: 'console' }
  }

  try {
    const transport = getTransport()
    const info = await transport.sendMail({
      from: config.mail.from,
      to,
      subject,
      text,
      html,
    })
    return { delivered: true, mode: 'smtp', messageId: info.messageId }
  } catch (err) {
    logger.error(`Gagal mengirim email ke ${to}: ${err.message}`)
    throw new AppError('MAIL_SEND_FAILED', {
      message: `Gagal mengirim email verifikasi: ${err.message}`,
    })
  }
}

const sendLoginOtpEmail = async ({ to, name, code, expiresMinutes }) => {
  const subject = `[${config.app.name}] Kode Verifikasi Login: ${code}`
  const text = [
    `Halo ${name || 'Admin'},`,
    '',
    `Kode verifikasi login Control Plane Anda adalah: ${code}`,
    `Kode ini berlaku selama ${expiresMinutes} menit dan hanya dapat digunakan satu kali.`,
    '',
    'Jika Anda tidak merasa melakukan login, segera ubah password akun Anda.',
  ].join('\n')

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #0f172a; color: #f8fafc; border-radius: 16px;">
      <h2 style="margin: 0 0 8px; font-size: 18px; color: #ffffff;">Verifikasi Login Control Plane</h2>
      <p style="margin: 0 0 20px; font-size: 14px; color: #cbd5e1;">Halo <strong>${name || 'Admin'}</strong>, gunakan kode berikut untuk menyelesaikan proses login Anda:</p>
      <div style="text-align: center; padding: 18px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.18); border-radius: 12px; margin-bottom: 20px;">
        <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 30px; font-weight: 700; letter-spacing: 8px; color: #38bdf8;">${code}</span>
      </div>
      <p style="margin: 0 0 8px; font-size: 12px; color: #94a3b8;">Kode berlaku selama <strong>${expiresMinutes} menit</strong> dan hanya dapat dipakai 1 kali.</p>
      <p style="margin: 0; font-size: 12px; color: #94a3b8;">Abaikan email ini dan segera ganti password jika Anda tidak meminta login.</p>
    </div>
  `

  return sendMail({ to, subject, text, html })
}

module.exports = {
  isSmtpConfigured,
  sendMail,
  sendLoginOtpEmail,
}
