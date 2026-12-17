/**
 * Dokumen OpenAPI api-saas (Multi-Service SaaS Control Plane).
 * Disajikan di /documentation (UI) dan /documentation.json (raw).
 */
const pkg = require('../../package.json')

const info = {
  title: 'api-saas Documentation',
  version: pkg.version,
  description: `
Multi-Service SaaS Control Plane Boilerplate: mengelola banyak service **api-kind-saas** (HRIS, POS, Inventory, Logistics, dll.),
client/tenant, plan & subscription per service, registry cluster PostgreSQL, database terisolasi per pasangan (client, service),
dan worker provisioning lewat RabbitMQ.

### Arsitektur Multi-Service & Multi-DB
- Satu **Service** (\`/services\`) merepresentasikan satu aplikasi \`api-kind-saas\` dengan \`internal_url\` dan \`db_prefix\` sendiri.
- Satu **Client** (\`/clients\`) dapat memiliki banyak service, masing-masing dengan database PostgreSQL sendiri (\`<db_prefix>_<client_code>\`) dan subscription sendiri.
- **api-kind-saas** me-resolve konfigurasi DB tenant melalui \`GET /internal/services/{service_code}/tenants/{client_code}/resolve\`.
`,
  contact: { name: 'Platform Engineering' },
}

const servers = [
  { url: '/api/v1', description: 'Server ini' },
  ...(process.env.SWAGGER_GATEWAY_URL ? [{ url: process.env.SWAGGER_GATEWAY_URL, description: 'Gateway server' }] : []),
]

// Import schemas
const commonSchema = require('./schema/common')
const authSchema = require('./schema/auth')
const adminUserSchema = require('./schema/admin_users')
const serviceSchema = require('./schema/services')
const planSchema = require('./schema/plans')
const clusterSchema = require('./schema/clusters')
const clientSchema = require('./schema/clients')
const subscriptionSchema = require('./schema/subscriptions')
const provisioningSchema = require('./schema/provisioning')
const migrationSchema = require('./schema/migrations')
const internalSchema = require('./schema/internal')
const healthSchema = require('./schema/health')

// Import paths
const healthPaths = require('./path/health')
const authPaths = require('./path/auth')
const adminUserPaths = require('./path/admin_users')
const servicePaths = require('./path/services')
const planPaths = require('./path/plans')
const clusterPaths = require('./path/clusters')
const clientPaths = require('./path/clients')
const subscriptionPaths = require('./path/subscriptions')
const provisioningPaths = require('./path/provisioning')
const migrationPaths = require('./path/migrations')
const internalPaths = require('./path/internal')

const schemas = {
  ...commonSchema,
  ...authSchema,
  ...adminUserSchema,
  ...serviceSchema,
  ...planSchema,
  ...clusterSchema,
  ...clientSchema,
  ...subscriptionSchema,
  ...provisioningSchema,
  ...migrationSchema,
  ...internalSchema,
  ...healthSchema,
}

const paths = {
  ...authPaths,
  ...adminUserPaths,
  ...servicePaths,
  ...planPaths,
  ...clusterPaths,
  ...clientPaths,
  ...subscriptionPaths,
  ...provisioningPaths,
  ...migrationPaths,
  ...internalPaths,
  ...healthPaths,
}

const tags = [
  { name: 'Auth', description: 'Login, refresh token, logout admin control plane' },
  { name: 'Admin Users', description: 'Kelola admin control plane (superadmin)' },
  { name: 'Services', description: 'Registry banyak service api-kind-saas' },
  { name: 'Plans', description: 'Paket langganan, limits, & feature flag per service' },
  { name: 'Clusters', description: 'Registry cluster PostgreSQL untuk DB tenant' },
  { name: 'Clients', description: 'Client / tenant, multi-service DB, system user, offboarding' },
  { name: 'Subscriptions', description: 'Langganan client per service' },
  { name: 'Provisioning Jobs', description: 'Pantau, retry, cleanup job saas-worker' },
  { name: 'Migrations', description: 'Rollout migrasi DB tenant per service' },
  { name: 'Internal (api-kind-saas)', description: 'Resolve tenant per service. Header X-Internal-Key' },
  { name: 'Health', description: 'Liveness & readiness' },
]

const index = {
  openapi: '3.0.3',
  info,
  servers,
  tags,
  paths,
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Access token admin dari POST /auth/login. Format: Bearer <token>',
      },
      InternalKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Internal-Key',
        description: 'INTERNAL_API_KEY (resolve biasa) atau INTERNAL_PROVISIONING_KEY (scope=provisioning).',
      },
    },
    schemas,
    responses: commonSchema.commonResponses,
    parameters: commonSchema.commonParameters,
  },
}

module.exports = { index }
