/**
 * Koneksi role provisioner per cluster (HANYA dipakai proses saas-worker).
 *
 * Sumber kredensial (berurutan):
 *  1. Kolom terenkripsi di db_clusters: admin_username + admin_password_enc (AES-256-GCM)
 *  2. Fallback env worker via db_clusters.admin_secret_ref:
 *       <PREFIX>_USER, <PREFIX>_PASSWORD, <PREFIX>_DATABASE, <PREFIX>_SSL
 */
const { Client, escapeIdentifier, escapeLiteral } = require('pg')
const config = require('../config')
const { decrypt } = require('./crypto')
const { permanent } = require('./errors')

const credentials = (cluster) => {
  if (cluster.admin_username && cluster.admin_password_enc) {
    return {
      user: cluster.admin_username,
      password: decrypt(cluster.admin_password_enc),
      database: cluster.admin_database || 'postgres',
      ssl: cluster.use_ssl ? { rejectUnauthorized: false } : false,
    }
  }

  const prefix = cluster.admin_secret_ref
  const user = prefix ? process.env[`${prefix}_USER`] : undefined
  const password = prefix ? process.env[`${prefix}_PASSWORD`] : undefined
  if (!user || password === undefined) {
    throw permanent(
      prefix
        ? `Kredensial provisioner ${prefix}_USER / ${prefix}_PASSWORD tidak ada di env worker`
        : `Cluster ${cluster.name} belum memiliki kredensial admin (isi admin_username/admin_password atau admin_secret_ref)`,
      { code: 'PROVISIONER_SECRET_MISSING' },
    )
  }
  return {
    user,
    password,
    database: process.env[`${prefix}_DATABASE`] || cluster.admin_database || 'postgres',
    ssl: cluster.use_ssl || ['true', '1'].includes(String(process.env[`${prefix}_SSL`]).toLowerCase())
      ? { rejectUnauthorized: false }
      : false,
  }
}

const withAdmin = async (cluster, fn, { database } = {}) => {
  const cred = credentials(cluster)
  const client = new Client({
    host: cluster.host,
    port: cluster.port,
    user: cred.user,
    password: cred.password,
    database: database || cred.database,
    ssl: cred.ssl,
    connectionTimeoutMillis: 10000,
    application_name: `saas-worker:${config.worker.id}`,
  })
  client.on('error', () => {})
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end().catch(() => {})
  }
}

const ident = (name) => {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name || '')) {
    throw permanent(`Nama identifier tidak valid: ${name}`, { code: 'INVALID_IDENTIFIER' })
  }
  return escapeIdentifier(name)
}

const literal = (value) => escapeLiteral(String(value))

module.exports = {
  withAdmin, ident, literal, credentials,
}
