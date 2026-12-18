const { ok, wrapAll } = require('../../utils/response')
const service = require('./service')

module.exports = wrapAll({
  webhook: async (req, res) => {
    const key = req.get('x-deploy-key') || req.get('x-internal-key') || ''
    return ok(res, await service.recordWebhook(req.valid.body, key))
  },

  list: async (req, res) => ok(res, await service.listDeployments(req.valid.query)),
})
