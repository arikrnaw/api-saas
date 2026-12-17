/**
 * Definisi tipe job: kebijakan rollback + hook saat gagal (per tenant_db_config).
 */
const config = require('../../config')
const db = require('../../database')
const { stamp } = require('../../database')
const { bumpRollout } = require('../steps/maintenance.steps')

const setTenantReason = (ctx, data) => db('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update(data))

module.exports = {
  provision: {
    rollback: () => config.worker.rollbackOnFailure,
    onFailure: (ctx, err) => setTenantReason(ctx, {
      status: 'provisioning_failed', status_reason: `${ctx.failedStep}: ${err.message}`.slice(0, 2000),
    }),
  },
  migrate: {
    rollback: () => false,
    onFailure: (ctx) => db.transaction((trx) => bumpRollout(trx, ctx.job.rollout_id, 'failed_count')),
  },
  cleanup: {
    rollback: () => false,
    onFailure: (ctx, err) => setTenantReason(ctx, { status_reason: `cleanup gagal: ${err.message}`.slice(0, 2000) }),
  },
  deprovision: {
    rollback: () => false,
    onFailure: (ctx, err) => setTenantReason(ctx, { status_reason: `deprovision gagal di ${ctx.failedStep}: ${err.message}`.slice(0, 2000) }),
  },
  move_tenant: {
    rollback: () => true,
    onFailure: (ctx, err) => setTenantReason(ctx, { status_reason: `pindah server gagal di ${ctx.failedStep}: ${err.message}`.slice(0, 2000) }),
  },
  repair_permissions: {
    rollback: () => false,
    onFailure: async () => {},
  },
  rotate_password: {
    rollback: () => false,
    onFailure: async () => {},
  },
  reset_system_user: {
    rollback: () => false,
    onFailure: async (ctx) => {
      if (ctx.state.previousSystemUserEnc) {
        await db('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update({
          system_user_password_enc: ctx.state.previousSystemUserEnc,
        }))
      }
    },
  },
}
