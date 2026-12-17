const {
  Joi, idParam, sortBy, listSchema,
} = require('../../utils/validation')

const STATUSES = ['active', 'full', 'maintenance', 'disabled']

const fields = {
  name: Joi.string().max(100),
  host: Joi.string().hostname().max(255),
  port: Joi.number().integer().min(1).max(65535),
  pooler_host: Joi.string().hostname().max(255).allow(null, ''),
  pooler_port: Joi.number().integer().min(1).max(65535).allow(null),
  admin_secret_ref: Joi.string().pattern(/^[A-Z][A-Z0-9_]{1,200}$/).allow(null, '')
    .messages({ 'string.pattern.base': 'admin_secret_ref harus huruf besar/angka/underscore, mis. CLUSTER_PG_PROD_01' }),
  admin_username: Joi.string().max(100).allow(null, ''),
  admin_password: Joi.string().min(1).max(255).allow(null, ''),
  admin_database: Joi.string().max(63).default('postgres'),
  use_ssl: Joi.boolean().default(false),
  max_tenants: Joi.number().integer().min(1),
  status: Joi.string().valid(...STATUSES),
  is_default: Joi.boolean(),
}

const list = listSchema({
  ...sortBy,
  status: Joi.string().valid(...STATUSES).empty(''),
})

const create = Joi.object({
  ...fields,
  name: fields.name.required(),
  host: fields.host.required(),
}).custom((value, helpers) => {
  const hasRef = Boolean(value.admin_secret_ref)
  const hasDirect = Boolean(value.admin_username && value.admin_password)
  if (!hasRef && !hasDirect) {
    return helpers.message('Wajib mengisi admin_username + admin_password ATAU admin_secret_ref')
  }
  return value
})

const update = Joi.object(fields).min(1)

module.exports = {
  idParam, list, create, update,
}
