/**
 * Dynamic HTTP client ke instance api-kind-saas manapun (endpoint /internal).
 * URL & kunci provisioning dibaca dari record `services` (fallback ke env INTERNAL_PROVISIONING_KEY).
 *
 * Error dipetakan:
 *  - jaringan / timeout / 502 / 503 / 504 / 429 / 409 TENANT_LOCKED -> transient
 *  - selain itu (4xx, 500)                                         -> permanent
 */
const config = require('../config')
const { decrypt } = require('../lib/crypto')
const { StepError, transient } = require('../lib/errors')
const { scrub } = require('../lib/audit')

const MAX_BODY_BYTES = 10 * 1024

/** Potong body maks 10 KB dan buang field rahasia sebelum disimpan di provisioning_steps */
const truncateBody = (body) => {
  if (body === undefined || body === null) return null
  const clean = typeof body === 'object' ? scrub(body) : body
  const text = typeof clean === 'string' ? clean : JSON.stringify(clean)
  if (text.length <= MAX_BODY_BYTES) return typeof clean === 'string' ? { raw: clean } : clean
  return { truncated: true, preview: text.slice(0, MAX_BODY_BYTES) }
}

const resolveProvisioningKey = (service) => {
  if (service?.provisioning_key_enc) return decrypt(service.provisioning_key_enc)
  return config.internal.provisioningKey
}

const baseUrlOf = (service) => String(service.internal_url || '').replace(/\/+$/, '')

const request = async (service, method, path, {
  body, query, timeoutMs, requestId, idempotencyKey, actorEmail,
} = {}) => {
  const baseUrl = baseUrlOf(service)
  const label = service?.code || 'kind-service'
  const qs = query && typeof query === 'object'
    ? new URLSearchParams(
      Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ).toString()
    : ''
  const url = `${baseUrl}${path}${qs ? `?${qs}` : ''}`
  const effectiveTimeout = timeoutMs || service?.default_timeout_ms || config.serviceApi.defaultTimeoutMs
  const headers = {
    'Content-Type': 'application/json',
    'X-Internal-Key': resolveProvisioningKey(service),
    'X-Service-Code': label,
  }
  if (requestId) headers['X-Request-ID'] = requestId
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  if (actorEmail) headers['X-Actor-Email'] = actorEmail

  let res
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(effectiveTimeout),
    })
  } catch (err) {
    const code = err.name === 'TimeoutError' ? 'TIMEOUT' : (err.cause?.code || err.name)
    throw transient(`${label} ${method} ${path} gagal: ${err.cause?.message || err.message}`, { code })
  }

  const text = await res.text()
  let json
  try { json = text ? JSON.parse(text) : null } catch (e) { json = undefined }

  if (res.ok) return { status: res.status, body: json ?? text }

  const errCode = json?.error?.code
  const isTransient = [429, 502, 503, 504].includes(res.status) || (res.status === 409 && errCode === 'TENANT_LOCKED')
  throw new StepError(json?.error?.message || `${label} HTTP ${res.status}`, {
    transient: isTransient,
    code: errCode || `HTTP_${res.status}`,
    httpStatus: res.status,
    detail: json?.error?.detail || json?.error?.details,
    responseBody: truncateBody(json ?? text),
  })
}

const tenantPath = (clientId, suffix) => `/tenants/${encodeURIComponent(clientId)}/${suffix}`

module.exports = {
  truncateBody,
  migrate: (service, clientId, { target = 'latest', ...opts } = {}) => request(service, 'POST', tenantPath(clientId, 'migrate'), {
    body: { target },
    timeoutMs: service?.migrate_timeout_ms || config.serviceApi.migrateTimeoutMs,
    ...opts,
  }),
  seed: (service, clientId, opts = {}) => request(service, 'POST', tenantPath(clientId, 'seed'), {
    body: { include_system_user: true },
    timeoutMs: service?.seed_timeout_ms || config.serviceApi.seedTimeoutMs,
    ...opts,
  }),
  verify: (service, clientId, opts = {}) => request(service, 'GET', tenantPath(clientId, 'verify'), {
    timeoutMs: service?.seed_timeout_ms || config.serviceApi.seedTimeoutMs,
    ...opts,
  }),
  resetSystemUser: (service, clientId, opts = {}) => request(service, 'POST', tenantPath(clientId, 'system-user/reset'), {
    body: {},
    ...opts,
  }),
  release: (service, clientCode, opts = {}) => request(service, 'POST', '/tenants/release', {
    body: { client_code: clientCode },
    timeoutMs: 10000,
    ...opts,
  }),
  migrationStatus: (service, opts = {}) => request(service, 'GET', '/migrations/status', {
    timeoutMs: 15000,
    ...opts,
  }),
  proxy: (service, method, path, opts = {}) => request(service, method, path, {
    timeoutMs: opts.timeoutMs || 20000,
    ...opts,
  }),
}
