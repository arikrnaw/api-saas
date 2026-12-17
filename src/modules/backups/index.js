/**
 * Automated Weekly PostgreSQL Backup & Google Drive integration.
 */
const router = require('express').Router()
const { authenticate, canWrite } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

// OAuth callback dari Google (diverifikasi via signed JWT state)
router.get('/google/callback', controller.googleCallback)

router.use(authenticate)

router.get('/config', controller.getConfig)
router.patch('/config', canWrite, validate({ body: schema.updateConfig }), controller.updateConfig)

router.get('/google/auth-url', canWrite, controller.getGoogleAuthUrl)
router.post('/google/disconnect', canWrite, controller.disconnectGoogle)
router.post('/whatsapp/test', canWrite, controller.testWhatsapp)

router.post('/run', canWrite, validate({ body: schema.triggerRun }), controller.triggerRun)
router.get('/runs', validate({ query: schema.listRuns }), controller.listRuns)
router.delete(
  '/runs/:id',
  canWrite,
  validate({ params: schema.idParam, query: schema.deleteRunQuery }),
  controller.deleteRun,
)

module.exports = router
