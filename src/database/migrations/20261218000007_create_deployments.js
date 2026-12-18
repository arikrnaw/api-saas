exports.up = async (knex) => {
  await knex.schema.createTable('deployment_events', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'))
    t.string('run_id', 80).nullable()
    t.string('service_code', 80).notNullable()
    t.string('repo', 120).notNullable()
    t.string('component', 20).notNullable().defaultTo('api') // api | ui | worker
    t.string('status', 20).notNullable().defaultTo('building') // building | success | failed
    t.string('branch', 80).notNullable().defaultTo('main')
    t.string('commit_sha', 64).nullable()
    t.text('commit_message').nullable()
    t.string('actor', 120).nullable()
    t.text('run_url').nullable()
    t.text('error_message').nullable()
    t.timestamp('started_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.timestamp('finished_at', { useTz: true }).nullable()
    t.integer('duration_ms').nullable()
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(knex.fn.now())

    t.index(['service_code', 'started_at'], 'idx_deployment_events_service_started')
    t.index(['repo', 'run_id'], 'idx_deployment_events_repo_run')
    t.index(['status', 'started_at'], 'idx_deployment_events_status')
  })
}

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('deployment_events')
}
