/**
 * Error aplikasi. Lempar AppError dari service/controller, error handler
 * akan mengubahnya menjadi format kontrak:
 *
 * { "success": false, "error": { "code", "message", "http_status", "details" } }
 */

const ERROR_STATUS = {
  BAD_REQUEST: 400,
  VALIDATION_ERROR: 422,
  UNAUTHORIZED: 401,
  TOKEN_EXPIRED: 401,
  INVALID_CREDENTIALS: 401,
  INVALID_REFRESH_TOKEN: 401,
  INVALID_INTERNAL_KEY: 401,
  INVALID_OTP: 401,
  OTP_EXPIRED: 401,
  OTP_TOO_MANY_ATTEMPTS: 429,
  OTP_RESEND_COOLDOWN: 429,
  MAIL_NOT_CONFIGURED: 503,
  MAIL_SEND_FAILED: 502,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  ROUTE_NOT_FOUND: 404,
  CLIENT_NOT_FOUND: 404,
  SERVICE_NOT_FOUND: 404,
  TENANT_SERVICE_NOT_FOUND: 404,
  TENANT_NOT_ACTIVE: 404,
  TENANT_MAINTENANCE: 503,
  CONFLICT: 409,
  INVALID_STATE: 409,
  CLIENT_CODE_TAKEN: 409,
  SERVICE_CODE_TAKEN: 409,
  SERVICE_DB_PREFIX_TAKEN: 409,
  SERVICE_IN_USE: 409,
  SERVICE_NOT_AVAILABLE: 409,
  TENANT_SERVICE_EXISTS: 409,
  EMAIL_TAKEN: 409,
  PLAN_CODE_TAKEN: 409,
  PLAN_IN_USE: 409,
  CLUSTER_NAME_TAKEN: 409,
  CLUSTER_IN_USE: 409,
  NO_CLUSTER_AVAILABLE: 409,
  CLUSTER_NOT_AVAILABLE: 409,
  JOB_ALREADY_RUNNING: 409,
  JOB_NOT_RETRYABLE: 409,
  CANNOT_DELETE_SELF: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  UPSTREAM_ERROR: 502,
  SERVICE_UNAVAILABLE: 503,
}

class AppError extends Error {
  constructor(code, { message, details, httpStatus } = {}) {
    super(message || code)
    this.name = 'AppError'
    this.code = code
    this.customMessage = message
    this.details = details
    this.httpStatus = httpStatus || ERROR_STATUS[code] || 500
  }
}

module.exports = { AppError, ERROR_STATUS }
