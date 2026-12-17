/**
 * Cache tenant di Redis + channel invalidasi (multi-service).
 *
 *   tenant:{service_code}:{client_code}, tenant:{service_code}:id:{client_id} -> hasil resolve (TTL 10 menit)
 *   channel tenant-invalidate -> { service_id, service_code, client_id, client_code, reason }
 *
 * Redis bersifat best effort: jika Redis mati, resolve tetap jalan dari DB.
 */
const Redis = require('ioredis')
const config = require('../config')
const logger = require('../utils/logger')

let client

const getRedis = () => {
  if (!client) {
    client = new Redis(config.redis.url, {
      enableOfflineQueue: true,
      commandTimeout: 2000,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 500, 5000),
    })
    client.on('error', (err) => logger.warn(`Redis: ${err.message}`))
  }
  return client
}

const keys = {
  byCode: (serviceCode, code) => `tenant:${serviceCode}:${code}`,
  byId: (serviceCode, id) => `tenant:${serviceCode}:id:${id}`,
}

const getTenant = async ({ serviceCode, code, id }) => {
  try {
    const key = code ? keys.byCode(serviceCode, code) : keys.byId(serviceCode, id)
    const raw = await getRedis().get(key)
    return raw ? JSON.parse(raw) : null
  } catch (err) {
    logger.warn(`Redis get gagal: ${err.message}`)
    return null
  }
}

const setTenant = async (tenant) => {
  try {
    const value = JSON.stringify(tenant)
    const ttl = config.redis.tenantTtlSeconds
    await getRedis().multi()
      .set(keys.byCode(tenant.service_code, tenant.client_code), value, 'EX', ttl)
      .set(keys.byId(tenant.service_code, tenant.client_id), value, 'EX', ttl)
      .exec()
  } catch (err) {
    logger.warn(`Redis set gagal: ${err.message}`)
  }
}

/** Hapus cache + beri tahu api-kind-saas untuk menutup pool tenant */
const invalidateTenant = async ({
  service_id, service_code, client_id, client_code,
}, reason) => {
  try {
    const redis = getRedis()
    if (service_code) {
      await redis.del(keys.byCode(service_code, client_code), keys.byId(service_code, client_id))
    }
    await redis.publish(config.redis.invalidateChannel, JSON.stringify({
      service_id: service_id || null,
      service_code: service_code || null,
      client_id,
      client_code,
      reason,
    }))
  } catch (err) {
    logger.warn(`Invalidasi cache tenant ${service_code || '*'}:${client_code} gagal: ${err.message}`)
  }
}

/** Invalidate cache untuk banyak service milik satu client sekaligus */
const invalidateClientServices = async ({ client_id, client_code }, services, reason) => {
  await Promise.all(services.map((s) => invalidateTenant({
    service_id: s.id || s.service_id,
    service_code: s.code || s.service_code,
    client_id,
    client_code,
  }, reason)))
}

const ping = async () => (await getRedis().ping()) === 'PONG'

const close = async () => {
  if (client) await client.quit().catch(() => client.disconnect())
  client = undefined
}

module.exports = {
  getTenant, setTenant, invalidateTenant, invalidateClientServices, ping, close,
}
