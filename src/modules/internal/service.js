/**
 * Resolve tenant untuk semua instance api-kind-saas (multi-service).
 *
 * scope=default      : hanya tenant + service + client active, return role app, di-cache Redis 10 menit
 * scope=provisioning : boleh status provisioning/migrating, return role owner + system user, TIDAK di-cache
 */
const db = require('../../database')
const { alive } = require('../../database')
const { AppError } = require('../../utils/errors')
const { decrypt } = require('../../lib/crypto')
const { safeEqual } = require('../../middlewares/internal-key')
const cache = require('../../lib/cache')

const CURRENT_SUBSCRIPTION = ['trial', 'active', 'past_due']
const PROVISIONING_STATUSES = ['provisioning', 'provisioning_failed', 'active', 'suspended', 'migrating']

const resolveServiceRow = async (serviceCode) => {
  const q = alive(db('services'))
  const svc = serviceCode
    ? await q.whereRaw('lower(code) = ?', [String(serviceCode).toLowerCase()]).first()
    : await q.where({ is_default: true }).first()
  if (!svc) throw new AppError('SERVICE_NOT_FOUND')
  return svc
}

/** Verifikasi kunci khusus service (jika dikonfigurasi pada record service) */
const verifyServiceKey = (service, rawKey, globalScope, requiredScope) => {
  if (requiredScope === 'provisioning') {
    if (service.provisioning_key_enc) {
      if (!safeEqual(rawKey, decrypt(service.provisioning_key_enc))) throw new AppError('FORBIDDEN')
      return
    }
    if (globalScope !== 'provisioning') throw new AppError('FORBIDDEN')
    return
  }

  // scope=default: terima kunci khusus service (api atau provisioning) atau kunci global
  if (service.internal_api_key_enc || service.provisioning_key_enc) {
    const okApi = service.internal_api_key_enc && safeEqual(rawKey, decrypt(service.internal_api_key_enc))
    const okProv = service.provisioning_key_enc && safeEqual(rawKey, decrypt(service.provisioning_key_enc))
    if (!okApi && !okProv && !globalScope) throw new AppError('INVALID_INTERNAL_KEY')
  }
}

const loadTenant = async (service, { code, id }) => {
  const q = alive(db('clients as c'), 'c')
    .join('tenant_db_configs as t', function joinConfig() {
      this.on('t.client_id', 'c.id')
        .andOn('t.service_id', db.raw('?', [service.id]))
        .andOn('t.is_deleted', db.raw('false'))
    })
    .join('db_clusters as k', 'k.id', 't.cluster_id')
    .select(
      'c.id as client_id',
      'c.client_code',
      'c.name',
      'c.status as client_status',
      'c.settings as client_settings',
      't.*',
      'k.host',
      'k.port',
      'k.pooler_host',
      'k.pooler_port',
    )
  if (code) q.where('c.client_code', code)
  else q.where('c.id', id)
  const row = await q.first()
  if (!row) return null

  const sub = await alive(db('subscriptions as s'), 's')
    .join('plans as p', 'p.id', 's.plan_id')
    .where({ 's.client_id': row.client_id, 's.service_id': service.id })
    .whereIn('s.status', CURRENT_SUBSCRIPTION)
    .first('s.status', 's.end_date', 's.trial_end_date', 'p.code as plan_code', 'p.features', 'p.max_users', 'p.limits')
  return { row, sub, service }
}

const toDefault = ({ row, sub, service }) => ({
  service_id: service.id,
  service_code: service.code,
  client_id: row.client_id,
  client_code: row.client_code,
  name: row.name,
  status: row.client_status === 'active' ? row.status : row.client_status,
  settings: { ...(row.client_settings || {}), ...(row.settings || {}) },
  subscription: sub ? {
    status: sub.status, plan_code: sub.plan_code, end_date: sub.end_date, trial_end_date: sub.trial_end_date,
  } : null,
  features: sub?.features || {},
  limits: sub ? { max_users: sub.max_users, ...(sub.limits || {}) } : {},
  db: {
    host: row.pooler_host || row.host,
    port: row.pooler_port || row.port,
    database: row.db_name,
    username: row.db_app_username,
    password_enc: row.db_app_password_enc,
    key_version: row.encryption_key_version,
    pool_max: row.pool_max,
  },
  schema_version: row.schema_version,
})

const toProvisioning = (data) => ({
  ...toDefault(data),
  db_owner: {
    host: data.row.host,
    port: data.row.port,
    database: data.row.db_name,
    username: data.row.db_owner_username,
    password_enc: data.row.db_owner_password_enc,
    key_version: data.row.encryption_key_version,
  },
  system_user: {
    username: data.row.system_user_username,
    password_enc: data.row.system_user_password_enc,
    key_version: data.row.encryption_key_version,
  },
})

const resolve = async (serviceCode, key, scope, { internalScope, rawKey }) => {
  const service = await resolveServiceRow(serviceCode)
  verifyServiceKey(service, rawKey, internalScope, scope)

  if (scope === 'provisioning') {
    const data = await loadTenant(service, key)
    if (!data || !PROVISIONING_STATUSES.includes(data.row.status) || data.row.dropped_at) {
      throw new AppError('TENANT_NOT_ACTIVE')
    }
    return { tenant: toProvisioning(data), cache: 'bypass' }
  }

  if (service.status === 'maintenance') throw new AppError('TENANT_MAINTENANCE')
  if (service.status !== 'active') throw new AppError('TENANT_NOT_ACTIVE')

  const cached = await cache.getTenant({ serviceCode: service.code, ...key })
  if (cached) return { tenant: cached, cache: 'hit' }

  const data = await loadTenant(service, key)
  if (data && data.row.status === 'migrating') throw new AppError('TENANT_MAINTENANCE')
  if (!data || data.row.client_status !== 'active' || data.row.status !== 'active') {
    throw new AppError('TENANT_NOT_ACTIVE')
  }
  const tenant = toDefault(data)
  await cache.setTenant(tenant)
  return { tenant, cache: 'miss' }
}

module.exports = { resolve }
