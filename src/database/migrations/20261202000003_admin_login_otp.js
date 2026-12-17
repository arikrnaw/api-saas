exports.up = async (knex) => {
  await knex.schema.alterTable('admin_users', (t) => {
    t.boolean('login_otp_enabled').notNullable().defaultTo(false)
  })

  await knex.schema.createTable('admin_login_otps', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.uuid('admin_user_id').notNullable().references('id').inTable('admin_users').onDelete('CASCADE')
    t.text('code_hash').notNullable()
    t.text('challenge_hash').notNullable().unique()
    t.integer('attempts').notNullable().defaultTo(0)
    t.integer('max_attempts').notNullable().defaultTo(5)
    t.timestamp('expires_at', { useTz: true }).notNullable()
    t.timestamp('used_at', { useTz: true }).nullable()
    t.timestamp('last_sent_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.string('ip_address', 45).nullable()
    t.string('user_agent', 255).nullable()
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())

    t.index(['admin_user_id', 'created_at'], 'idx_admin_login_otps_user')
  })
}

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('admin_login_otps')
  await knex.schema.alterTable('admin_users', (t) => {
    t.dropColumn('login_otp_enabled')
  })
}
