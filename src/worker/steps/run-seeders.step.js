const serviceApi = require('../../clients/service-api.client')
const { unwrap } = require('./run-migrations.step')

/** Step 5: POST {service.internal_url}/tenants/:id/seed */
module.exports = {
  name: 'run_seeders',
  executor: 'kind-service',

  run: async (ctx) => {
    const res = await serviceApi.seed(ctx.service, ctx.client.id, ctx.httpOptions('run_seeders'))
    const data = unwrap(res.body) || {}
    return {
      message: `Seeder: ${Array.isArray(data.seeded) ? data.seeded.join(', ') : 'ok'}`,
      http_status: res.status,
      response_body: res.body,
    }
  },
}
