/**
 * Client ringan untuk kirim notifikasi WhatsApp via WAHA (/api/sendText).
 * Mendukung nomor HP (08xxx / 628xxx) maupun ID Grup (@g.us).
 */

const normalizeChatId = (raw) => {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  if (trimmed.includes('@')) return trimmed
  let digits = trimmed.replace(/\D/g, '')
  if (!digits) return ''
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`
  return `${digits}@c.us`
}

const sendText = async ({
  baseUrl, apiKey, session = 'default', chatId, text,
}) => {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '')
  const normalizedChatId = normalizeChatId(chatId)
  if (!cleanBase) throw new Error('WAHA URL belum diisi.')
  if (!normalizedChatId) throw new Error('Nomor WA / Chat ID tujuan belum diisi.')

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

module.exports = { normalizeChatId, sendText }
