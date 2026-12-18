const Joi = require('joi')

const webhook = Joi.object({
  run_id: Joi.string().trim().max(80).allow('', null),
  service_code: Joi.string().trim().min(1).max(80)
    .required(),
  repo: Joi.string().trim().min(1).max(120)
    .required(),
  component: Joi.string().valid('api', 'ui', 'worker').default('api'),
  status: Joi.string().valid('building', 'success', 'failed').required(),
  branch: Joi.string().trim().max(80).default('main'),
  commit_sha: Joi.string().trim().max(64).allow('', null),
  commit_message: Joi.string().trim().max(1000).allow('', null),
  actor: Joi.string().trim().max(120).allow('', null),
  run_url: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(1000)
    .allow('', null),
  error_message: Joi.string().trim().max(1000).allow('', null),
  duration_ms: Joi.number().integer().min(0).allow(null),
  notify_whatsapp: Joi.boolean().default(true),
})

const list = Joi.object({
  service_code: Joi.string().trim().max(80).allow(''),
  repo: Joi.string().trim().max(120).allow(''),
  limit: Joi.number().integer().min(1).max(50)
    .default(20),
})

module.exports = { webhook, list }
