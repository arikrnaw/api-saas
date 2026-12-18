/**
 * Deployment status webhook (GitHub Actions) & live deploy history.
 */
const router = require('express').Router()
const { authenticate } = require('../../middlewares/auth')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

// Webhook dipanggil GitHub Actions (autentikasi via X-Deploy-Key / X-Internal-Key)
router.post('/webhook', validate({ body: schema.webhook }), controller.webhook)

router.use(authenticate)
router.get('/', validate({ query: schema.list }), controller.list)

module.exports = router
