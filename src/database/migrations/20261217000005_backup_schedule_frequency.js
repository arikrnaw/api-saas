exports.up = async (knex) => {
  await knex.schema.alterTable('backup_configs', (t) => {
    t.string('schedule_frequency', 20).notNullable().defaultTo('weekly') // daily | weekly | monthly
    t.smallint('schedule_day_of_month').notNullable().defaultTo(1) // 1..28
  })
}

exports.down = async (knex) => {
  await knex.schema.alterTable('backup_configs', (t) => {
    t.dropColumn('schedule_frequency')
    t.dropColumn('schedule_day_of_month')
  })
}
