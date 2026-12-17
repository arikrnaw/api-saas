const { Joi, uuid } = require('../../utils/validation')

const serviceCode = Joi.string().lowercase().pattern(/^[a-z0-9][a-z0-9_-]{1,49}$/)

const byCode = Joi.object({
  service_code: serviceCode,
  client_code: Joi.string().pattern(/^[a-z0-9-]{3,30}$/).required(),
})

const byId = Joi.object({
  service_code: serviceCode,
  client_id: uuid.required(),
})

const resolveQuery = Joi.object({
  scope: Joi.string().valid('default', 'provisioning').default('default'),
  service_code: serviceCode,
})

module.exports = { byCode, byId, resolveQuery }
