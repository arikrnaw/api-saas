const { ok, wrapAll } = require('../../utils/response')
const service = require('./service')

const send = (res, { tenant, cache }) => {
  if (cache === 'bypass') res.setHeader('Cache-Control', 'no-store')
  return ok(res, tenant, { meta: { cache } })
}

const serviceCodeOf = (req) => (
  req.valid.params.service_code
  || req.valid.query.service_code
  || (req.headers['x-service-code'] ? String(req.headers['x-service-code']).trim().toLowerCase() : null)
)

const resolveByCode = async (req, res) => send(res, await service.resolve(
  serviceCodeOf(req),
  { code: req.valid.params.client_code },
  req.valid.query.scope,
  { internalScope: req.internalScope, rawKey: req.headers['x-internal-key'] },
))

const resolveById = async (req, res) => send(res, await service.resolve(
  serviceCodeOf(req),
  { id: req.valid.params.client_id },
  req.valid.query.scope,
  { internalScope: req.internalScope, rawKey: req.headers['x-internal-key'] },
))

module.exports = wrapAll({ resolveByCode, resolveById })
