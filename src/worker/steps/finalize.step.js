const db = require('../../database')
const { stamp } = require('../../database')
const cache = require('../../lib/cache')

/** Step 7: tenant_db_configs active, simpan schema_version & provisioned_at, hapus cache */
module.exports = {
  name: 'finalize',
  executor: 'saas-worker',

  run: async (ctx) => {
    const data = { status: 'active', status_reason: null, provisioned_at: db.fn.now() }
    if (ctx.state.schemaVersion) data.schema_version = ctx.state.schemaVersion
    await db('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update(data))
    await cache.invalidateTenant({
      service_id: ctx.service.id,
      service_code: ctx.service.code,
      client_id: ctx.client.id,
      client_code: ctx.client.client_code,
    }, 'provisioned')
    return { message: `Tenant ${ctx.service.code}:${ctx.client.client_code} active` }
  },

  compensate: async (ctx) => {
    await db('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update({ status: 'provisioning_failed' }))
    return { message: 'tenant_db_configs.status = provisioning_failed' }
  },
}
