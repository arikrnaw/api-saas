const {
  Joi, uuid, idParam, pagination, sortBy, listSchema,
} = require('../../utils/validation')
const { JOB_TYPES } = require('../../lib/job-plans')

const CLIENT_STATUSES = ['active', 'suspended', 'deleted']
const TENANT_SERVICE_STATUSES = ['provisioning', 'provisioning_failed', 'active', 'suspended', 'migrating', 'deprovisioning', 'deleted']
const JOB_STATUSES = ['queued', 'running', 'success', 'failed', 'rolling_back', 'rolled_back', 'rollback_failed']

const profile = {
  name: Joi.string().max(150),
  legal_name: Joi.string().max(200).allow(null, ''),
  email: Joi.string().email({ tlds: { allow: false } }).max(150).allow(null, ''),
  phone: Joi.string().max(30).allow(null, ''),
  address: Joi.string().max(2000).allow(null, ''),
  tax_id: Joi.string().max(50).allow(null, ''),
  settings: Joi.object().unknown(true),
}

const subscriptionInput = Joi.object({
  status: Joi.string().valid('trial', 'active'),
  start_date: Joi.date().iso(),
  end_date: Joi.date().iso().allow(null),
  trial_end_date: Joi.date().iso().allow(null),
  auto_renew: Joi.boolean(),
  notes: Joi.string().max(2000).allow(null, ''),
}).default({})

const pgIdent = Joi.string().lowercase().pattern(/^[a-z][a-z0-9_]{2,62}$/)
  .messages({ 'string.pattern.base': 'Harus huruf kecil, angka, atau underscore, diawali huruf (3-63 karakter)' })

const customDbFields = {
  db_name: pgIdent.allow(null, ''),
  db_owner_username: pgIdent.allow(null, ''),
  db_owner_password: Joi.string().min(8).max(200).allow(null, ''),
  db_app_username: pgIdent.allow(null, ''),
  db_app_password: Joi.string().min(8).max(200).allow(null, ''),
  system_user_username: Joi.string().min(3).max(100).allow(null, ''),
  system_user_password: Joi.string().min(8).max(200).allow(null, ''),
}

const attachService = Joi.object({
  service_id: uuid,
  service_code: Joi.string().lowercase().max(50),
  plan_code: Joi.string().max(50).allow(null),
  subscription: subscriptionInput,
  cluster_id: uuid.allow(null),
  pool_max: Joi.number().integer().min(1).max(100),
  settings: Joi.object().unknown(true).default({}),
  ...customDbFields,
})

const clientServiceParams = Joi.object({
  id: uuid.required(),
  service_id: uuid.required(),
})

const list = listSchema({
  ...pagination,
  status: Joi.alternatives(
    Joi.string().valid(...CLIENT_STATUSES).empty(''),
    Joi.array().items(Joi.string().valid(...CLIENT_STATUSES)),
  ),
  search: Joi.string().max(100).allow(''),
  service_id: uuid.empty(''),
  service_code: Joi.string().max(50).empty(''),
  cluster_id: uuid.empty(''),
  plan_code: Joi.string().max(50).empty(''),
  sort: Joi.string().valid('created_at', 'client_code', 'name', 'status').default('created_at'),
  ...sortBy,
})

const create = Joi.object({
  client_code: Joi.string().pattern(/^[a-z0-9-]{3,30}$/).required()
    .messages({ 'string.pattern.base': 'client_code hanya huruf kecil, angka, dan tanda -, 3-30 karakter' }),
  ...profile,
  name: profile.name.required(),
  // Opsional: langsung provision 1 service (default service jika tidak diisi dan provision_default_service=true)
  service_id: uuid,
  service_code: Joi.string().lowercase().max(50),
  plan_code: Joi.string().max(50).allow(null),
  subscription: subscriptionInput,
  cluster_id: uuid.allow(null),
  pool_max: Joi.number().integer().min(1).max(100),
  ...customDbFields,
  // Atau langsung provision banyak service sekaligus
  services: Joi.array().items(attachService).min(1),
  provision_default_service: Joi.boolean().default(true),
})

const update = Joi.object(profile).min(1)

const updateStatus = Joi.object({
  status: Joi.string().valid('active', 'suspended').required(),
  reason: Joi.string().max(2000).allow(null, ''),
})

const deprovision = Joi.object({
  confirm_client_code: Joi.string().required(),
  backup: Joi.boolean().default(true),
})

const moveTenant = Joi.object({
  target_cluster_id: uuid.required(),
  confirm_client_code: Joi.string().required(),
})

const jobs = listSchema({
  ...pagination,
  ...sortBy,
  service_id: uuid.empty(''),
  type: Joi.string().valid(...JOB_TYPES).empty(''),
  status: Joi.string().valid(...JOB_STATUSES).empty(''),
})

const auditLogs = listSchema({ ...pagination, ...sortBy })

module.exports = {
  idParam,
  clientServiceParams,
  list,
  create,
  update,
  updateStatus,
  attachService,
  deprovision,
  moveTenant,
  jobs,
  auditLogs,
  TENANT_SERVICE_STATUSES,
}
