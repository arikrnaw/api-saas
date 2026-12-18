const { ok, created, wrapAll } = require('../../utils/response')
const service = require('./service')

module.exports = wrapAll({
  list: async (req, res) => ok(res, await service.listMonitors()),
  create: async (req, res) => created(res, await service.createMonitor(req.valid.body)),
  update: async (req, res) => ok(res, await service.updateMonitor(req.valid.params.id, req.valid.body)),
  remove: async (req, res) => ok(res, await service.deleteMonitor(req.valid.params.id)),
  checkAll: async (req, res) => ok(res, await service.runAllChecks()),
  checkOne: async (req, res) => ok(res, await service.runSingleCheck(req.valid.params.id)),
  incidents: async (req, res) => ok(res, await service.listIncidents(req.valid.query)),
})
