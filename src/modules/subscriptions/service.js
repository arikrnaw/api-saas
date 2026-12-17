const db = require('../../database')
const { stamp, alive, publicRow } = require('../../database')
const { AppError } = require('../../utils/errors')
const audit = require('../../lib/audit')
const cache = require('../../lib/cache')

const CURRENT = ['trial', 'active', 'past_due']

const getClient = async (id, trx = db) => {
  const client = await alive(trx('clients')).where({ id }).first('id', 'client_code', 'status')
  if (!client) throw new AppError('CLIENT_NOT_FOUND')
  return client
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

const listByClient = async (clientId, { service_id: serviceId, service_code: serviceCode, sort_by: sortDir = 'DESC' } = {}) => {
  await getClient(clientId)
  const q = alive(db('subscriptions as s'), 's')
    .join('plans as p', 'p.id', 's.plan_id')
    .join('services as svc', 'svc.id', 's.service_id')
    .where('s.client_id', clientId)
    .select('s.*', 'p.code as plan_code', 'p.name as plan_name', 'svc.code as service_code', 'svc.name as service_name')
    .orderBy('s.start_date', sortDir)
    .orderBy('s.created_at', sortDir)
  if (serviceId) q.where('s.service_id', serviceId)
  if (serviceCode) q.whereRaw('lower(svc.code) = ?', [serviceCode.toLowerCase()])
  return (await q).map(publicRow)
}

/** Buat / ganti subscription untuk satu pasangan (client, service) */
const create = async (clientId, body, ctx) => {
  const {
    client, service, row, replaced,
  } = await db.transaction(async (trx) => {
    const c = await getClient(clientId, trx)
    await trx('clients').where({ id: clientId }).forUpdate().first('id')

    const svc = await resolveService(trx, body)
    const plan = await alive(trx('plans')).where({ service_id: svc.id, code: body.plan_code, is_active: true }).first()
    if (!plan) throw new AppError('VALIDATION_ERROR', { details: [{ field: 'plan_code', message: 'Plan tidak ditemukan / tidak aktif pada service ini' }] })

    const current = await alive(trx('subscriptions'))
      .where({ client_id: clientId, service_id: svc.id })
      .whereIn('status', CURRENT)
    if (current.length) {
      await trx('subscriptions').whereIn('id', current.map((s) => s.id)).update(stamp.update({
        status: 'cancelled', end_date: body.start_date,
      }, ctx.actorId))
    }

    const [inserted] = await trx('subscriptions').insert(stamp.create({
      client_id: clientId,
      service_id: svc.id,
      plan_id: plan.id,
      status: body.status,
      start_date: body.start_date,
      end_date: body.end_date || null,
      trial_end_date: body.trial_end_date || null,
      auto_renew: body.auto_renew,
      notes: body.notes || null,
    }, ctx.actorId)).returning('*')

    await audit.record({
      actorType: 'admin',
      actorId: ctx.actorId,
      action: 'subscription.create',
      targetType: 'client',
      targetId: clientId,
      before: current.length ? { subscription_ids: current.map((s) => s.id) } : null,
      after: { ...inserted, service_code: svc.code, plan_code: plan.code },
      ctx,
      trx,
    })
    return {
      client: c,
      service: svc,
      row: {
        ...inserted, service_code: svc.code, service_name: svc.name, plan_code: plan.code, plan_name: plan.name,
      },
      replaced: current.map((s) => s.id),
    }
  })

  await cache.invalidateTenant({
    service_id: service.id, service_code: service.code, client_id: client.id, client_code: client.client_code,
  }, 'subscription_changed')
  return { row: publicRow(row), cancelledIds: replaced }
}

const update = async (id, body, ctx) => {
  const before = await alive(db('subscriptions as s'), 's')
    .join('services as svc', 'svc.id', 's.service_id')
    .where('s.id', id)
    .first('s.*', 'svc.code as service_code')
  if (!before) throw new AppError('NOT_FOUND')
  const [row] = await db('subscriptions').where({ id }).update(stamp.update(body, ctx.actorId)).returning('*')
  const client = await getClient(before.client_id)
  await cache.invalidateTenant({
    service_id: before.service_id, service_code: before.service_code, client_id: client.id, client_code: client.client_code,
  }, 'subscription_changed')
  await audit.fromRequest(ctx, 'subscription.update', { type: 'client', id: before.client_id }, { before, after: row })
  return publicRow(row)
}

module.exports = { listByClient, create, update }
