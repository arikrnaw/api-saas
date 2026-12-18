exports.up = async (knex) => {
  await knex.schema.createTable('uptime_monitors', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.string('name', 140).notNullable()
    t.string('target_type', 32).notNullable() // service_internal | http | ssl | postgres | disk
    t.text('target_url').nullable()
    t.uuid('service_id').nullable()
      .references('id').inTable('services')
      .onDelete('SET NULL')
    t.boolean('enabled').notNullable().defaultTo(true)
    t.integer('disk_threshold_pct').notNullable().defaultTo(85)
    t.integer('ssl_warn_days').notNullable().defaultTo(14)
    t.string('last_status', 20).notNullable().defaultTo('unknown') // up | degraded | down | unknown
    t.integer('last_latency_ms').nullable()
    t.text('last_message').nullable()
    t.jsonb('last_details').nullable()
    t.timestamp('last_checked_at', { useTz: true }).nullable()
    t.timestamp('last_alerted_at', { useTz: true }).nullable()
    t.string('last_alert_status', 20).nullable()
    t.integer('consecutive_failures').notNullable().defaultTo(0)
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())

    t.index(['enabled', 'target_type'], 'idx_uptime_monitors_enabled_type')
  })

  await knex.schema.createTable('uptime_incidents', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.uuid('monitor_id').notNullable()
      .references('id').inTable('uptime_monitors')
      .onDelete('CASCADE')
    t.string('status', 20).notNullable() // up | degraded | down
    t.string('previous_status', 20).nullable()
    t.integer('latency_ms').nullable()
    t.text('message').nullable()
    t.boolean('alert_sent').notNullable().defaultTo(false)
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())

    t.index(['monitor_id', 'created_at'], 'idx_uptime_incidents_monitor_created')
    t.index(['created_at'], 'idx_uptime_incidents_created')
  })
}

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('uptime_incidents')
  await knex.schema.dropTableIfExists('uptime_monitors')
}
