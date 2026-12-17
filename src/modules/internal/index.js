/**
 * Endpoint internal untuk semua instance api-kind-saas (tidak diekspos ke publik).
 * Auth: header X-Internal-Key (INTERNAL_API_KEY / INTERNAL_PROVISIONING_KEY).
 *
 * Route multi-service (direkomendasikan):
 *   GET /internal/services/:service_code/tenants/by-id/:client_id/resolve?scope=default|provisioning
 *   GET /internal/services/:service_code/tenants/:client_code/resolve
 *
 * Route fallback (memakai header X-Service-Code / query ?service_code= atau service default):
 *   GET /internal/tenants/by-id/:client_id/resolve?scope=default|provisioning
 *   GET /internal/tenants/:client_code/resolve
 */
const router = require('express').Router()
const { internalKey } = require('../../middlewares/internal-key')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

router.use(internalKey)

router.get(
  '/services/:service_code/tenants/by-id/:client_id/resolve',
  validate({ params: schema.byId, query: schema.resolveQuery }),
  controller.resolveById,
)
router.get(
  '/services/:service_code/tenants/:client_code/resolve',
  validate({ params: schema.byCode, query: schema.resolveQuery }),
  controller.resolveByCode,
)

// Fallback routes (backward-compatible)
router.get('/tenants/by-id/:client_id/resolve', validate({ params: schema.byId, query: schema.resolveQuery }), controller.resolveById)
router.get('/tenants/:client_code/resolve', validate({ params: schema.byCode, query: schema.resolveQuery }), controller.resolveByCode)

module.exports = router
