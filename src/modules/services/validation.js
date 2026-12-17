const {
  Joi, uuid, idParam, sortBy, listSchema,
} = require('../../utils/validation')

const STATUSES = ['active', 'maintenance', 'disabled']

const list = listSchema({
  ...sortBy,
  status: Joi.string().valid(...STATUSES),
  search: Joi.string().max(100),
})

const create = Joi.object({
  code: Joi.string().lowercase().pattern(/^[a-z0-9][a-z0-9_-]{1,49}$/).required(),
  name: Joi.string().max(150).required(),
  description: Joi.string().max(2000).allow(null, ''),
  internal_url: Joi.string().uri({ scheme: ['http', 'https'] }).max(500).required(),
  db_prefix: Joi.string().lowercase().pattern(/^[a-z][a-z0-9_]{1,29}$/),
  internal_api_key: Joi.string().min(8).max(500).allow(null, ''),
  provisioning_key: Joi.string().min(8).max(500).allow(null, ''),
  default_system_username: Joi.string().max(100).default('saas.support'),
  default_pool_max: Joi.number().integer().min(1).max(100).default(5),
  default_cluster_id: uuid.allow(null),
  migrate_timeout_ms: Joi.number().integer().min(1000).max(3600000).default(600000),
  seed_timeout_ms: Joi.number().integer().min(1000).max(1800000).default(120000),
  default_timeout_ms: Joi.number().integer().min(1000).max(1800000).default(120000),
  metadata: Joi.object().unknown(true).default({}),
  status: Joi.string().valid(...STATUSES).default('active'),
  is_default: Joi.boolean().default(false),
})

const update = Joi.object({
  name: Joi.string().max(150),
  description: Joi.string().max(2000).allow(null, ''),
  internal_url: Joi.string().uri({ scheme: ['http', 'https'] }).max(500),
  internal_api_key: Joi.string().min(8).max(500).allow(null, ''),
  provisioning_key: Joi.string().min(8).max(500).allow(null, ''),
  default_system_username: Joi.string().max(100),
  default_pool_max: Joi.number().integer().min(1).max(100),
  default_cluster_id: uuid.allow(null),
  migrate_timeout_ms: Joi.number().integer().min(1000).max(3600000),
  seed_timeout_ms: Joi.number().integer().min(1000).max(1800000),
  default_timeout_ms: Joi.number().integer().min(1000).max(1800000),
  metadata: Joi.object().unknown(true),
  status: Joi.string().valid(...STATUSES),
  is_default: Joi.boolean(),
}).min(1)

const tenantsList = listSchema({
  ...sortBy,
  status: Joi.string().max(30),
})

const userIdParam = Joi.object({
  id: uuid.required(),
  userId: uuid.required(),
})

module.exports = {
  idParam, userIdParam, list, create, update, tenantsList,
}
