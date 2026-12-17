/**
 * Rollout migrasi DB tenant per service (api-kind-saas).
 */
const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const { pageOf, pageMeta } = require('../../utils/response')
const { createJob } = require('../../lib/jobs')
const { ACTIVE_JOB_STATUSES } = require('../../lib/job-plans')
const serviceApi = require('../../clients/service-api.client')
const audit = require('../../lib/audit')

const resolveService = async ({ service_id: serviceId, service_code: serviceCode } = {}, trx = db) => {
  const q = alive(trx('services'))
  let svc
  if (serviceId) svc = await q.where({ id: serviceId }).first()
  else if (serviceCode) svc = await q.whereRaw('lower(code) = ?', [serviceCode.toLowerCase()]).first()
  else svc = await q.where({ is_default: true }).first()
  if (!svc) throw new AppError('SERVICE_NOT_FOUND')
  return svc
}

const fetchLatestVersion = async (service) => {
  try {
    const { body } = await serviceApi.migrationStatus(service)
    return body?.data ?? body
  } catch (err) {
    throw new AppError('UPSTREAM_ERROR', { details: { service: service.code, message: err.message, code: err.code } })
  }
}

const enqueueForTenants = async (trx, rollout, tenants, ctx, parentJobs = {}) => {
  const jobs = []
  const skipped = []
  // eslint-disable-next-line no-restricted-syntax
  for (const t of tenants) {
    // eslint-disable-next-line no-await-in-loop
    const busy = await alive(trx('provisioning_jobs'))
      .where({ client_id: t.client_id, service_id: rollout.service_id })
      .whereIn('status', ACTIVE_JOB_STATUSES)
      .first('id')
    if (busy) {
      skipped.push({
        client_id: t.client_id, client_code: t.client_code, reason: 'job_active', job_id: busy.id,
      })
    } else {
      // eslint-disable-next-line no-await-in-loop
      const job = await createJob(trx, {
        clientId: t.client_id,
        serviceId: rollout.service_id,
        tenantDbConfigId: t.tenant_db_config_id,
        type: 'migrate',
        params: { target: rollout.target_version },
        rolloutId: rollout.id,
        parentJobId: parentJobs[t.client_id] || null,
        requestedBy: ctx.actorId,
        eventExtra: { rollout_id: rollout.id, target: rollout.target_version },
      })
      jobs.push({ client_id: t.client_id, client_code: t.client_code, job_id: job.id })
    }
  }
  return { jobs, skipped }
}

const statusForService = async (service) => {
  const [latest, perVersion] = await Promise.all([
    fetchLatestVersion(service).catch((err) => ({ error: err.details || err.message })),
    alive(db('tenant_db_configs as t'), 't')
      .join('clients as c', 'c.id', 't.client_id')
      .where({ 't.service_id': service.id, 'c.is_deleted': false })
      .whereIn('t.status', ['active', 'suspended'])
      .groupBy('t.schema_version')
      .select('t.schema_version')
      .count({ tenants: '*' }),
  ])
  return {
    service: { id: service.id, code: service.code, name: service.name },
    service_api: latest,
    tenants_by_schema_version: perVersion.map((r) => ({ schema_version: r.schema_version, tenants: Number(r.tenants) })),
  }
}

/** Versi terbaru di api-kind-saas + jumlah tenant per schema_version (1 service atau semua service aktif) */
const status = async (query = {}) => {
  if (query.service_id || query.service_code) {
    const svc = await resolveService(query)
    return statusForService(svc)
  }
  const services = await alive(db('services')).where({ status: 'active' }).orderBy('code')
  const items = await Promise.all(services.map(statusForService))
  return { services: items }
}

const rollout = async ({
  service_id: serviceId, service_code: serviceCode, client_ids: clientIds, target,
}, ctx) => {
  const service = await resolveService({ service_id: serviceId, service_code: serviceCode })
  let targetVersion = target
  if (target === 'latest') {
    const latest = await fetchLatestVersion(service)
    targetVersion = latest?.latest_version || latest?.latest || latest?.schema_version || 'latest'
  }

  return db.transaction(async (trx) => {
    const q = alive(trx('tenant_db_configs as t'), 't')
      .join('clients as c', 'c.id', 't.client_id')
      .where({
        't.service_id': service.id, 't.status': 'active', 'c.is_deleted': false, 'c.status': 'active',
      })
      .select('t.id as tenant_db_config_id', 'c.id as client_id', 'c.client_code')
    if (clientIds.length) q.whereIn('c.id', clientIds)
    const tenants = await q
    if (!tenants.length) {
      throw new AppError('VALIDATION_ERROR', { details: [{ field: 'client_ids', message: 'Tidak ada tenant active yang cocok pada service ini' }] })
    }

    const [row] = await trx('migration_rollouts').insert(stamp.create({
      service_id: service.id,
      target_version: targetVersion,
      total_tenants: 0,
      requested_by: ctx.actorId,
    }, ctx.actorId)).returning('*')

    const { jobs, skipped } = await enqueueForTenants(trx, row, tenants, ctx)
    await trx('migration_rollouts').where({ id: row.id }).update(stamp.update({
      total_tenants: jobs.length,
      status: jobs.length ? 'running' : 'completed_with_errors',
      finished_at: jobs.length ? null : trx.fn.now(),
    }, ctx.actorId))

    await audit.record({
      actorType: 'admin',
      actorId: ctx.actorId,
      action: 'migration.rollout',
      targetType: 'migration_rollout',
      targetId: row.id,
      after: {
        service_code: service.code, target_version: targetVersion, jobs: jobs.length, skipped: skipped.length,
      },
      ctx,
      trx,
    })
    return {
      rollout_id: row.id,
      service: { id: service.id, code: service.code, name: service.name },
      target_version: targetVersion,
      total_tenants: jobs.length,
      jobs,
      skipped,
    }
  })
}

const listRollouts = async (query) => {
  const p = pageOf(query)
  const base = alive(db('migration_rollouts as r'), 'r')
    .join('services as s', 's.id', 'r.service_id')
  if (query.service_id) base.where('r.service_id', query.service_id)
  if (query.status) base.where('r.status', query.status)
  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select('r.*', 's.code as service_code', 's.name as service_name')
    .orderBy('r.created_at', query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)
  return { rows: rows.map(publicRow), meta: pageMeta(p, Number(count)) }
}

const rolloutDetail = async (id) => {
  const row = await alive(db('migration_rollouts as r'), 'r')
    .join('services as s', 's.id', 'r.service_id')
    .where('r.id', id)
    .first('r.*', 's.code as service_code', 's.name as service_name')
  if (!row) throw new AppError('NOT_FOUND')
  const jobs = await alive(db('provisioning_jobs as j'), 'j')
    .join('clients as c', 'c.id', 'j.client_id')
    .where('j.rollout_id', row.id)
    .select('j.id as job_id', 'j.client_id', 'c.client_code', 'j.status', 'j.error_message', 'j.error_detail', 'j.parent_job_id', 'j.queued_at', 'j.finished_at')
    .orderBy('j.queued_at')
  const progress = jobs.reduce((acc, j) => ({ ...acc, [j.status]: (acc[j.status] || 0) + 1 }), {})
  return {
    ...publicRow(row),
    progress,
    failed: jobs.filter((j) => j.status === 'failed'),
    jobs,
  }
}

const retryFailed = (id, ctx) => db.transaction(async (trx) => {
  const row = await trx('migration_rollouts').where({ id, is_deleted: false }).forUpdate().first()
  if (!row) throw new AppError('NOT_FOUND')

  const latestJobs = await trx.raw(`
    SELECT DISTINCT ON (j.client_id) j.id, j.client_id, j.tenant_db_config_id, j.status, c.client_code
    FROM provisioning_jobs j JOIN clients c ON c.id = j.client_id
    WHERE j.rollout_id = ? AND j.is_deleted = false
    ORDER BY j.client_id, j.queued_at DESC
  `, [row.id])
  const failed = latestJobs.rows.filter((j) => j.status === 'failed')
  if (!failed.length) return { rollout_id: row.id, jobs: [], skipped: [] }

  const tenants = failed.map((j) => ({
    client_id: j.client_id, client_code: j.client_code, tenant_db_config_id: j.tenant_db_config_id,
  }))
  const parents = Object.fromEntries(failed.map((j) => [j.client_id, j.id]))
  const { jobs, skipped } = await enqueueForTenants(trx, row, tenants, ctx, parents)

  await trx('migration_rollouts').where({ id: row.id }).update(stamp.update({
    failed_count: Math.max(0, row.failed_count - jobs.length),
    status: jobs.length ? 'running' : row.status,
    finished_at: jobs.length ? null : row.finished_at,
  }, ctx.actorId))
  await audit.record({
    actorType: 'admin',
    actorId: ctx.actorId,
    action: 'migration.retry_failed',
    targetType: 'migration_rollout',
    targetId: row.id,
    after: { jobs: jobs.length },
    ctx,
    trx,
  })
  return { rollout_id: row.id, jobs, skipped }
})

module.exports = {
  status, rollout, listRollouts, rolloutDetail, retryFailed,
}
