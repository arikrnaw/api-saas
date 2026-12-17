const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const audit = require('../../lib/audit')
const cache = require('../../lib/cache')

const CURRENT_SUBSCRIPTION = ['trial', 'active', 'past_due']

const findOr404 = async (id) => {
  const row = await alive(db('plans as p'), 'p')
    .join('services as s', 's.id', 'p.service_id')
    .where('p.id', id)
    .first('p.*', 's.code as service_code', 's.name as service_name')
  if (!row) throw new AppError('NOT_FOUND')
  return row
}

const resolveService = async (trx, { service_id: serviceId, service_code: serviceCode }) => {
  const q = alive(trx('services'))
  let svc
  if (serviceId) svc = await q.where({ id: serviceId }).first()
  else if (serviceCode) svc = await q.whereRaw('lower(code) = ?', [serviceCode.toLowerCase()]).first()
  else svc = await q.where({ is_default: true }).first()
  if (!svc) throw new AppError('SERVICE_NOT_FOUND')
  return svc
}

/** Client+service yang subscription-nya sedang memakai plan ini */
const tenantsOnPlan = (planId) => alive(db('subscriptions as sub'), 'sub')
  .join('clients as c', 'c.id', 'sub.client_id')
  .join('services as svc', 'svc.id', 'sub.service_id')
  .where('sub.plan_id', planId)
  .whereIn('sub.status', CURRENT_SUBSCRIPTION)
  .select('c.id as client_id', 'c.client_code', 'svc.id as service_id', 'svc.code as service_code')

/** Hanya satu plan default per service */
const clearDefault = (trx, serviceId, body, exceptId) => (body.is_default
  ? alive(trx('plans')).where({ service_id: serviceId, is_default: true }).whereNot({ id: exceptId || null }).update({ is_default: false })
  : null)

const toRow = (body) => {
  const row = { ...body }
  delete row.service_code
  if (row.features !== undefined) row.features = JSON.stringify(row.features)
  if (row.limits !== undefined) row.limits = JSON.stringify(row.limits)
  return row
}

const list = async ({
  service_id: serviceId, service_code: serviceCode, is_active: isActive, sort_by: sortDir = 'DESC',
}) => {
  const q = alive(db('plans as p'), 'p')
    .join('services as s', 's.id', 'p.service_id')
    .select('p.*', 's.code as service_code', 's.name as service_name')
    .orderBy('p.created_at', sortDir)
    .orderBy('p.code')
  if (serviceId) q.where('p.service_id', serviceId)
  if (serviceCode) q.whereRaw('lower(s.code) = ?', [serviceCode.toLowerCase()])
  if (isActive !== undefined) q.where('p.is_active', isActive)
  return (await q).map(publicRow)
}

const detail = async (id) => publicRow(await findOr404(id))

const create = async (body, ctx) => {
  const row = await db.transaction(async (trx) => {
    const svc = await resolveService(trx, body)
    if (await alive(trx('plans')).where({ service_id: svc.id, code: body.code }).first('id')) {
      throw new AppError('PLAN_CODE_TAKEN')
    }
    await clearDefault(trx, svc.id, body)
    const [inserted] = await trx('plans').insert(stamp.create({
      ...toRow(body),
      service_id: svc.id,
    }, ctx.actorId)).returning('*')
    return { ...inserted, service_code: svc.code, service_name: svc.name }
  })
  await audit.fromRequest(ctx, 'plan.create', { type: 'plan', id: row.id }, { after: row })
  return publicRow(row)
}

const update = async (id, body, ctx) => {
  const before = await findOr404(id)
  const [row] = await db.transaction(async (trx) => {
    await clearDefault(trx, before.service_id, body, id)
    return trx('plans').where({ id }).update(stamp.update(toRow(body), ctx.actorId)).returning('*')
  })

  const tenants = await tenantsOnPlan(id)
  await Promise.all(tenants.map((t) => cache.invalidateTenant(t, 'plan_updated')))

  await audit.fromRequest(ctx, 'plan.update', { type: 'plan', id }, { before, after: row })
  return { row: publicRow({ ...row, service_code: before.service_code, service_name: before.service_name }), invalidatedTenants: tenants.length }
}

const remove = async (id, ctx) => {
  const before = await findOr404(id)
  if (await tenantsOnPlan(id).first()) throw new AppError('PLAN_IN_USE')
  await db('plans').where({ id }).update(stamp.remove(ctx.actorId))
  await audit.fromRequest(ctx, 'plan.delete', { type: 'plan', id }, { before })
  return { id, deleted: true }
}

module.exports = {
  list, detail, create, update, remove,
}
