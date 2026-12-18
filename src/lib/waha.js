/**
 * Client ringan untuk kirim notifikasi WhatsApp.
 * Prioritas 1: lewat centralized `api-ai-hub` (/api/v1/wa/send) bila AI_HUB_URL & AI_HUB_APP_KEY diisi.
 * Prioritas 2 (fallback): langsung ke WAHA (/api/sendText) bila baseUrl tersedia.
 * Mendukung nomor HP (08xxx / 628xxx) maupun ID Grup (@g.us).
 */
const config = require('../config')
const logger = require('../utils/logger')

const normalizeChatId = (raw) => {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.includes('@')) return trimmed
  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`
  return `${digits}@c.us`
}

const isAiHubWaEnabled = () => Boolean(config.aiHub?.url && config.aiHub?.appKey)

const sendViaAiHub = async ({
  chatId, text, session = 'default', instanceCode = null,
}) => {
  const res = await fetch(`${config.aiHub.url}/api/v1/wa/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-App-Key': config.aiHub.appKey,
    },
    body: JSON.stringify({
      chat_id: chatId,
      text: String(text || ''),
      session: String(session || 'default').trim() || 'default',
      ...(instanceCode || config.aiHub.wahaInstance
        ? { instance_code: instanceCode || config.aiHub.wahaInstance }
        : {}),
      mark_as_bot: true,
    }),
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`AI Hub WA gagal (${res.status}): ${errText.slice(0, 300) || res.statusText}`)
  }
  const json = await res.json().catch(() => ({ ok: true }))
  return json?.data !== undefined ? json.data : json
}

const sendText = async ({
  baseUrl, apiKey, session = 'default', chatId, text, instanceCode = null,
}) => {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '')
  const normalizedChatId = normalizeChatId(chatId)
  if (!normalizedChatId) throw new Error('Nomor WA / Chat ID tujuan belum diisi.')

  if (isAiHubWaEnabled()) {
    try {
      return await sendViaAiHub({
        chatId: normalizedChatId,
        text,
        session,
        instanceCode,
      })
    } catch (err) {
      logger.warn(`AI Hub WA send gagal, coba fallback WAHA langsung: ${err.message}`)
      if (!cleanBase) throw err
    }
  }

  if (!cleanBase) throw new Error('WAHA URL belum diisi (atau isi AI_HUB_APP_KEY untuk kirim lewat AI Hub).')

  const headers = { 'Content-Type': 'application/json' }
  if (apiKey) headers['X-Api-Key'] = String(apiKey).trim()

  const res = await fetch(`${cleanBase}/api/sendText`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      session: String(session || 'default').trim() || 'default',
      chatId: normalizedChatId,
      text: String(text || ''),
    }),
    signal: AbortSignal.timeout(15000),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`WAHA gagal (${res.status}): ${errText.slice(0, 300) || res.statusText}`)
  }

  return res.json().catch(() => ({ ok: true }))
}

module.exports = { normalizeChatId, isAiHubWaEnabled, sendText }
