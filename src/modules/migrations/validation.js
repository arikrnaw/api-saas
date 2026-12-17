const {
  Joi, uuid, idParam, pagination, sortBy, listSchema,
} = require('../../utils/validation')

const statusQuery = Joi.object({
  service_id: uuid,
  service_code: Joi.string().lowercase().max(50),
})

const rollout = Joi.object({
  service_id: uuid,
  service_code: Joi.string().lowercase().max(50),
  client_ids: Joi.array().items(uuid).unique().default([]), // kosong = semua tenant active pada service ini
  target: Joi.string().max(100).default('latest'),
})

const list = listSchema({
  ...pagination,
  ...sortBy,
  service_id: uuid.empty(''),
  status: Joi.string().valid('running', 'completed', 'completed_with_errors').empty(''),
})

module.exports = {
  idParam, statusQuery, rollout, list,
}
