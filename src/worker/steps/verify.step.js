const serviceApi = require('../../clients/service-api.client')
const { permanent } = require('../../lib/errors')
const { unwrap } = require('./run-migrations.step')

/** Step 6: GET {service.internal_url}/tenants/:id/verify (read-only) */
module.exports = {
  name: 'verify',
  executor: 'kind-service',

  run: async (ctx) => {
    const res = await serviceApi.verify(ctx.service, ctx.client.id, ctx.httpOptions('verify'))
    const data = unwrap(res.body) || {}
    if (data.ok !== true) {
      throw permanent('Verifikasi tenant gagal', {
        code: 'VERIFY_FAILED', httpStatus: res.status, responseBody: res.body, detail: data.checks,
      })
    }
    return { message: 'Verifikasi OK', http_status: res.status, response_body: res.body }
  },
}
