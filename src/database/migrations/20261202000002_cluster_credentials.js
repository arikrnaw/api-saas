/**
 * Tambah kolom kredensial admin terenkripsi (opsional) di db_clusters
 * supaya cluster PostgreSQL baru bisa ditambahkan langsung dari UI tanpa edit .env worker.
 * Jika admin_username & admin_password_enc kosong, worker tetap fallback ke admin_secret_ref di .env.
 */
exports.up = async (knex) => {
  await knex.schema.alterTable('db_clusters', (t) => {
    t.string('admin_username', 100)
    t.text('admin_password_enc')
    t.string('admin_database', 63).notNullable().defaultTo('postgres')
    t.boolean('use_ssl').notNullable().defaultTo(false)
  })
  await knex.raw('ALTER TABLE db_clusters ALTER COLUMN admin_secret_ref DROP NOT NULL')
}

exports.down = async (knex) => {
  await knex.schema.alterTable('db_clusters', (t) => {
    t.dropColumn('admin_username')
    t.dropColumn('admin_password_enc')
    t.dropColumn('admin_database')
    t.dropColumn('use_ssl')
  })
}
