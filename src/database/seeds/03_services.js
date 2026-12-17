/**
 * Service bawaan (contoh satu api-kind-saas default: "starter").
 * Anda bisa mendaftarkan banyak service lain (hris, pos, inventory, crm, dll.) lewat POST /api/v1/services.
 *
 * Dibaca dari env:
 *   SEED_SERVICE_CODE         (default: starter)
 *   SEED_SERVICE_NAME         (default: Starter Service)
 *   SEED_SERVICE_INTERNAL_URL (default: http://localhost:9070/internal)
 *   SEED_SERVICE_DB_PREFIX    (default: starter)
 */
exports.seed = async (knex) => {
  const { env } = process
  const code = (env.SEED_SERVICE_CODE || 'starter').toLowerCase()

  const exists = await knex('services').whereRaw('lower(code) = ?', [code]).where({ is_deleted: false }).first('id')
  if (exists) {
    console.log(`[seed] service ${code} sudah ada`)
    return
  }

  const defaultCluster = await knex('db_clusters').where({ is_default: true, is_deleted: false }).first('id')
  const hasDefault = await knex('services').where({ is_default: true, is_deleted: false }).first('id')

  await knex('services').insert({
    code,
    name: env.SEED_SERVICE_NAME || 'Starter Service',
    description: 'Default boilerplate api-kind-saas service',
    internal_url: (env.SEED_SERVICE_INTERNAL_URL || 'http://localhost:9070/internal').replace(/\/$/, ''),
    db_prefix: (env.SEED_SERVICE_DB_PREFIX || code).toLowerCase().replace(/[^a-z0-9_]/g, '_'),
    default_system_username: env.TENANT_SYSTEM_USERNAME || 'saas.support',
    default_pool_max: Number(env.TENANT_DB_POOL_MAX) || 5,
    default_cluster_id: defaultCluster?.id || null,
    status: 'active',
    is_default: !hasDefault,
  })
  console.log(`[seed] service ${code} dibuat${hasDefault ? '' : ' (default)'}`)
}
