/**
 * Registry untuk banyak service api-kind-saas (HRIS, POS, Inventory, Logistics, dll.).
 */
const router = require('express').Router()
const { authenticate, canWrite, superadminOnly } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

router.use(authenticate)

router.get('/', validate({ query: schema.list }), controller.list)
router.get('/:id', validate({ params: schema.idParam }), controller.detail)
router.get('/:id/tenants', validate({ params: schema.idParam, query: schema.tenantsList }), controller.listTenants)

router.post('/', superadminOnly, validate({ body: schema.create }), controller.create)
router.patch('/:id', superadminOnly, validate({ params: schema.idParam, body: schema.update }), controller.update)
router.delete('/:id', superadminOnly, validate({ params: schema.idParam }), controller.remove)
router.post('/:id/test-connection', canWrite, validate({ params: schema.idParam }), controller.testConnection)

// Live Monitoring & Full Control proxy ke endpoint /internal service terdaftar
router.get('/:id/monitor/live', validate({ params: schema.idParam }), controller.monitorLive)
router.get('/:id/control/settings', validate({ params: schema.idParam }), controller.getControlSettings)
router.patch('/:id/control/settings', canWrite, validate({ params: schema.idParam }), controller.updateControlSettings)
router.get('/:id/control/users', validate({ params: schema.idParam }), controller.listControlUsers)
router.patch('/:id/control/users/:userId/status', canWrite, validate({ params: schema.userIdParam }), controller.updateControlUserStatus)
router.post('/:id/control/users/:userId/force-logout', canWrite, validate({ params: schema.userIdParam }), controller.forceLogoutControlUser)
router.get('/:id/control/households', validate({ params: schema.idParam }), controller.listControlHouseholds)
router.post('/:id/control/migrations/run', canWrite, validate({ params: schema.idParam }), controller.runControlMigrations)
router.post('/:id/control/broadcast', canWrite, validate({ params: schema.idParam }), controller.sendControlBroadcast)
router.post('/:id/control/scheduler/run', canWrite, validate({ params: schema.idParam }), controller.runControlScheduler)

module.exports = router
