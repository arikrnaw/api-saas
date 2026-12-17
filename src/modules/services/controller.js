const { ok, created, wrapAll } = require('../../utils/response')
const { ctxOf } = require('../../utils/context')
const service = require('./service')

const list = async (req, res) => {
  const { rows, meta } = await service.list(req.valid.query)
  return ok(res, rows, { meta })
}

const detail = async (req, res) => ok(res, await service.detail(req.valid.params.id))

const create = async (req, res) => created(res, await service.create(req.valid.body, ctxOf(req)))

const update = async (req, res) => ok(res, await service.update(req.valid.params.id, req.valid.body, ctxOf(req)))

const remove = async (req, res) => ok(res, await service.remove(req.valid.params.id, ctxOf(req)))

const testConnection = async (req, res) => ok(res, await service.testConnection(req.valid.params.id))

const listTenants = async (req, res) => {
  const { rows, meta } = await service.listTenants(req.valid.params.id, req.valid.query)
  return ok(res, rows, { meta })
}

const monitorLive = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'GET',
    path: '/monitor/live',
    timeoutMs: 12000,
  }, ctxOf(req)),
)

const getControlSettings = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'GET',
    path: '/control/settings',
  }, ctxOf(req)),
)

const updateControlSettings = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'PATCH',
    path: '/control/settings',
    body: req.body,
    auditAction: 'service.control.settings',
  }, ctxOf(req)),
)

const listControlUsers = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'GET',
    path: '/control/users',
    query: req.query,
  }, ctxOf(req)),
)

const updateControlUserStatus = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'PATCH',
    path: `/control/users/${encodeURIComponent(req.valid.params.userId)}/status`,
    body: req.body,
    auditAction: 'service.control.user_status',
  }, ctxOf(req)),
)

const forceLogoutControlUser = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'POST',
    path: `/control/users/${encodeURIComponent(req.valid.params.userId)}/force-logout`,
    body: {},
    auditAction: 'service.control.user_force_logout',
  }, ctxOf(req)),
)

const listControlHouseholds = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'GET',
    path: '/control/households',
    query: req.query,
  }, ctxOf(req)),
)

const runControlMigrations = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'POST',
    path: '/migrations/run',
    body: {},
    timeoutMs: 60000,
    auditAction: 'service.control.migrate',
  }, ctxOf(req)),
)

const sendControlBroadcast = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'POST',
    path: '/control/broadcast',
    body: req.body,
    timeoutMs: 30000,
    auditAction: 'service.control.broadcast',
  }, ctxOf(req)),
)

const runControlScheduler = async (req, res) => ok(
  res,
  await service.proxyServiceEndpoint(req.valid.params.id, {
    method: 'POST',
    path: '/control/scheduler/run',
    body: {},
    timeoutMs: 30000,
    auditAction: 'service.control.scheduler_run',
  }, ctxOf(req)),
)

module.exports = wrapAll({
  list,
  detail,
  create,
  update,
  remove,
  testConnection,
  listTenants,
  monitorLive,
  getControlSettings,
  updateControlSettings,
  listControlUsers,
  updateControlUserStatus,
  forceLogoutControlUser,
  listControlHouseholds,
  runControlMigrations,
  sendControlBroadcast,
  runControlScheduler,
})
