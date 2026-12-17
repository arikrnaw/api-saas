/**
 * Google Drive API v3 & OAuth 2.0 client (tanpa dependency eksternal — pakai native fetch).
 * Scope `drive.file` hanya mengakses folder & file yang dibuat oleh aplikasi ini.
 */
const fs = require('fs/promises')

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo'
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files'
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files'

const SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ')

const parseJsonOrText = async (res) => {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch (e) {
    return { raw: text }
  }
}

const formatGoogleError = (data, fallback) => (
  data?.error_description
  || data?.error?.message
  || (typeof data?.error === 'string' ? data.error : null)
  || data?.raw
  || fallback
)

const buildAuthUrl = ({ clientId, redirectUri, state }) => {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  })
  return `${GOOGLE_AUTH_URL}?${params.toString()}`
}

const exchangeCode = async ({
  code, clientId, clientSecret, redirectUri,
}) => {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  })
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(20000),
  })
  const data = await parseJsonOrText(res)
  if (!res.ok) {
    throw new Error(formatGoogleError(data, `Google OAuth token exchange gagal (${res.status})`))
  }
  return data
}

const refreshAccessToken = async ({ refreshToken, clientId, clientSecret }) => {
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
  })
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(20000),
  })
  const data = await parseJsonOrText(res)
  if (!res.ok) {
    throw new Error(formatGoogleError(data, `Gagal refresh token Google Drive (${res.status})`))
  }
  return data
}

const getUserEmail = async (accessToken) => {
  const res = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) return null
  const data = await res.json().catch(() => null)
  return data?.email || null
}

const escapeQuery = (val) => String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'")

const ensureFolder = async ({ accessToken, folderId, folderName = 'VPS Backups' }) => {
  // Jika sudah ada folderId, cek apakah masih ada & belum dihapus
  if (folderId) {
    const checkRes = await fetch(
      `${DRIVE_FILES_URL}/${encodeURIComponent(folderId)}?fields=id,name,trashed,webViewLink`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(15000),
      },
    )
    if (checkRes.ok) {
      const existing = await checkRes.json().catch(() => null)
      if (existing && existing.id && !existing.trashed) {
        return existing
      }
    }
  }

  // Cari folder dengan nama sama di root
  const safeName = String(folderName || 'VPS Backups').trim() || 'VPS Backups'
  const q = `mimeType='application/vnd.google-apps.folder' and name='${escapeQuery(safeName)}' and trashed=false`
  const searchParams = new URLSearchParams({
    q,
    fields: 'files(id,name,webViewLink)',
    pageSize: '5',
  })
  const searchRes = await fetch(`${DRIVE_FILES_URL}?${searchParams.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  })
  if (searchRes.ok) {
    const searchData = await searchRes.json().catch(() => null)
    const found = searchData?.files?.[0]
    if (found?.id) return found
  }

  // Buat folder baru
  const createRes = await fetch(`${DRIVE_FILES_URL}?fields=id,name,webViewLink`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: safeName,
      mimeType: 'application/vnd.google-apps.folder',
    }),
    signal: AbortSignal.timeout(15000),
  })
  const created = await parseJsonOrText(createRes)
  if (!createRes.ok) {
    throw new Error(formatGoogleError(created, `Gagal membuat folder Google Drive (${createRes.status})`))
  }
  return created
}

/**
 * Upload file backup ke Google Drive via Resumable Upload API.
 * Aman untuk file dump besar (chunk 8 MB).
 */
const uploadFileResumable = async ({
  accessToken, filePath, fileName, mimeType = 'application/octet-stream', folderId,
}) => {
  const stat = await fs.stat(filePath)
  const totalBytes = stat.size

  const initRes = await fetch(`${DRIVE_UPLOAD_URL}?uploadType=resumable&fields=id,name,size,webViewLink`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(totalBytes),
    },
    body: JSON.stringify({
      name: fileName,
      parents: folderId ? [folderId] : undefined,
    }),
    signal: AbortSignal.timeout(30000),
  })
  if (!initRes.ok) {
    const errData = await parseJsonOrText(initRes)
    throw new Error(formatGoogleError(errData, `Gagal memulai upload Google Drive (${initRes.status})`))
  }

  const uploadUrl = initRes.headers.get('location')
  if (!uploadUrl) {
    throw new Error('Google Drive tidak mengembalikan resumable upload location.')
  }

  const chunkSize = 8 * 1024 * 1024 // 8 MB (kelipatan 256 KB sesuai syarat Google Drive)
  const fh = await fs.open(filePath, 'r')
  try {
    let offset = 0
    while (offset < totalBytes || totalBytes === 0) {
      const length = Math.min(chunkSize, totalBytes - offset)
      const buf = Buffer.allocUnsafe(length)
      if (length > 0) {
        // eslint-disable-next-line no-await-in-loop
        await fh.read(buf, 0, length, offset)
      }
      const end = offset + length - 1
      const contentRange = totalBytes === 0
        ? 'bytes */0'
        : `bytes ${offset}-${end}/${totalBytes}`

      // eslint-disable-next-line no-await-in-loop
      const putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': mimeType,
          'Content-Length': String(length),
          'Content-Range': contentRange,
        },
        body: buf,
        signal: AbortSignal.timeout(120000),
      })

      if (putRes.status === 308) {
        offset += length
        // eslint-disable-next-line no-continue
        continue
      }

      // eslint-disable-next-line no-await-in-loop
      const doneData = await parseJsonOrText(putRes)
      if (!putRes.ok) {
        throw new Error(formatGoogleError(doneData, `Upload Google Drive gagal (${putRes.status})`))
      }

      return {
        id: doneData.id,
        name: doneData.name || fileName,
        size: Number(doneData.size || totalBytes),
        webViewLink: doneData.webViewLink || `https://drive.google.com/file/d/${doneData.id}/view`,
      }
    }
    throw new Error('Upload selesai tanpa respons akhir dari Google Drive.')
  } finally {
    await fh.close()
  }
}

const deleteFile = async ({ accessToken, fileId }) => {
  if (!fileId) return false
  const res = await fetch(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15000),
  })
  return res.ok || res.status === 404
}

/**
 * Hapus file backup lama milik database tertentu di folder Drive jika melebihi keepCount.
 */
const pruneOldBackups = async ({
  accessToken, folderId, dbName, keepCount = 8,
}) => {
  if (!folderId || !keepCount || keepCount < 1) return 0
  const prefix = `${dbName}_`
  const q = `'${escapeQuery(folderId)}' in parents and name contains '${escapeQuery(prefix)}' and trashed=false`
  const params = new URLSearchParams({
    q,
    orderBy: 'createdTime desc',
    fields: 'files(id,name,createdTime)',
    pageSize: '100',
  })
  const res = await fetch(`${DRIVE_FILES_URL}?${params.toString()}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20000),
  })
  if (!res.ok) return 0
  const data = await res.json().catch(() => null)
  const matching = (data?.files || []).filter((f) => String(f.name || '').startsWith(prefix))
  const toDelete = matching.slice(keepCount)
  let deleted = 0
  // eslint-disable-next-line no-restricted-syntax
  for (const file of toDelete) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await deleteFile({ accessToken, fileId: file.id }).catch(() => false)
    if (ok) deleted += 1
  }
  return deleted
}

module.exports = {
  buildAuthUrl,
  exchangeCode,
  refreshAccessToken,
  getUserEmail,
  ensureFolder,
  uploadFileResumable,
  deleteFile,
  pruneOldBackups,
}
