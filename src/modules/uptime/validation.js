const Joi = require('joi')

const create = Joi.object({
  name: Joi.string().trim().min(2).max(140)
    .required(),
  target_type: Joi.string().valid('service_internal', 'http', 'ssl', 'postgres', 'disk').required(),
  target_url: Joi.string().trim().max(500).allow('', null),
  service_id: Joi.string().uuid().allow('', null),
  enabled: Joi.boolean().default(true),
  disk_threshold_pct: Joi.number().integer().min(50).max(99)
    .default(85),
  ssl_warn_days: Joi.number().integer().min(1).max(90)
    .default(14),
})

const update = Joi.object({
  name: Joi.string().trim().min(2).max(140),
  target_url: Joi.string().trim().max(500).allow('', null),
  service_id: Joi.string().uuid().allow('', null),
  enabled: Joi.boolean(),
  disk_threshold_pct: Joi.number().integer().min(50).max(99),
  ssl_warn_days: Joi.number().integer().min(1).max(90),
}).min(1)

const idParam = Joi.object({
  id: Joi.string().uuid().required(),
})

const incidentsQuery = Joi.object({
  limit: Joi.number().integer().min(1).max(100)
    .default(30),
})

module.exports = {
  create, update, idParam, incidentsQuery,
}
