const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const { pageOf, pageMeta } = require('../../utils/response')
const { encrypt } = require('../../lib/crypto')
const serviceApi = require('../../clients/service-api.client')
const audit = require('../../lib/audit')

const SERVICE_PUBLIC_COLUMNS = [
  'id', 'code', 'name', 'description', 'internal_url', 'db_prefix',
  'default_system_username', 'default_pool_max', 'default_cluster_id',
  'migrate_timeout_ms', 'seed_timeout_ms', 'default_timeout_ms',
  'metadata', 'status', 'is_default', 'created_at', 'created_by', 'updated_at', 'updated_by',
]

const sanitizeService = (row) => {
  if (!row) return null
  const out = publicRow(row)
  out.has_custom_internal_api_key = Boolean(row.internal_api_key_enc)
  out.has_custom_provisioning_key = Boolean(row.provisioning_key_enc)
  delete out.internal_api_key_enc
  delete out.provisioning_key_enc
  return out
}

const findOr404 = async (id, trx = db) => {
  const row = await alive(trx('services')).where({ id }).first()
  if (!row) throw new AppError('SERVICE_NOT_FOUND')
  return row
}

const findByCodeOr404 = async (code, trx = db) => {
  const row = await alive(trx('services')).whereRaw('lower(code) = ?', [String(code).toLowerCase()]).first()
  if (!row) throw new AppError('SERVICE_NOT_FOUND')
  return row
}

const clearDefault = (trx, body, exceptId) => (body.is_default
  ? alive(trx('services')).where({ is_default: true }).whereNot({ id: exceptId || null }).update({ is_default: false })
  : null)

const list = async (query) => {
  const p = pageOf(query)
  const base = alive(db('services as s'), 's')
  if (query.status) base.where('s.status', query.status)
  if (query.search) {
    const s = `%${query.search}%`
    base.where((w) => w.whereILike('s.code', s).orWhereILike('s.name', s))
  }

  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select(
      ...SERVICE_PUBLIC_COLUMNS.map((c) => `s.${c}`),
      db.raw('(s.internal_api_key_enc IS NOT NULL) as has_custom_internal_api_key'),
      db.raw('(s.provisioning_key_enc IS NOT NULL) as has_custom_provisioning_key'),
      db.raw('(SELECT count(*)::int FROM tenant_db_configs t WHERE t.service_id = s.id AND t.is_deleted = false) as tenant_count'),
    )
    .orderBy('s.created_at', query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)

  return { rows, meta: pageMeta(p, Number(count)) }
}

const detail = async (id) => {
  const row = await findOr404(id)
  const [tenantStats, plansCount] = await Promise.all([
    alive(db('tenant_db_configs'))
      .where({ service_id: id })
      .groupBy('status')
      .select('status')
      .count({ count: '*' }),
    alive(db('plans')).where({ service_id: id }).count({ count: '*' }).first(),
  ])
  const byStatus = tenantStats.reduce((acc, r) => ({ ...acc, [r.status]: Number(r.count) }), {})
  const totalTenants = Object.values(byStatus).reduce((a, b) => a + b, 0)
  return {
    ...sanitizeService(row),
    tenant_count: totalTenants,
    tenants_by_status: byStatus,
    plan_count: Number(plansCount?.count || 0),
  }
}

const create = async (body, ctx) => {
  const code = body.code.toLowerCase()
  const dbPrefix = (body.db_prefix || code.replace(/[^a-z0-9_]/g, '_')).toLowerCase()

  if (await alive(db('services')).whereRaw('lower(code) = ?', [code]).first('id')) {
    throw new AppError('SERVICE_CODE_TAKEN')
  }
  if (await alive(db('services')).whereRaw('lower(db_prefix) = ?', [dbPrefix]).first('id')) {
    throw new AppError('SERVICE_DB_PREFIX_TAKEN')
  }
  if (body.default_cluster_id) {
    const cluster = await alive(db('db_clusters')).where({ id: body.default_cluster_id }).first('id')
    if (!cluster) throw new AppError('VALIDATION_ERROR', { details: [{ field: 'default_cluster_id', message: 'Cluster tidak ditemukan' }] })
  }

  const [row] = await db.transaction(async (trx) => {
    await clearDefault(trx, body)
    return trx('services').insert(stamp.create({
      code,
      name: body.name,
      description: body.description || null,
      internal_url: body.internal_url.replace(/\/+$/, ''),
      db_prefix: dbPrefix,
      internal_api_key_enc: body.internal_api_key ? encrypt(body.internal_api_key) : null,
      provisioning_key_enc: body.provisioning_key ? encrypt(body.provisioning_key) : null,
      default_system_username: body.default_system_username,
      default_pool_max: body.default_pool_max,
      default_cluster_id: body.default_cluster_id || null,
      migrate_timeout_ms: body.migrate_timeout_ms,
      seed_timeout_ms: body.seed_timeout_ms,
      default_timeout_ms: body.default_timeout_ms,
      metadata: JSON.stringify(body.metadata || {}),
      status: body.status,
      is_default: body.is_default,
    }, ctx.actorId)).returning('*')
  })

  await audit.fromRequest(ctx, 'service.create', { type: 'service', id: row.id }, { after: sanitizeService(row) })
  return sanitizeService(row)
}

const update = async (id, body, ctx) => {
  const before = await findOr404(id)
  if (body.default_cluster_id) {
    const cluster = await alive(db('db_clusters')).where({ id: body.default_cluster_id }).first('id')
    if (!cluster) throw new AppError('VALIDATION_ERROR', { details: [{ field: 'default_cluster_id', message: 'Cluster tidak ditemukan' }] })
  }

  const data = { ...body }
  if (data.internal_url) data.internal_url = data.internal_url.replace(/\/+$/, '')
  if (data.metadata !== undefined) data.metadata = JSON.stringify(data.metadata)
  if ('internal_api_key' in data) {
    data.internal_api_key_enc = data.internal_api_key ? encrypt(data.internal_api_key) : null
    delete data.internal_api_key
  }
  if ('provisioning_key' in data) {
    data.provisioning_key_enc = data.provisioning_key ? encrypt(data.provisioning_key) : null
    delete data.provisioning_key
  }

  const [row] = await db.transaction(async (trx) => {
    await clearDefault(trx, body, id)
    return trx('services').where({ id }).update(stamp.update(data, ctx.actorId)).returning('*')
  })

  await audit.fromRequest(ctx, 'service.update', { type: 'service', id }, {
    before: sanitizeService(before), after: sanitizeService(row),
  })
  return sanitizeService(row)
}

const remove = async (id, ctx) => {
  const before = await findOr404(id)
  const inUse = await alive(db('tenant_db_configs')).where({ service_id: id }).first('id')
  if (inUse) throw new AppError('SERVICE_IN_USE')
  await db('services').where({ id }).update(stamp.remove(ctx.actorId))
  await audit.fromRequest(ctx, 'service.delete', { type: 'service', id }, { before: sanitizeService(before) })
  return { id, deleted: true }
}

/** Cek konektivitas dan kunci provisioning ke endpoint /internal/migrations/status milik api-kind-saas */
const testConnection = async (id) => {
  const service = await findOr404(id)
  const started = Date.now()
  try {
    const res = await serviceApi.migrationStatus(service)
    return {
      ok: true,
      service_id: service.id,
      service_code: service.code,
      internal_url: service.internal_url,
      latency_ms: Date.now() - started,
      http_status: res.status,
      migrations: res.body?.data ?? res.body,
    }
  } catch (err) {
    return {
      ok: false,
      service_id: service.id,
      service_code: service.code,
      internal_url: service.internal_url,
      latency_ms: Date.now() - started,
      http_status: err.httpStatus || null,
      error: { code: err.code || 'UPSTREAM_ERROR', message: err.message },
    }
  }
}

const listTenants = async (id, query) => {
  await findOr404(id)
  const p = pageOf(query)
  const base = alive(db('tenant_db_configs as t'), 't')
    .join('clients as c', 'c.id', 't.client_id')
    .join('db_clusters as k', 'k.id', 't.cluster_id')
    .where('t.service_id', id)
  if (query.status) base.where('t.status', query.status)

  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select(
      't.id', 't.client_id', 'c.client_code', 'c.name as client_name', 'c.status as client_status',
      't.status', 't.status_reason', 't.db_name', 't.schema_version', 't.pool_max',
      't.provisioned_at', 't.created_at',
      'k.id as cluster_id', 'k.name as cluster_name', 'k.host as cluster_host',
    )
    .orderBy('t.created_at', query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)

  return { rows, meta: pageMeta(p, Number(count)) }
}

const proxyServiceEndpoint = async (id, {
  method = 'GET',
  path,
  query,
  body,
  timeoutMs = 20000,
  auditAction = null,
}, ctx = null) => {
  const service = await findOr404(id)
  const started = Date.now()
  try {
    const res = await serviceApi.proxy(service, method, path, {
      query,
      body,
      timeoutMs,
      requestId: ctx?.requestId,
      actorEmail: ctx?.actorEmail || ctx?.user?.email,
    })
    if (auditAction && ctx) {
      await audit.fromRequest(ctx, auditAction, { type: 'service', id: service.id }, {
        service_code: service.code,
        path,
        payload: body,
      }).catch(() => undefined)
    }
    const payload = res.body?.data ?? res.body
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      return { ...payload, _proxy_latency_ms: Date.now() - started }
    }
    return payload
  } catch (err) {
    throw new AppError('BAD_GATEWAY', {
      statusCode: err.httpStatus && err.httpStatus >= 400 && err.httpStatus < 500 ? err.httpStatus : 502,
      message: `${service.name}: ${err.message}`,
      details: err.detail || undefined,
    })
  }
}

module.exports = {
  list,
  detail,
  create,
  update,
  remove,
  testConnection,
  listTenants,
  proxyServiceEndpoint,
  findOr404,
  findByCodeOr404,
  sanitizeService,
}
