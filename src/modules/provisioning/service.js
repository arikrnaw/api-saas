/**
 * Provisioning jobs: list, detail, retry, cleanup, cleanup-and-rerun (multi-service).
 */
const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const { pageOf, pageMeta } = require('../../utils/response')
const { createJob } = require('../../lib/jobs')
const { FAILED_JOB_STATUSES } = require('../../lib/job-plans')
const audit = require('../../lib/audit')

const TENANT_STATUS_ON_RETRY = { provision: 'provisioning', deprovision: 'deprovisioning' }

const findJob = async (id, trx = db) => {
  const job = await alive(trx('provisioning_jobs')).where({ id }).first()
  if (!job) throw new AppError('NOT_FOUND')
  return job
}

const assertNoChild = async (trx, job) => {
  const child = await alive(trx('provisioning_jobs')).where({ parent_job_id: job.id }).first('id')
  if (child) throw new AppError('JOB_NOT_RETRYABLE', { details: { reason: 'already_retried', child_job_id: child.id } })
}

const list = async (query) => {
  const p = pageOf(query)
  const base = alive(db('provisioning_jobs as j'), 'j')
    .join('clients as c', 'c.id', 'j.client_id')
    .join('services as s', 's.id', 'j.service_id')
  if (query.status) base.where('j.status', query.status)
  if (query.type) base.where('j.type', query.type)
  if (query.client_id) base.where('j.client_id', query.client_id)
  if (query.service_id) base.where('j.service_id', query.service_id)
  if (query.rollout_id) base.where('j.rollout_id', query.rollout_id)

  const [{ count }] = await base.clone().count({ count: '*' })
  const rows = await base
    .select('j.*', 'c.client_code', 'c.name as client_name', 's.code as service_code', 's.name as service_name')
    .orderBy('j.queued_at', query.sort_by || 'DESC')
    .limit(p.limit)
    .offset(p.offset)
  return { rows: rows.map(publicRow), meta: pageMeta(p, Number(count)) }
}

const detail = async (id) => {
  const job = await findJob(id)
  const [client, service, steps] = await Promise.all([
    db('clients').where({ id: job.client_id }).first('id', 'client_code', 'name', 'status'),
    db('services').where({ id: job.service_id }).first('id', 'code', 'name', 'status'),
    alive(db('provisioning_steps')).where({ job_id: job.id }).orderBy('step_order'),
  ])
  return {
    ...publicRow(job), client, service, steps: steps.map(publicRow),
  }
}

const retry = (id, ctx) => db.transaction(async (trx) => {
  const job = await findJob(id, trx)
  if (!FAILED_JOB_STATUSES.includes(job.status)) {
    throw new AppError('JOB_NOT_RETRYABLE', { details: { status: job.status } })
  }
  if (job.type === 'provision' && job.status === 'rollback_failed') {
    throw new AppError('JOB_NOT_RETRYABLE', { details: { reason: 'rollback_failed', hint: 'POST /provisioning-jobs/:id/cleanup-and-rerun' } })
  }
  await assertNoChild(trx, job)

  const resume = job.type === 'provision' && job.status === 'failed'
  const mode = resume ? 'resume' : 'full'
  const skipSteps = resume
    ? await trx('provisioning_steps').where({ job_id: job.id }).whereIn('status', ['success', 'skipped']).pluck('step_name')
    : []

  const { cleanup_first: _cleanupFirst, ...params } = job.params || {}

  const newJob = await createJob(trx, {
    clientId: job.client_id,
    serviceId: job.service_id,
    tenantDbConfigId: job.tenant_db_config_id,
    type: job.type,
    mode,
    params,
    parentJobId: job.id,
    rolloutId: job.rollout_id,
    requestedBy: ctx.actorId,
    skipSteps,
    eventExtra: job.rollout_id ? { rollout_id: job.rollout_id, target: params.target || 'latest' } : {},
  })

  const tenantStatus = TENANT_STATUS_ON_RETRY[job.type]
  if (tenantStatus) {
    await trx('tenant_db_configs').where({ id: job.tenant_db_config_id }).update(stamp.update({ status: tenantStatus }, ctx.actorId))
  }
  if (job.rollout_id && job.status === 'failed') {
    await trx('migration_rollouts').where({ id: job.rollout_id }).update(stamp.update({
      failed_count: trx.raw('GREATEST(failed_count - 1, 0)'), status: 'running', finished_at: null,
    }, ctx.actorId))
  }

  await audit.record({
    actorType: 'admin',
    actorId: ctx.actorId,
    action: 'job.retry',
    targetType: 'client',
    targetId: job.client_id,
    after: {
      service_id: job.service_id, parent_job_id: job.id, job_id: newJob.id, mode,
    },
    ctx,
    trx,
  })
  return {
    job_id: newJob.id, parent_job_id: job.id, service_id: job.service_id, type: newJob.type, mode, status: newJob.status,
  }
})

const cleanup = (id, { rerun }, ctx) => db.transaction(async (trx) => {
  const job = await findJob(id, trx)
  if (job.type !== 'provision' || !FAILED_JOB_STATUSES.includes(job.status)) {
    throw new AppError('JOB_NOT_RETRYABLE', { details: { type: job.type, status: job.status } })
  }
  await assertNoChild(trx, job)
  const tenant = await trx('tenant_db_configs').where({ id: job.tenant_db_config_id }).forUpdate().first()
  if (tenant.status !== 'provisioning_failed') {
    throw new AppError('INVALID_STATE', { details: { tenant_status: tenant.status } })
  }

  const newJob = await createJob(trx, {
    clientId: job.client_id,
    serviceId: job.service_id,
    tenantDbConfigId: job.tenant_db_config_id,
    type: rerun ? 'provision' : 'cleanup',
    params: rerun ? { cleanup_first: true } : {},
    parentJobId: job.id,
    requestedBy: ctx.actorId,
  })
  if (rerun) {
    await trx('tenant_db_configs').where({ id: job.tenant_db_config_id }).update(stamp.update({ status: 'provisioning' }, ctx.actorId))
  }

  await audit.record({
    actorType: 'admin',
    actorId: ctx.actorId,
    action: rerun ? 'job.cleanup_and_rerun' : 'job.cleanup',
    targetType: 'client',
    targetId: job.client_id,
    after: { service_id: job.service_id, parent_job_id: job.id, job_id: newJob.id },
    ctx,
    trx,
  })
  return {
    job_id: newJob.id, parent_job_id: job.id, service_id: job.service_id, type: newJob.type, status: newJob.status,
  }
})

module.exports = {
  list, detail, retry, cleanup,
}
