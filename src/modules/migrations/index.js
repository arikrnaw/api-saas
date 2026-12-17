const router = require('express').Router()
const { authenticate, canWrite } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

router.use(authenticate)

router.get('/status', validate({ query: schema.statusQuery }), controller.status)
router.post('/rollout', canWrite, validate({ body: schema.rollout }), controller.rollout)
router.post('/rollouts', validate({ body: schema.list }), controller.listRollouts)
router.get('/rollouts/:id', validate({ params: schema.idParam }), controller.rolloutDetail)
router.post('/rollouts/:id/retry-failed', canWrite, validate({ params: schema.idParam }), controller.retryFailed)

module.exports = router
