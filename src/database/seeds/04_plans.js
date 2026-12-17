/**
 * Plan bawaan untuk service default (`starter`).
 * Aman dijalankan ulang: tidak menimpa plan yang sudah ada.
 */
const PLANS = [
  {
    code: 'default',
    name: 'Default',
    max_users: null,
    limits: {},
    features: { api_access: true, reports: true, audit_logs: true },
    price_monthly: 0,
    is_default: true,
  },
  {
    code: 'basic',
    name: 'Basic',
    max_users: 10,
    limits: { max_items: 1000 },
    features: { api_access: false, reports: false, audit_logs: true },
    price_monthly: 0,
  },
  {
    code: 'pro',
    name: 'Pro',
    max_users: 50,
    limits: { max_items: 10000 },
    features: { api_access: true, reports: true, audit_logs: true },
    price_monthly: 0,
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    max_users: null,
    limits: {},
    features: {
      api_access: true, reports: true, audit_logs: true, sso: true,
    },
    price_monthly: 0,
  },
]

exports.seed = async (knex) => {
  const serviceCode = (process.env.SEED_SERVICE_CODE || 'starter').toLowerCase()
  const service = await knex('services').whereRaw('lower(code) = ?', [serviceCode]).where({ is_deleted: false }).first('id')
  if (!service) {
    console.log(`[seed] service ${serviceCode} belum ada, skip seed plans`)
    return
  }

  // eslint-disable-next-line no-restricted-syntax
  for (const plan of PLANS) {
    // eslint-disable-next-line no-await-in-loop
    const exists = await knex('plans').where({ service_id: service.id, code: plan.code, is_deleted: false }).first()
    if (!exists) {
      // eslint-disable-next-line no-await-in-loop
      const hasDefault = plan.is_default && await knex('plans').where({ service_id: service.id, is_default: true, is_deleted: false }).first('id')
      // eslint-disable-next-line no-await-in-loop
      await knex('plans').insert({
        ...plan,
        service_id: service.id,
        is_default: Boolean(plan.is_default && !hasDefault),
        limits: JSON.stringify(plan.limits),
        features: JSON.stringify(plan.features),
      })
      console.log(`[seed] plan ${serviceCode}:${plan.code} dibuat`)
    }
  }
}
