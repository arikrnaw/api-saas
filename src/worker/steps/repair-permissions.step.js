const { withAdmin, ident } = require('../../lib/pg-admin')
const { permanent } = require('../../lib/errors')
const grantPrivileges = require('./grant-privileges.step')

/**
 * Rapikan kepemilikan & hak akses database tenant. Aman diulang; tidak mengubah apa pun bila sudah benar.
 *
 * Kenapa perlu: setelah restore dump / pindah server / migrasi manual memakai user lain, objek bisa dimiliki role lain
 * (mis. role app atau postgres). Role owner tenant lalu tidak "melihat" tabelnya sendiri (information_schema) dan migrasi
 * gagal, mis. "relation knex_migrations already exists".
 *
 * Langkah:
 *  1. Semua objek di schema public (tabel, view, sequence, function, enum/domain) dijadikan milik role owner tenant.
 *  2. Hak akses diterapkan ulang (step grant_privileges) + hak DML role app atas SEMUA tabel/sequence yang sudah ada.
 *
 * Role provisioner bukan superuser: objek milik superuser (mis. postgres) tidak bisa diambil alih. Step lalu gagal permanen
 * dengan daftar objek dan SQL yang perlu dijalankan superuser sekali.
 */

// Objek milik extension (mis. pgcrypto) dibiarkan
const NOT_EXTENSION = (classId, column) => `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${classId}'::regclass AND d.objid = ${column} AND d.deptype = 'e')`

const KIND_SQL = {
  r: 'TABLE', p: 'TABLE', f: 'FOREIGN TABLE', v: 'VIEW', m: 'MATERIALIZED VIEW', S: 'SEQUENCE',
}

/** Objek di public yang pemiliknya bukan role owner tenant. Sequence milik kolom identity ikut tabelnya. */
const foreignObjects = async (pg, owner) => {
  const schema = await pg.query(`
    SELECT 'schema' AS kind, 'public' AS name, r.rolname AS current_owner, r.rolsuper AS owner_is_super
    FROM pg_namespace n JOIN pg_roles r ON r.oid = n.nspowner
    WHERE n.nspname = 'public' AND r.rolname NOT IN ($1, 'pg_database_owner')`, [owner])
  const relations = await pg.query(`
    SELECT c.relkind AS kind, quote_ident(c.relname) AS name, r.rolname AS current_owner, r.rolsuper AS owner_is_super
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S') AND r.rolname <> $1
      AND NOT c.relispartition
      AND ${NOT_EXTENSION('pg_class', 'c.oid')}
      -- sequence milik kolom (serial / identity) ikut berpindah bersama tabelnya
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
        AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') AND c.relkind = 'S')
    ORDER BY CASE WHEN c.relkind = 'S' THEN 1 ELSE 0 END, c.relname`, [owner])
  const routines = await pg.query(`
    SELECT 'routine' AS kind, quote_ident(p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name,
      r.rolname AS current_owner, r.rolsuper AS owner_is_super
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles r ON r.oid = p.proowner
    WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p') AND r.rolname <> $1 AND ${NOT_EXTENSION('pg_proc', 'p.oid')}`, [owner])
  const types = await pg.query(`
    SELECT CASE WHEN t.typtype = 'd' THEN 'domain' ELSE 'type' END AS kind, quote_ident(t.typname) AS name,
      r.rolname AS current_owner, r.rolsuper AS owner_is_super
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_roles r ON r.oid = t.typowner
    WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd') AND r.rolname <> $1 AND ${NOT_EXTENSION('pg_type', 't.oid')}`, [owner])
  return [...schema.rows, ...relations.rows, ...routines.rows, ...types.rows]
}

const alterSql = (obj, ownerIdent) => {
  if (obj.kind === 'schema') return `ALTER SCHEMA public OWNER TO ${ownerIdent}`
  const keyword = KIND_SQL[obj.kind] || { routine: 'ROUTINE', domain: 'DOMAIN', type: 'TYPE' }[obj.kind]
  return `ALTER ${keyword} public.${obj.name} OWNER TO ${ownerIdent}`
}

const repairOwnership = (ctx) => withAdmin(ctx.cluster, async (pg) => {
  const t = ctx.tenant
  const owner = ident(t.db_owner_username)
  const app = ident(t.db_app_username)
  // Jangan menunggu lama bila tabel sedang dikunci transaksi panjang: gagal cepat, worker mencoba lagi
  await pg.query("SET lock_timeout = '10s'")

  const me = (await pg.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user')).rows[0]
  const isSuper = Boolean(me && me.rolsuper)
  // ALTER ... OWNER butuh keanggotaan di role pemilik lama dan role tujuan. Role owner & app dibuat provisioner sendiri.
  // Bila ditolak (role dibuat user lain), objeknya masuk daftar `blocked` di bawah.
  if (!isSuper) {
    await pg.query(`GRANT ${owner} TO CURRENT_USER`).catch(() => {})
    await pg.query(`GRANT ${app} TO CURRENT_USER`).catch(() => {})
  }
  const memberOf = async (role) => isSuper || (await pg.query("SELECT pg_has_role(current_user, $1, 'MEMBER') AS ok", [role])).rows[0].ok
  if (!(await memberOf(t.db_owner_username))) {
    throw permanent(`Provisioner bukan anggota role ${t.db_owner_username}. Jalankan sebagai superuser: GRANT ${owner} TO <user provisioner>; lalu ulangi job.`, {
      code: 'OWNERSHIP_BLOCKED', detail: { database: t.db_name },
    })
  }

  const objects = await foreignObjects(pg, t.db_owner_username)
  const fixed = []
  const blocked = []
  // eslint-disable-next-line no-restricted-syntax
  for (const obj of objects) {
    // eslint-disable-next-line no-await-in-loop
    const allowed = isSuper || (!obj.owner_is_super && await memberOf(obj.current_owner))
    if (allowed) {
      // eslint-disable-next-line no-await-in-loop
      await pg.query(alterSql(obj, owner))
      fixed.push(`${obj.name} (${obj.current_owner})`)
    } else {
      blocked.push(obj)
    }
  }

  if (blocked.length) {
    const sql = blocked.map((obj) => `${alterSql(obj, owner)};`)
    throw permanent(
      `${blocked.length} objek dimiliki role yang tidak bisa diambil alih provisioner (mis. superuser). Jalankan SQL di detail sebagai superuser pada database ${t.db_name}, lalu ulangi job.`,
      {
        code: 'OWNERSHIP_BLOCKED',
        detail: {
          database: t.db_name,
          owners: [...new Set(blocked.map((obj) => obj.current_owner))],
          sql: sql.slice(0, 200),
          more: Math.max(0, sql.length - 200),
          fixed_before_stop: fixed.length,
        },
      },
    )
  }

  return fixed
}, { database: ctx.tenant.db_name })

/** Hak DML role app atas objek yang SUDAH ada (default privileges hanya berlaku untuk objek baru). */
const grantExisting = (ctx) => withAdmin(ctx.cluster, async (pg) => {
  const app = ident(ctx.tenant.db_app_username)
  await pg.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`)
  await pg.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`)
}, { database: ctx.tenant.db_name })

module.exports = {
  name: 'repair_permissions',
  executor: 'saas-worker',

  run: async (ctx) => {
    const fixed = await repairOwnership(ctx)
    await grantPrivileges.run(ctx)
    await grantExisting(ctx)
    const message = fixed.length
      ? `${fixed.length} objek dipindah ke ${ctx.tenant.db_owner_username}; hak akses ${ctx.tenant.db_app_username} diterapkan ulang`
      : `Kepemilikan sudah benar; hak akses ${ctx.tenant.db_app_username} diterapkan ulang`
    return { message, response_body: fixed.length ? { reassigned: fixed.slice(0, 200), total: fixed.length } : undefined }
  },
}
