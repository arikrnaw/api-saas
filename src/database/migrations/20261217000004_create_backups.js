exports.up = async (knex) => {
  await knex.schema.createTable('backup_configs', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.string('code', 40).notNullable().unique().defaultTo('default')
    t.boolean('enabled').notNullable().defaultTo(false)
    t.smallint('schedule_day').notNullable().defaultTo(0) // 0=Minggu .. 6=Sabtu
    t.smallint('schedule_hour').notNullable().defaultTo(2) // 02:00 WIB
    t.smallint('schedule_minute').notNullable().defaultTo(0)
    t.string('timezone', 64).notNullable().defaultTo('Asia/Jakarta')
    t.jsonb('databases').notNullable().defaultTo(JSON.stringify(['money_tracking', 'saas_core']))
    t.integer('retention_count').notNullable().defaultTo(8)

    t.text('gdrive_client_id').nullable()
    t.text('gdrive_client_secret_enc').nullable()
    t.text('gdrive_redirect_uri').nullable()
    t.text('gdrive_refresh_token_enc').nullable()
    t.text('gdrive_access_token_enc').nullable()
    t.timestamp('gdrive_token_expiry', { useTz: true }).nullable()
    t.string('gdrive_email', 255).nullable()
    t.string('gdrive_folder_id', 255).nullable()
    t.string('gdrive_folder_name', 255).notNullable().defaultTo('VPS Backups')

    t.string('last_scheduled_key', 32).nullable()
    t.timestamp('last_run_at', { useTz: true }).nullable()
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
  })

  await knex.schema.createTable('backup_runs', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.uuid('batch_id').notNullable()
    t.string('database_name', 120).notNullable()
    t.string('trigger_type', 20).notNullable().defaultTo('manual') // manual | scheduled
    t.uuid('triggered_by').nullable()
      .references('id').inTable('admin_users')
      .onDelete('SET NULL')
    t.string('status', 20).notNullable().defaultTo('running') // running | success | failed
    t.string('file_name', 255).nullable()
    t.bigInteger('file_size_bytes').nullable()
    t.string('drive_file_id', 255).nullable()
    t.text('drive_web_url').nullable()
    t.integer('pruned_count').notNullable().defaultTo(0)
    t.text('error_message').nullable()
    t.timestamp('started_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.timestamp('finished_at', { useTz: true }).nullable()
    t.integer('duration_ms').nullable()

    t.index(['started_at'], 'idx_backup_runs_started_at')
    t.index(['database_name', 'started_at'], 'idx_backup_runs_db_started')
    t.index(['batch_id'], 'idx_backup_runs_batch')
  })

  await knex('backup_configs').insert({
    code: 'default',
    enabled: false,
    schedule_day: 0,
    schedule_hour: 2,
    schedule_minute: 0,
    timezone: 'Asia/Jakarta',
    databases: JSON.stringify(['money_tracking', 'saas_core']),
    retention_count: 8,
    gdrive_folder_name: 'VPS Backups',
  })
}

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('backup_runs')
  await knex.schema.dropTableIfExists('backup_configs')
}
