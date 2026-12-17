/**
 * Job move_tenant: pindahkan database satu pasangan (client, service) ke cluster Postgres lain.
 */
const path = require('path')
const fs = require('fs/promises')
const config = require('../../config')
const db = require('../../database')
const { stamp } = require('../../database')
const cache = require('../../lib/cache')
const pgTools = require('../../lib/pg-tools')
const { withAdmin, ident, credentials } = require('../../lib/pg-admin')
const { permanent } = require('../../lib/errors')
const logger = require('../../utils/logger')
const serviceApi = require('../../clients/service-api.client')
const createRoles = require('./create-roles.step')
const createDatabase = require('./create-database.step')
const grantPrivileges = require('./grant-privileges.step')
const repairPermissions = require('./repair-permissions.step')
const { dropDatabase, dropRoles } = require('./db-ops')

const clusterById = async (id) => {
  const row = await db('db_clusters').where({ id, is_deleted: false }).first()
  if (!row) throw permanent(`Cluster ${id} tidak ditemukan`, { code: 'CLUSTER_NOT_FOUND' })
  return row
}

const clustersOf = async (ctx) => {
  const p = ctx.job.params || {}
  const [source, target, tenant] = await Promise.all([
    clusterById(p.source_cluster_id),
    clusterById(p.target_cluster_id),
    db('tenant_db_configs').where({ id: ctx.tenant.id }).first('cluster_id'),
  ])
  return { source, target, switched: tenant.cluster_id === target.id }
}

const on = (ctx, cluster) => ({ ...ctx, cluster })
const dumpFile = (ctx) => path.join(config.worker.backupDir, `${ctx.tenant.db_name}_move_${ctx.job.id}.dump`)
const previousStatus = (ctx) => (ctx.job.params || {}).previous_status || 'active'

const setStatus = async (ctx, status, reason = null) => {
  await db('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update({ status, status_reason: reason }))
  await cache.invalidateTenant({
    service_id: ctx.service.id,
    service_code: ctx.service.code,
    client_id: ctx.client.id,
    client_code: ctx.client.client_code,
  }, `move_${status}`)
}

const releasePool = async (ctx) => {
  try {
    await serviceApi.release(ctx.service, ctx.client.client_code, { requestId: `${ctx.job.id}-release-${Date.now()}` })
  } catch (err) {
    logger.warn(`[job ${ctx.job.id}] ${ctx.service.code} release ${ctx.client.client_code} gagal: ${err.message}`)
  }
}

const dbExists = (pg, name) => pg.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]).then((r) => r.rowCount > 0)

const tableCounts = (cluster, dbName) => withAdmin(cluster, async (pg) => {
  const tables = (await pg.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).rows.map((r) => r.tablename)
  const counts = {}
  // eslint-disable-next-line no-restricted-syntax
  for (const table of tables) {
    // eslint-disable-next-line no-await-in-loop
    counts[table] = Number((await pg.query(`SELECT count(*) AS n FROM public.${pg.escapeIdentifier(table)}`)).rows[0].n)
  }
  return counts
}, { database: dbName })

const ownerLogin = (ctx, cluster) => ({
  host: cluster.host,
  port: cluster.port,
  user: ctx.tenant.db_owner_username,
  password: ctx.secrets.ownerPassword(),
  database: ctx.tenant.db_name,
})

const steps = {
  move_prepare: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, target, switched } = await clustersOf(ctx)
      if (switched) return { message: `Tenant sudah berada di ${target.name}; lanjut ke verifikasi` }
      if (source.id === target.id) throw permanent('Cluster tujuan sama dengan cluster asal', { code: 'SAME_CLUSTER' })
      if (source.host === target.host && Number(source.port) === Number(target.port)) {
        throw permanent(`Cluster ${target.name} menunjuk server yang sama dengan ${source.name} (${target.host}:${target.port})`, { code: 'SAME_SERVER' })
      }
      if (target.status !== 'active' || target.tenant_count >= target.max_tenants) {
        throw permanent(`Cluster ${target.name} tidak bisa menerima tenant (status ${target.status}, ${target.tenant_count}/${target.max_tenants})`, {
          code: 'CLUSTER_NOT_AVAILABLE',
        })
      }
      credentials(target)
      await fs.mkdir(config.worker.backupDir, { recursive: true })

      const leftover = await withAdmin(target, (pg) => dbExists(pg, ctx.tenant.db_name))
      if (leftover) {
        const countTables = async (pg) => Number((await pg.query("SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public'")).rows[0].n)
        const tables = await withAdmin(target, countTables, { database: ctx.tenant.db_name }).catch(() => null)
        // eslint-disable-next-line no-use-before-define
        if (tables !== 0 && !(await createdByParent(ctx, target))) {
          const content = tables === null ? 'isinya tidak bisa diperiksa' : `berisi ${tables} tabel`
          throw permanent(`Database ${ctx.tenant.db_name} sudah ada di ${target.name} dan ${content}.`, {
            code: 'TARGET_NOT_EMPTY',
          })
        }
        await dropDatabase(on(ctx, target))
      }

      await repairPermissions.run(on(ctx, source))
      return { message: `Siap pindah ${source.name} (${source.host}) -> ${target.name} (${target.host})${leftover ? '; sisa percobaan sebelumnya dihapus' : ''}` }
    },
  },

  move_freeze: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, switched } = await clustersOf(ctx)
      await setStatus(ctx, 'migrating', 'Sedang dipindah ke server database lain')
      if (!switched) {
        const { rowCount } = await withAdmin(source, async (pg) => {
          const name = ident(ctx.tenant.db_name)
          await pg.query(`REVOKE CONNECT ON DATABASE ${name} FROM PUBLIC`)
          await pg.query(`REVOKE CONNECT ON DATABASE ${name} FROM ${ident(ctx.tenant.db_app_username)}`)
          return pg.query(
            'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND usename = $2 AND pid <> pg_backend_pid()',
            [ctx.tenant.db_name, ctx.tenant.db_app_username],
          )
        })
        await releasePool(ctx)
        return { message: `Tenant dibekukan; ${rowCount} koneksi aplikasi diputus` }
      }
      await releasePool(ctx)
      return { message: 'Tenant dibekukan' }
    },
    compensate: async (ctx) => {
      const { source, switched } = await clustersOf(ctx)
      if (switched) throw permanent('Tenant masih menunjuk cluster baru; buka manual setelah dicek', { code: 'STILL_SWITCHED' })
      await withAdmin(source, (pg) => pg.query(`GRANT CONNECT ON DATABASE ${ident(ctx.tenant.db_name)} TO ${ident(ctx.tenant.db_app_username)}`))
      await setStatus(ctx, previousStatus(ctx))
      await releasePool(ctx)
      return { message: `Tenant dibuka lagi di ${source.name} (status ${previousStatus(ctx)})` }
    },
  },

  move_dump: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, switched } = await clustersOf(ctx)
      if (switched) return { message: 'Lewati (sudah dipindah)' }
      const file = dumpFile(ctx)
      const size = await pgTools.dump({ ...ownerLogin(ctx, source), file })
      return { message: `Dump ${file} (${size} byte)`, response_body: { file, size } }
    },
  },

  move_target_setup: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { target, switched } = await clustersOf(ctx)
      if (switched) return { message: 'Lewati (sudah dipindah)' }
      const tctx = on(ctx, target)
      const notes = []
      notes.push((await createRoles.run(tctx)).message)
      notes.push((await createDatabase.run(tctx)).message)
      notes.push((await grantPrivileges.run(tctx)).message)
      return { message: `${target.name}: ${notes.join('; ')}` }
    },
    compensate: async (ctx) => {
      const { target, switched } = await clustersOf(ctx)
      if (switched) throw permanent('Tenant menunjuk cluster baru; database baru tidak dihapus', { code: 'STILL_SWITCHED' })
      const tctx = on(ctx, target)
      const a = await dropDatabase(tctx)
      const b = await dropRoles(tctx)
      return { message: `${target.name}: ${a.message}; ${b.message}` }
    },
  },

  move_restore: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { target, switched } = await clustersOf(ctx)
      if (switched) return { message: 'Lewati (sudah dipindah)' }
      const file = dumpFile(ctx)
      await pgTools.restore({ ...ownerLogin(ctx, target), file })
      return { message: `Dump dipulihkan ke ${target.name}` }
    },
  },

  move_repair: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { target } = await clustersOf(ctx)
      return repairPermissions.run(on(ctx, target))
    },
  },

  move_compare: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, target, switched } = await clustersOf(ctx)
      if (switched) return { message: 'Lewati (sudah dipindah)' }
      const [before, after] = await Promise.all([tableCounts(source, ctx.tenant.db_name), tableCounts(target, ctx.tenant.db_name)])
      const diff = Object.keys({ ...before, ...after })
        .filter((table) => before[table] !== after[table])
        .map((table) => ({ table, source: before[table] ?? null, target: after[table] ?? null }))
      if (diff.length) throw permanent(`${diff.length} tabel berbeda isi antara server lama dan baru`, { code: 'DATA_MISMATCH', detail: { diff: diff.slice(0, 50) } })
      const rows = Object.values(before).reduce((a, b) => a + b, 0)
      return { message: `${Object.keys(before).length} tabel, ${rows} baris: sama`, response_body: { tables: before } }
    },
  },

  move_switch: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, target, switched } = await clustersOf(ctx)
      if (switched) return { message: `Sudah menunjuk ${target.name}` }
      await db.transaction(async (trx) => {
        await trx('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update({ cluster_id: target.id }, ctx.job.requested_by))
        // eslint-disable-next-line no-use-before-define
        await moveCount(trx, source.id, -1)
        // eslint-disable-next-line no-use-before-define
        await moveCount(trx, target.id, 1)
      })
      await cache.invalidateTenant({
        service_id: ctx.service.id,
        service_code: ctx.service.code,
        client_id: ctx.client.id,
        client_code: ctx.client.client_code,
      }, 'moved')
      await releasePool(ctx)
      return { message: `Tenant sekarang di ${target.name} (${target.host})` }
    },
    compensate: async (ctx) => {
      const { source, target, switched } = await clustersOf(ctx)
      if (!switched) return { message: 'Belum dipindah' }
      await db.transaction(async (trx) => {
        await trx('tenant_db_configs').where({ id: ctx.tenant.id }).update(stamp.update({ cluster_id: source.id }))
        // eslint-disable-next-line no-use-before-define
        await moveCount(trx, target.id, -1)
        // eslint-disable-next-line no-use-before-define
        await moveCount(trx, source.id, 1)
      })
      await cache.invalidateTenant({
        service_id: ctx.service.id,
        service_code: ctx.service.code,
        client_id: ctx.client.id,
        client_code: ctx.client.client_code,
      }, 'move_reverted')
      return { message: `Tenant dikembalikan ke ${source.name}` }
    },
  },

  move_finalize: {
    executor: 'saas-worker',
    run: async (ctx) => {
      const { source, target } = await clustersOf(ctx)
      await setStatus(ctx, previousStatus(ctx))
      await releasePool(ctx)
      const t = ctx.tenant
      return {
        message: `Pindah selesai: ${source.name} -> ${target.name}; tenant ${previousStatus(ctx)}`,
        response_body: {
          source_cluster: { id: source.id, name: source.name, host: source.host },
          target_cluster: { id: target.id, name: target.name, host: target.host },
          dump_file: dumpFile(ctx),
          cleanup_sql_on_source: [
            `DROP DATABASE ${ident(t.db_name)};`,
            `DROP ROLE ${ident(t.db_app_username)};`,
            `DROP ROLE ${ident(t.db_owner_username)};`,
          ],
        },
      }
    },
  },
}

const createdByParent = async (ctx, target) => {
  if (!ctx.job.parent_job_id) return false
  const parent = await db('provisioning_jobs').where({ id: ctx.job.parent_job_id }).first('type', 'params')
  if (!parent || parent.type !== 'move_tenant' || (parent.params || {}).target_cluster_id !== target.id) return false
  const step = await db('provisioning_steps').where({ job_id: ctx.job.parent_job_id, step_name: 'move_target_setup' }).first('status')
  return Boolean(step && step.status !== 'pending')
}

const moveCount = async (trx, clusterId, delta) => {
  const cluster = await trx('db_clusters').where({ id: clusterId }).forUpdate().first()
  const count = Math.max(0, cluster.tenant_count + delta)
  let { status } = cluster
  if (status === 'full' && count < cluster.max_tenants) status = 'active'
  if (status === 'active' && count >= cluster.max_tenants) status = 'full'
  await trx('db_clusters').where({ id: clusterId }).update(stamp.update({ tenant_count: count, status }))
}

module.exports = { steps, moveCount }
