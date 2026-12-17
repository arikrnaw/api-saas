const config = require('../../config')
const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const { pageOf, pageMeta } = require('../../utils/response')
const { encrypt, decrypt, randomPassword } = require('../../lib/crypto')
const { createJob } = require('../../lib/jobs')
const audit = require('../../lib/audit')
const cache = require('../../lib/cache')

const CURRENT_SUBSCRIPTION = ['trial', 'active', 'past_due']
const CLIENT_COLUMNS = [
  'id', 'client_code', 'name', 'legal_name', 'email', 'phone', 'address', 'tax_id',
  'status', 'status_reason', 'settings', 'created_at', 'created_by', 'updated_at', 'updated_by',
]
const DB_CONFIG_PUBLIC = [
  'id', 'client_id', 'service_id', 'cluster_id', 'status', 'status_reason', 'db_name',
  'db_owner_username', 'db_app_username', 'encryption_key_version', 'system_user_username',
  'schema_version', 'pool_max', 'settings', 'password_rotated_at', 'provisioned_at', 'dropped_at',
  'created_at', 'created_by', 'updated_at', 'updated_by',
]

/**
 * Nama DB & role Postgres dari (db_prefix, client_code).
 * Dijamin <= 63 karakter (batas identifier PostgreSQL) termasuk suffix `_owner`.
 */
const dbNamesFor = (dbPrefix, clientCode) => {
  const cleanPrefix = String(dbPrefix || 'app').toLowerCase().replace(/[^a-z0-9_]/g, '_')
  const cleanCode = String(clientCode).toLowerCase().replace(/-/g, '_')
  const base = `${cleanPrefix}_${cleanCode}`.slice(0, 57) // sisakan 6 char untuk _owner
  return { db_name: base, db_owner_username: `${base}_owner`, db_app_username: `${base}_app` }
}

const findClient = async (id, trx = db) => {
  const row = await alive(trx('clients')).where({ id }).first(CLIENT_COLUMNS)
  if (!row) throw new AppError('CLIENT_NOT_FOUND')
  return row
}

const resolveService = async (trx, { service_id: serviceId, service_code: serviceCode } = {}) => {
  const q = alive(trx('services'))
  let svc
  if (serviceId) svc = await q.where({ id: serviceId }).first()
  else if (serviceCode) svc = await q.whereRaw('lower(code) = ?', [serviceCode.toLowerCase()]).first()
  else svc = await q.where({ is_default: true }).first()
  if (!svc) throw new AppError('SERVICE_NOT_FOUND')
  if (svc.status !== 'active') throw new AppError('SERVICE_NOT_AVAILABLE', { details: { service_code: svc.code, status: svc.status } })
  return svc
}

const pickCluster = async (trx, clusterId, serviceDefaultClusterId) => {
  const available = () => alive(trx('db_clusters'))
    .where({ status: 'active' })
    .whereRaw('tenant_count < max_tenants')
    .forUpdate()
  if (clusterId) {
    const row = await available().where({ id: clusterId }).first()
    if (!row) throw new AppError('CLUSTER_NOT_AVAILABLE', { details: { cluster_id: clusterId } })
    return row
  }
  if (serviceDefaultClusterId) {
    const row = await available().where({ id: serviceDefaultClusterId }).first()
    if (row) return row
  }
  const row = await available().where({ is_default: true }).first()
    || await available().orderBy('tenant_count').orderBy('created_at').first()
  if (!row) throw new AppError('NO_CLUSTER_AVAILABLE')
  return row
}

const pickPlan = async (trx, serviceId, planCode) => {
  const q = alive(trx('plans')).where({ service_id: serviceId, is_active: true })
  const plan = await (planCode ? q.where({ code: planCode }) : q.where({ is_default: true })).first()
  if (!plan) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{
        field: 'plan_code',
        message: planCode ? 'Plan tidak ditemukan / tidak aktif pada service ini' : 'plan_code wajib diisi (tidak ada plan default yang aktif pada service ini)',
      }],
    })
  }
  return plan
}

/** Pasang 1 service + subscription + tenant_db_config + provisioning job dalam transaksi yang sama */
const provisionServiceInTx = async (trx, client, item, ctx) => {
  const actor = ctx.actorId
  const service = await resolveService(trx, item)
  const existing = await alive(trx('tenant_db_configs'))
    .where({ client_id: client.id, service_id: service.id })
    .first('id')
  if (existing) {
    throw new AppError('TENANT_SERVICE_EXISTS', { details: { client_code: client.client_code, service_code: service.code } })
  }

  const plan = await pickPlan(trx, service.id, item.plan_code)
  const defaults = dbNamesFor(service.db_prefix, client.client_code)
  const names = {
    db_name: item.db_name || defaults.db_name,
    db_owner_username: item.db_owner_username || defaults.db_owner_username,
    db_app_username: item.db_app_username || defaults.db_app_username,
  }
  const taken = await alive(trx('tenant_db_configs'))
    .where((w) => w
      .where({ db_name: names.db_name })
      .orWhere({ db_owner_username: names.db_owner_username })
      .orWhere({ db_app_username: names.db_app_username }))
    .first('db_name', 'db_owner_username', 'db_app_username')
  if (taken) {
    throw new AppError('CONFLICT', {
      message: 'Nama database atau role PostgreSQL sudah dipakai tenant lain.',
      details: names,
    })
  }

  const cluster = await pickCluster(trx, item.cluster_id, service.default_cluster_id)

  const sub = item.subscription || {}
  const permanent = plan.is_default && !sub.status
  const [subscription] = await trx('subscriptions').insert(stamp.create({
    client_id: client.id,
    service_id: service.id,
    plan_id: plan.id,
    status: sub.status || (permanent ? 'active' : 'trial'),
    start_date: sub.start_date || new Date(),
    end_date: sub.end_date || null,
    trial_end_date: sub.trial_end_date || null,
    auto_renew: sub.auto_renew ?? true,
    notes: sub.notes || null,
  }, actor)).returning(['id', 'status', 'start_date', 'end_date', 'trial_end_date'])

  const [tenantConfig] = await trx('tenant_db_configs').insert(stamp.create({
    client_id: client.id,
    service_id: service.id,
    cluster_id: cluster.id,
    status: 'provisioning',
    ...names,
    db_owner_password_enc: encrypt(item.db_owner_password || randomPassword()),
    db_app_password_enc: encrypt(item.db_app_password || randomPassword()),
    encryption_key_version: config.tenantDb.encKeyVersion,
    system_user_username: item.system_user_username || service.default_system_username || config.tenantDb.defaultSystemUser,
    system_user_password_enc: encrypt(item.system_user_password || randomPassword(18)),
    pool_max: item.pool_max || service.default_pool_max || config.tenantDb.defaultPoolMax,
    settings: JSON.stringify(item.settings || {}),
  }, actor)).returning(['id', 'db_name', 'status'])

  const job = await createJob(trx, {
    clientId: client.id,
    serviceId: service.id,
    tenantDbConfigId: tenantConfig.id,
    type: 'provision',
    requestedBy: actor,
  })

  const newCount = cluster.tenant_count + 1
  await trx('db_clusters').where({ id: cluster.id }).update(stamp.update({
    tenant_count: newCount,
    status: newCount >= cluster.max_tenants ? 'full' : cluster.status,
  }, actor))

  return {
    service: { id: service.id, code: service.code, name: service.name },
    plan_code: plan.code,
    subscription,
    cluster: { id: cluster.id, name: cluster.name },
    db: { id: tenantConfig.id, db_name: names.db_name, status: tenantConfig.status },
    job_id: job.id,
    job_status: job.status,
  }
}

const list = async (query) => {
  const p = pageOf(query)
  const base = alive(db('clients as c'), 'c')

  if (query.status) base.whereIn('c.status', [].concat(query.status))
  if (query.service_id || query.service_code || query.cluster_id || query.plan_code) {
    base.whereExists(function filterByTenant() {
      this.select(1)
        .from('tenant_db_configs as t')
        .join('services as svc', 'svc.id', 't.service_id')
        .leftJoin('subscriptions as s', function joinSub() {
          this.on('s.client_id', 't.client_id')
            .andOn('s.service_id', 't.service_id')
            .andOn('s.is_deleted', db.raw('false'))
            .andOnIn('s.status', CURRENT_SUBSCRIPTION)
        })
        .leftJoin('plans as pl', 'pl.id', 's.plan_id')
        .whereRaw('t.client_id = c.id')
        .andWhere('t.is_deleted', false)
      if (query.service_id) this.andWhere('t.service_id', query.service_id)
      if (query.service_code) this.andWhereRaw('lower(svc.code) = ?', [query.service_code.toLowerCase()])
      if (query.cluster_id) this.andWhere('t.cluster_id', query.cluster_id)
      if (query.plan_code) this.andWhere('pl.code', query.plan_code)
    })
  }
  if (query.search) {
    const s = `%${query.search}%`
    base.where((w) => w.whereILike('c.client_code', s).orWhereILike('c.name', s).orWhereILike('c.email', s))
  }

  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select(
      ...CLIENT_COLUMNS.map((c) => `c.${c}`),
      db.raw('(SELECT count(*)::int FROM tenant_db_configs t WHERE t.client_id = c.id AND t.is_deleted = false) as service_count'),
    )
    .orderBy(`c.${query.sort || 'created_at'}`, query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)

  return { rows, meta: pageMeta(p, Number(count)) }
}

const create = async (body, ctx) => {
  const actor = ctx.actorId
  return db.transaction(async (trx) => {
    if (await alive(trx('clients')).where({ client_code: body.client_code }).first('id')) {
      throw new AppError('CLIENT_CODE_TAKEN')
    }

    const [client] = await trx('clients').insert(stamp.create({
      client_code: body.client_code,
      name: body.name,
      legal_name: body.legal_name,
      email: body.email,
      phone: body.phone,
      address: body.address,
      tax_id: body.tax_id,
      status: 'active',
      settings: JSON.stringify(body.settings || {}),
    }, actor)).returning(CLIENT_COLUMNS)

    let serviceItems = []
    if (Array.isArray(body.services) && body.services.length) {
      serviceItems = body.services
    } else if (body.service_id || body.service_code || body.provision_default_service !== false) {
      serviceItems = [{
        service_id: body.service_id,
        service_code: body.service_code,
        plan_code: body.plan_code,
        subscription: body.subscription,
        cluster_id: body.cluster_id,
        pool_max: body.pool_max,
        db_name: body.db_name,
        db_owner_username: body.db_owner_username,
        db_owner_password: body.db_owner_password,
        db_app_username: body.db_app_username,
        db_app_password: body.db_app_password,
        system_user_username: body.system_user_username,
        system_user_password: body.system_user_password,
      }]
    }

    const provisioned = []
    // eslint-disable-next-line no-restricted-syntax
    for (const item of serviceItems) {
      // eslint-disable-next-line no-await-in-loop
      provisioned.push(await provisionServiceInTx(trx, client, item, ctx))
    }

    await audit.record({
      actorType: 'admin',
      actorId: actor,
      action: 'client.create',
      targetType: 'client',
      targetId: client.id,
      after: {
        ...client,
        services: provisioned.map((p) => ({ service_code: p.service.code, db_name: p.db.db_name, job_id: p.job_id })),
      },
      ctx,
      trx,
    })

    return { client, services: provisioned }
  })
}

const listClientServices = async (clientId) => {
  await findClient(clientId)
  const rows = await alive(db('tenant_db_configs as t'), 't')
    .join('services as svc', 'svc.id', 't.service_id')
    .join('db_clusters as k', 'k.id', 't.cluster_id')
    .leftJoin('subscriptions as s', function joinSub() {
      this.on('s.client_id', 't.client_id')
        .andOn('s.service_id', 't.service_id')
        .andOn('s.is_deleted', db.raw('false'))
        .andOnIn('s.status', CURRENT_SUBSCRIPTION)
    })
    .leftJoin('plans as p', 'p.id', 's.plan_id')
    .where('t.client_id', clientId)
    .select(
      ...DB_CONFIG_PUBLIC.map((c) => `t.${c}`),
      'svc.code as service_code', 'svc.name as service_name', 'svc.internal_url',
      'k.name as cluster_name', 'k.host as cluster_host', 'k.port as cluster_port',
      's.status as subscription_status', 's.end_date as subscription_end_date',
      'p.code as plan_code', 'p.name as plan_name',
    )
    .orderBy('t.created_at', 'ASC')
  return rows
}

const detail = async (id) => {
  const client = await findClient(id)
  const [services, lastJobs] = await Promise.all([
    listClientServices(id),
    db('provisioning_jobs').where({ client_id: id, is_deleted: false }).orderBy('queued_at', 'desc').limit(10)
      .select('id', 'service_id', 'type', 'status', 'failed_step', 'error_message', 'queued_at', 'finished_at'),
  ])
  return { ...client, services, recent_jobs: lastJobs }
}

const attachService = async (clientId, body, ctx) => db.transaction(async (trx) => {
  const client = await findClient(clientId, trx)
  const result = await provisionServiceInTx(trx, client, body, ctx)
  await audit.record({
    actorType: 'admin',
    actorId: ctx.actorId,
    action: 'client.attach_service',
    targetType: 'client',
    targetId: clientId,
    after: { service_code: result.service.code, db_name: result.db.db_name, job_id: result.job_id },
    ctx,
    trx,
  })
  return { client_id: clientId, client_code: client.client_code, ...result }
})

const getClientServiceRow = async (clientId, serviceId, trx = db) => {
  const row = await alive(trx('tenant_db_configs as t'), 't')
    .join('clients as c', 'c.id', 't.client_id')
    .join('services as svc', 'svc.id', 't.service_id')
    .join('db_clusters as k', 'k.id', 't.cluster_id')
    .where({ 't.client_id': clientId, 't.service_id': serviceId, 'c.is_deleted': false })
    .first(
      ...DB_CONFIG_PUBLIC.map((col) => `t.${col}`),
      'c.client_code', 'c.name as client_name',
      'svc.code as service_code', 'svc.name as service_name',
      'k.name as cluster_name', 'k.host', 'k.port', 'k.pooler_host', 'k.pooler_port',
    )
  if (!row) throw new AppError('TENANT_SERVICE_NOT_FOUND')
  return row
}

const attachedServicesOf = (clientId) => alive(db('tenant_db_configs as t'), 't')
  .join('services as s', 's.id', 't.service_id')
  .where('t.client_id', clientId)
  .select('s.id', 's.code')

const update = async (id, body, ctx) => {
  const before = await findClient(id)
  const data = { ...body }
  if (data.settings) data.settings = JSON.stringify(data.settings)
  const [row] = await db('clients').where({ id }).update(stamp.update(data, ctx.actorId)).returning(CLIENT_COLUMNS)
  const services = await attachedServicesOf(id)
  await cache.invalidateClientServices({ client_id: id, client_code: before.client_code }, services, 'client_updated')
  await audit.fromRequest(ctx, 'client.update', { type: 'client', id }, { before, after: row })
  return row
}

const STATUS_TRANSITIONS = { suspended: ['active'], active: ['suspended'] }

/** Suspend / activate client secara global (berlaku ke semua service milik client) */
const updateStatus = async (id, { status, reason }, ctx) => {
  const before = await findClient(id)
  if (!STATUS_TRANSITIONS[status].includes(before.status)) {
    throw new AppError('INVALID_STATE', { details: { from: before.status, to: status } })
  }
  const [row] = await db('clients').where({ id }).update(stamp.update({
    status, status_reason: reason || null,
  }, ctx.actorId)).returning(CLIENT_COLUMNS)
  const services = await attachedServicesOf(id)
  await cache.invalidateClientServices({ client_id: id, client_code: before.client_code }, services, `client_${status}`)
  await audit.fromRequest(ctx, status === 'suspended' ? 'client.suspend' : 'client.activate', { type: 'client', id }, {
    before: { status: before.status }, after: { status, reason },
  })
  return row
}

/** Suspend / activate satu service tertentu milik client */
const updateServiceStatus = async (clientId, serviceId, { status, reason }, ctx) => {
  const before = await getClientServiceRow(clientId, serviceId)
  if (!STATUS_TRANSITIONS[status].includes(before.status)) {
    throw new AppError('INVALID_STATE', { details: { from: before.status, to: status } })
  }
  const [row] = await db('tenant_db_configs').where({ id: before.id }).update(stamp.update({
    status, status_reason: reason || null,
  }, ctx.actorId)).returning(DB_CONFIG_PUBLIC)
  await cache.invalidateTenant({
    service_id: serviceId, service_code: before.service_code, client_id: clientId, client_code: before.client_code,
  }, `tenant_service_${status}`)
  await audit.fromRequest(ctx, `client.service.${status}`, { type: 'client', id: clientId }, {
    before: { service_code: before.service_code, status: before.status },
    after: { service_code: before.service_code, status, reason },
  })
  return row
}

const enqueueServiceJob = async (clientId, serviceId, ctx, {
  type, allowedStatuses, params = {}, newStatus, action,
}) => {
  const result = await db.transaction(async (trx) => {
    const client = await alive(trx('clients')).where({ id: clientId }).first('id', 'client_code')
    if (!client) throw new AppError('CLIENT_NOT_FOUND')
    const svc = await alive(trx('services')).where({ id: serviceId }).first('id', 'code')
    if (!svc) throw new AppError('SERVICE_NOT_FOUND')

    const tenant = await alive(trx('tenant_db_configs'))
      .where({ client_id: clientId, service_id: serviceId })
      .forUpdate()
      .first()
    if (!tenant) throw new AppError('TENANT_SERVICE_NOT_FOUND')
    if (!allowedStatuses.includes(tenant.status)) {
      throw new AppError('INVALID_STATE', { details: { status: tenant.status, allowed: allowedStatuses } })
    }

    const job = await createJob(trx, {
      clientId, serviceId, tenantDbConfigId: tenant.id, type, params, requestedBy: ctx.actorId,
    })
    if (newStatus) {
      await trx('tenant_db_configs').where({ id: tenant.id }).update(stamp.update({ status: newStatus }, ctx.actorId))
    }
    await audit.record({
      actorType: 'admin',
      actorId: ctx.actorId,
      action,
      targetType: 'client',
      targetId: clientId,
      after: { service_code: svc.code, job_id: job.id, params },
      ctx,
      trx,
    })
    return { client, svc, job }
  })

  if (newStatus) {
    await cache.invalidateTenant({
      service_id: serviceId,
      service_code: result.svc.code,
      client_id: clientId,
      client_code: result.client.client_code,
    }, newStatus)
  }
  return {
    client_id: clientId,
    service_id: serviceId,
    service_code: result.svc.code,
    job_id: result.job.id,
    job_type: type,
    job_status: result.job.status,
  }
}

const deprovisionService = async (clientId, serviceId, body, ctx) => {
  const client = await findClient(clientId)
  if (body.confirm_client_code !== client.client_code) {
    throw new AppError('VALIDATION_ERROR', { details: [{ field: 'confirm_client_code', message: 'Harus sama dengan client_code' }] })
  }
  return enqueueServiceJob(clientId, serviceId, ctx, {
    type: 'deprovision',
    allowedStatuses: ['active', 'suspended', 'provisioning_failed'],
    params: { backup: body.backup },
    newStatus: 'deprovisioning',
    action: 'client.service.deprovision',
  })
}

const rotateDbPassword = (clientId, serviceId, ctx) => enqueueServiceJob(clientId, serviceId, ctx, {
  type: 'rotate_password', allowedStatuses: ['active', 'suspended'], action: 'client.service.rotate_db_password',
})

const moveTenant = async (clientId, serviceId, body, ctx) => {
  const client = await findClient(clientId)
  if (body.confirm_client_code !== client.client_code) {
    throw new AppError('VALIDATION_ERROR', { details: [{ field: 'confirm_client_code', message: 'Harus sama dengan client_code' }] })
  }
  const tenant = await alive(db('tenant_db_configs')).where({ client_id: clientId, service_id: serviceId }).first('cluster_id', 'status')
  if (!tenant) throw new AppError('TENANT_SERVICE_NOT_FOUND')
  if (tenant.cluster_id === body.target_cluster_id) {
    throw new AppError('INVALID_STATE', { details: { reason: 'database tenant sudah berada di cluster ini', cluster_id: tenant.cluster_id } })
  }
  const target = await alive(db('db_clusters')).where({ id: body.target_cluster_id }).first()
  if (!target || target.status !== 'active' || target.tenant_count >= target.max_tenants) {
    const details = target
      ? {
        cluster_id: target.id, status: target.status, tenant_count: target.tenant_count, max_tenants: target.max_tenants,
      }
      : { cluster_id: body.target_cluster_id }
    throw new AppError('CLUSTER_NOT_AVAILABLE', { details })
  }
  const result = await enqueueServiceJob(clientId, serviceId, ctx, {
    type: 'move_tenant',
    allowedStatuses: ['active', 'suspended'],
    params: { source_cluster_id: tenant.cluster_id, target_cluster_id: target.id, previous_status: tenant.status },
    action: 'client.service.move_tenant',
  })
  return { ...result, source_cluster_id: tenant.cluster_id, target_cluster: { id: target.id, name: target.name } }
}

const repairPermissions = (clientId, serviceId, ctx) => enqueueServiceJob(clientId, serviceId, ctx, {
  type: 'repair_permissions', allowedStatuses: ['active', 'suspended'], action: 'client.service.repair_permissions',
})

const resetSystemUser = (clientId, serviceId, ctx) => enqueueServiceJob(clientId, serviceId, ctx, {
  type: 'reset_system_user', allowedStatuses: ['active', 'suspended'], action: 'client.service.reset_system_user',
})

const dbConfig = (clientId, serviceId) => getClientServiceRow(clientId, serviceId)

const revealSystemUser = async (clientId, serviceId, ctx) => {
  const row = await alive(db('tenant_db_configs as t'), 't')
    .join('clients as c', 'c.id', 't.client_id')
    .join('services as svc', 'svc.id', 't.service_id')
    .where({ 't.client_id': clientId, 't.service_id': serviceId, 'c.is_deleted': false })
    .first('c.client_code', 'svc.code as service_code', 't.system_user_username', 't.system_user_password_enc')
  if (!row) throw new AppError('TENANT_SERVICE_NOT_FOUND')
  await audit.fromRequest(ctx, 'client.service.reveal_system_user', { type: 'client', id: clientId }, {
    after: { client_code: row.client_code, service_code: row.service_code, username: row.system_user_username },
  })
  return {
    client_code: row.client_code,
    service_code: row.service_code,
    username: row.system_user_username,
    password: decrypt(row.system_user_password_enc),
  }
}

const jobs = async (id, query) => {
  await findClient(id)
  const p = pageOf(query)
  const base = db('provisioning_jobs as j')
    .join('services as svc', 'svc.id', 'j.service_id')
    .where({ 'j.client_id': id, 'j.is_deleted': false })
  if (query.service_id) base.where('j.service_id', query.service_id)
  if (query.type) base.where('j.type', query.type)
  if (query.status) base.where('j.status', query.status)
  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select('j.*', 'svc.code as service_code', 'svc.name as service_name')
    .orderBy('j.queued_at', query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)
  return { rows: rows.map(publicRow), meta: pageMeta(p, Number(count)) }
}

const auditLogs = async (id, query) => {
  await findClient(id)
  const p = pageOf(query)
  const base = alive(db('audit_logs')).where({ target_type: 'client', target_id: id })
  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base.orderBy('id', query.sort_by || 'DESC').limit(p.limit).offset(p.offset)
  return { rows: rows.map(publicRow), meta: pageMeta(p, Number(count)) }
}

module.exports = {
  list,
  create,
  detail,
  update,
  updateStatus,
  listClientServices,
  attachService,
  dbConfig,
  updateServiceStatus,
  deprovisionService,
  rotateDbPassword,
  repairPermissions,
  moveTenant,
  revealSystemUser,
  resetSystemUser,
  jobs,
  auditLogs,
  findClient,
  dbNamesFor,
  CURRENT_SUBSCRIPTION,
}
