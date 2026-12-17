const router = require('express').Router()
const { authenticate, canWrite, superadminOnly } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')
const subscriptions = require('../subscriptions')

router.use(authenticate)

// ===== Client (Organization / Tenant) =====
router.post('/list', validate({ body: schema.list }), controller.list)
router.post('/', canWrite, validate({ body: schema.create }), controller.create)
router.get('/:id', validate({ params: schema.idParam }), controller.detail)
router.patch('/:id', canWrite, validate({ params: schema.idParam, body: schema.update }), controller.update)
router.patch('/:id/status', canWrite, validate({ params: schema.idParam, body: schema.updateStatus }), controller.updateStatus)
router.post('/:id/jobs', validate({ params: schema.idParam, body: schema.jobs }), controller.jobs)
router.post('/:id/audit-logs', validate({ params: schema.idParam, body: schema.auditLogs }), controller.auditLogs)

// ===== Multi-Service & Multi-DB per Client =====
router.get('/:id/services', validate({ params: schema.idParam }), controller.listServices)
router.post('/:id/services', canWrite, validate({ params: schema.idParam, body: schema.attachService }), controller.attachService)
router.get('/:id/services/:service_id', validate({ params: schema.clientServiceParams }), controller.dbConfig)
router.patch(
  '/:id/services/:service_id/status',
  canWrite,
  validate({ params: schema.clientServiceParams, body: schema.updateStatus }),
  controller.updateServiceStatus,
)
router.post(
  '/:id/services/:service_id/deprovision',
  canWrite,
  validate({ params: schema.clientServiceParams, body: schema.deprovision }),
  controller.deprovisionService,
)
router.post(
  '/:id/services/:service_id/rotate-db-password',
  canWrite,
  validate({ params: schema.clientServiceParams }),
  controller.rotateDbPassword,
)
router.post(
  '/:id/services/:service_id/move',
  superadminOnly,
  validate({ params: schema.clientServiceParams, body: schema.moveTenant }),
  controller.moveTenant,
)
router.post(
  '/:id/services/:service_id/repair-permissions',
  canWrite,
  validate({ params: schema.clientServiceParams }),
  controller.repairPermissions,
)
router.post(
  '/:id/services/:service_id/reveal-system-user',
  superadminOnly,
  validate({ params: schema.clientServiceParams }),
  controller.revealSystemUser,
)
router.post(
  '/:id/services/:service_id/reset-system-user',
  canWrite,
  validate({ params: schema.clientServiceParams }),
  controller.resetSystemUser,
)

// /api/v1/clients/:id/subscriptions -> modul subscriptions
router.use('/:id/subscriptions', subscriptions.clientRouter)

module.exports = router
