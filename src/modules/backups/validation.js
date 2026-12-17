const Joi = require('joi')

const updateConfig = Joi.object({
  enabled: Joi.boolean(),
  schedule_frequency: Joi.string().valid('daily', 'weekly', 'monthly'),
  schedule_day: Joi.number().integer().min(0).max(6),
  schedule_day_of_month: Joi.number().integer().min(1).max(28),
  schedule_hour: Joi.number().integer().min(0).max(23),
  schedule_minute: Joi.number().integer().min(0).max(59),
  databases: Joi.array().items(Joi.string().trim().min(1).max(120)).max(50),
  retention_count: Joi.number().integer().min(1).max(52),
  gdrive_folder_name: Joi.string().trim().min(1).max(120),
  gdrive_folder_id: Joi.string().trim().max(255).allow('', null),
  gdrive_client_id: Joi.string().trim().max(500).allow('', null),
  gdrive_client_secret: Joi.string().trim().max(500).allow('', null),
  gdrive_redirect_uri: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500)
    .allow('', null),
  wa_notify_enabled: Joi.boolean(),
  wa_waha_url: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500)
    .allow('', null),
  wa_waha_api_key: Joi.string().trim().max(500).allow('', null),
  wa_waha_session: Joi.string().trim().max(64).allow('', null),
  wa_target_chat_id: Joi.string().trim().max(120).allow('', null),
}).min(1)

const triggerRun = Joi.object({
  database: Joi.string().trim().min(1).max(120)
    .allow('', null),
})

const listRuns = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100)
    .default(20),
  database: Joi.string().trim().max(120).allow(''),
  status: Joi.string().valid('running', 'success', 'failed').allow(''),
})

const idParam = Joi.object({
  id: Joi.string().uuid().required(),
})

const deleteRunQuery = Joi.object({
  delete_from_drive: Joi.boolean().default(false),
})

module.exports = {
  updateConfig,
  triggerRun,
  listRuns,
  idParam,
  deleteRunQuery,
}
