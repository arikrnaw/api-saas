/**
 * Proxy Control Plane ke `api-ai-hub` (/api/v1/admin/*).
 * Memungkinkan admin mengelola semua Provider AI, Project App Keys, WAHA Instances,
 * Routing Rules, dan Log Pemakaian dari 1 pintu di `ui-saas`.
 */
const router = require('express').Router()
const config = require('../../config')
const { authenticate, canWrite } = require('../../middlewares/auth')
const { ok, wrapAll } = require('../../utils/response')
const { AppError } = require('../../utils/errors')

const ensureHubConfigured = () => {
  if (!config.aiHub.url || !config.aiHub.adminKey) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      message: 'AI_HUB_URL dan AI_HUB_ADMIN_KEY belum diatur di .env api-saas.',
    })
  }
  return { baseUrl: config.aiHub.url, adminKey: config.aiHub.adminKey }
}

const proxyToHub = async (method, path, { body, query, timeoutMs = 20000 } = {}) => {
  const { baseUrl, adminKey } = ensureHubConfigured()
  const qs = query && typeof query === 'object'
    ? new URLSearchParams(
      Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''),
    ).toString()
    : ''
  const url = `${baseUrl}/api/v1/admin${path}${qs ? `?${qs}` : ''}`

  let res
  try {
    res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Hub-Admin-Key': adminKey,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new AppError('UPSTREAM_ERROR', {
      message: `Gagal terhubung ke api-ai-hub (${url}): ${err.cause?.message || err.message}`,
    })
  }

  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = null }

  if (!res.ok) {
    throw new AppError('UPSTREAM_ERROR', {
      httpStatus: res.status >= 400 && res.status < 600 ? res.status : 502,
      message: json?.error?.message || `api-ai-hub HTTP ${res.status}`,
      details: json?.error?.details,
    })
  }

  return json?.data !== undefined ? json.data : json
}

router.use(authenticate)

const ctrl = wrapAll({
  status: async (req, res) => {
    const configured = Boolean(config.aiHub.url && config.aiHub.adminKey)
    if (!configured) {
      return ok(res, {
        configured: false,
        connected: false,
        url: config.aiHub.url || null,
        error: 'Isi AI_HUB_URL & AI_HUB_ADMIN_KEY di .env api-saas.',
      })
    }
    const started = Date.now()
    try {
      const r = await fetch(`${config.aiHub.url}/health/ready`, { signal: AbortSignal.timeout(5000) })
      return ok(res, {
        configured: true,
        connected: r.ok,
        url: config.aiHub.url,
        latency_ms: Date.now() - started,
        http_status: r.status,
      })
    } catch (err) {
      return ok(res, {
        configured: true,
        connected: false,
        url: config.aiHub.url,
        latency_ms: Date.now() - started,
        error: err.cause?.message || err.message,
      })
    }
  },

  overview: async (req, res) => ok(res, await proxyToHub('GET', '/overview')),

  listApps: async (req, res) => ok(res, await proxyToHub('GET', '/apps')),
  createApp: async (req, res) => ok(res, await proxyToHub('POST', '/apps', { body: req.body }), { status: 201 }),
  updateApp: async (req, res) => ok(res, await proxyToHub('PATCH', `/apps/${req.params.id}`, { body: req.body })),
  rotateAppKey: async (req, res) => ok(res, await proxyToHub('POST', `/apps/${req.params.id}/rotate-key`)),
  deleteApp: async (req, res) => ok(res, await proxyToHub('DELETE', `/apps/${req.params.id}`)),

  listProviders: async (req, res) => ok(res, await proxyToHub('GET', '/providers')),
  upsertProvider: async (req, res) => ok(res, await proxyToHub('PUT', '/providers', { body: req.body })),
  testProvider: async (req, res) => ok(res, await proxyToHub('POST', `/providers/${encodeURIComponent(req.params.code)}/test`, { timeoutMs: 35000 })),

  listWaha: async (req, res) => ok(res, await proxyToHub('GET', '/waha-instances')),
  createWaha: async (req, res) => ok(res, await proxyToHub('POST', '/waha-instances', { body: req.body }), { status: 201 }),
  updateWaha: async (req, res) => ok(res, await proxyToHub('PATCH', `/waha-instances/${req.params.id}`, { body: req.body })),
  deleteWaha: async (req, res) => ok(res, await proxyToHub('DELETE', `/waha-instances/${req.params.id}`)),
  wahaHealth: async (req, res) => ok(res, await proxyToHub('GET', `/waha-instances/${encodeURIComponent(req.params.code)}/health`)),
  wahaTestSend: async (req, res) => ok(res, await proxyToHub('POST', '/waha-instances/test-send', { body: req.body })),

  listRules: async (req, res) => ok(res, await proxyToHub('GET', '/routing-rules')),
  createRule: async (req, res) => ok(res, await proxyToHub('POST', '/routing-rules', { body: req.body }), { status: 201 }),
  updateRule: async (req, res) => ok(res, await proxyToHub('PATCH', `/routing-rules/${req.params.id}`, { body: req.body })),
  deleteRule: async (req, res) => ok(res, await proxyToHub('DELETE', `/routing-rules/${req.params.id}`)),

  aiLogs: async (req, res) => ok(res, await proxyToHub('GET', '/logs/ai', { query: req.query })),
  waLogs: async (req, res) => ok(res, await proxyToHub('GET', '/logs/wa', { query: req.query })),
})

router.get('/status', ctrl.status)
router.get('/overview', ctrl.overview)

router.get('/apps', ctrl.listApps)
router.post('/apps', canWrite, ctrl.createApp)
router.patch('/apps/:id', canWrite, ctrl.updateApp)
router.post('/apps/:id/rotate-key', canWrite, ctrl.rotateAppKey)
router.delete('/apps/:id', canWrite, ctrl.deleteApp)

router.get('/providers', ctrl.listProviders)
router.put('/providers', canWrite, ctrl.upsertProvider)
router.post('/providers/:code/test', canWrite, ctrl.testProvider)

router.get('/waha-instances', ctrl.listWaha)
router.post('/waha-instances', canWrite, ctrl.createWaha)
router.patch('/waha-instances/:id', canWrite, ctrl.updateWaha)
router.delete('/waha-instances/:id', canWrite, ctrl.deleteWaha)
router.get('/waha-instances/:code/health', ctrl.wahaHealth)
router.post('/waha-instances/test-send', canWrite, ctrl.wahaTestSend)

router.get('/routing-rules', ctrl.listRules)
router.post('/routing-rules', canWrite, ctrl.createRule)
router.patch('/routing-rules/:id', canWrite, ctrl.updateRule)
router.delete('/routing-rules/:id', canWrite, ctrl.deleteRule)

router.get('/logs/ai', ctrl.aiLogs)
router.get('/logs/wa', ctrl.waLogs)

module.exports = router
