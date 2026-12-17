const {
  Joi, uuid, idParam, sortBy, listSchema,
} = require('../../utils/validation')

const fields = {
  name: Joi.string().max(100),
  max_users: Joi.number().integer().min(0).allow(null),
  limits: Joi.object().unknown(true),
  features: Joi.object().unknown(true),
  price_monthly: Joi.number().min(0).precision(2),
  is_active: Joi.boolean(),
  is_default: Joi.boolean(),
}

const list = listSchema({
  ...sortBy,
  service_id: uuid,
  service_code: Joi.string().max(50),
  is_active: Joi.boolean(),
})

const create = Joi.object({
  service_id: uuid,
  service_code: Joi.string().max(50),
  code: Joi.string().pattern(/^[a-z0-9_-]{2,50}$/).required(),
  ...fields,
  name: fields.name.required(),
})

const update = Joi.object(fields).min(1)

module.exports = {
  idParam, list, create, update,
}
