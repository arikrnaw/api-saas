const {
  ok, accepted, wrapAll, pageMeta,
} = require('../../utils/response')
const service = require('./service')

const ctxOf = (req) => ({
  actorId: req.admin?.id,
  actorEmail: req.admin?.email,
  ip: req.ip,
  userAgent: req.get('user-agent'),
  requestId: req.id,
})

module.exports = wrapAll({
  getConfig: async (req, res) => ok(res, await service.getConfig(req)),

  updateConfig: async (req, res) => ok(
    res,
    await service.updateConfig(req.valid.body, ctxOf(req), req),
  ),

  getGoogleAuthUrl: async (req, res) => ok(
    res,
    await service.getGoogleAuthUrl({ returnTo: req.query.return_to }, ctxOf(req), req),
  ),

  googleCallback: async (req, res) => {
    const result = await service.handleGoogleCallback({
      code: req.query.code,
      state: req.query.state,
      error: req.query.error,
    })
    if (result.redirectUrl) {
      return res.redirect(302, result.redirectUrl)
    }
    return ok(res, result)
  },

  disconnectGoogle: async (req, res) => ok(
    res,
    await service.disconnectGoogle(ctxOf(req), req),
  ),

  triggerRun: async (req, res) => accepted(
    res,
    await service.triggerBackup({
      database: req.valid?.body?.database || undefined,
      triggerType: 'manual',
      asyncMode: true,
    }, ctxOf(req)),
  ),

  listRuns: async (req, res) => {
    const result = await service.listRuns(req.valid.query)
    return ok(res, result.items, {
      meta: pageMeta({ page: result.page, limit: result.limit }, result.total),
    })
  },

  deleteRun: async (req, res) => ok(
    res,
    await service.deleteRun(
      req.valid.params.id,
      { deleteFromDrive: Boolean(req.valid?.query?.delete_from_drive) },
      ctxOf(req),
    ),
  ),

  testWhatsapp: async (req, res) => ok(
    res,
    await service.testWhatsappNotification(ctxOf(req)),
  ),
})
