exports.up = async (knex) => {
  await knex.schema.alterTable('backup_configs', (t) => {
    t.boolean('wa_notify_enabled').notNullable().defaultTo(false)
    t.text('wa_waha_url').nullable()
    t.text('wa_waha_api_key_enc').nullable()
    t.string('wa_waha_session', 64).notNullable().defaultTo('default')
    t.string('wa_target_chat_id', 120).nullable()
  })
}

exports.down = async (knex) => {
  await knex.schema.alterTable('backup_configs', (t) => {
    t.dropColumn('wa_notify_enabled')
    t.dropColumn('wa_waha_url')
    t.dropColumn('wa_waha_api_key_enc')
    t.dropColumn('wa_waha_session')
    t.dropColumn('wa_target_chat_id')
  })
}
