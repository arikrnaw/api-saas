/**
 * Daftar step per tipe job. Dipakai:
 *  - api-saas   : membuat baris provisioning_steps (status pending) saat job dibuat
 *  - saas-worker: mencocokkan nama step dengan implementasinya (src/worker/steps)
 */
const W = 'saas-worker'
const S = 'kind-service'

const PROVISION_STEPS = [
  ['create_roles', W],
  ['create_database', W],
  ['grant_privileges', W],
  ['run_migrations', S],
  ['run_seeders', S],
  ['verify', S],
  ['finalize', W],
]

const PLANS = {
  provision: (params = {}) => (params.cleanup_first
    ? [['cleanup_existing', W], ...PROVISION_STEPS]
    : PROVISION_STEPS),
  // repair_permissions dulu: kepemilikan objek yang berantakan dirapikan otomatis sebelum migrasi
  migrate: () => [['repair_permissions', W], ['run_migrations', S], ['finalize_migrate', W]],
  repair_permissions: () => [['repair_permissions', W], ['verify', S]],
  cleanup: () => [['drop_database', W], ['drop_roles', W], ['finalize_cleanup', W]],
  deprovision: (params = {}) => [
    ...(params.backup ? [['backup', W]] : []),
    ['revoke_connect', W],
    ['drop_database', W],
    ['drop_roles', W],
    ['finalize_deprovision', W],
  ],
  rotate_password: () => [['rotate_password', W], ['finalize_rotate', W]],
  reset_system_user: () => [['reset_system_user', S]],
  // Pindah server database (lihat src/worker/steps/move-tenant.steps.js)
  move_tenant: () => [
    ['move_prepare', W],
    ['move_freeze', W],
    ['move_dump', W],
    ['move_target_setup', W],
    ['move_restore', W],
    ['move_repair', W],
    ['move_compare', W],
    ['move_switch', W],
    ['verify', S],
    ['move_finalize', W],
  ],
}

const JOB_TYPES = Object.keys(PLANS)

/** @returns {{ step_order: number, step_name: string, executor: string }[]} */
const stepsFor = (type, params) => {
  const plan = PLANS[type]
  if (!plan) throw new Error(`Tipe job tidak dikenal: ${type}`)
  return plan(params).map(([name, executor], i) => ({ step_order: i + 1, step_name: name, executor }))
}

const ACTIVE_JOB_STATUSES = ['queued', 'running', 'rolling_back']
const FAILED_JOB_STATUSES = ['failed', 'rolled_back', 'rollback_failed']

module.exports = {
  stepsFor, JOB_TYPES, ACTIVE_JOB_STATUSES, FAILED_JOB_STATUSES,
}
