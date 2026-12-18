/**
 * Uptime & Server Health Monitoring + Automated WAHA Alerts.
 */
const router = require('express').Router()
const { authenticate, canWrite } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

router.use(authenticate)

router.get('/', controller.list)
router.get('/incidents', validate({ query: schema.incidentsQuery }), controller.incidents)
router.post('/check-now', canWrite, controller.checkAll)
router.post('/', canWrite, validate({ body: schema.create }), controller.create)
router.post('/:id/check', canWrite, validate({ params: schema.idParam }), controller.checkOne)
router.patch('/:id', canWrite, validate({ params: schema.idParam, body: schema.update }), controller.update)
router.delete('/:id', canWrite, validate({ params: schema.idParam }), controller.remove)

module.exports = router
