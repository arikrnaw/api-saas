const jwt = require('jsonwebtoken')
const { Server } = require('socket.io')
const { io: createUpstreamSocket } = require('socket.io-client')
const config = require('../config')
const db = require('../database')
const { alive } = require('../database')
const { decrypt } = require('./crypto')
const logger = require('../utils/logger')

let io = null
let monitorNsp = null
const upstreamBridges = new Map() // serviceId -> { socket, viewers: Set<string>, lastSnapshot, lastPresence }

const resolveProvisioningKey = (service) => {
  if (service?.provisioning_key_enc) return decrypt(service.provisioning_key_enc)
  return config.internal.provisioningKey
}

const resolveServiceSocketUrl = (service) => {
  const { origin } = new URL(String(service.internal_url))
  return `${origin}/internal-monitor`
}

const detachViewerFromService = (serviceId, socketId) => {
  const bridge = upstreamBridges.get(serviceId)
  if (!bridge) return
  bridge.viewers.delete(socketId)
  if (bridge.viewers.size === 0) {
    bridge.socket.disconnect()
    upstreamBridges.delete(serviceId)
    logger.info(`[monitor-bridge] closed upstream socket for service ${serviceId}`)
  }
}

const attachViewerToService = async (serviceId, viewerSocket) => {
  const room = `service:${serviceId}`
  viewerSocket.join(room)

  const existing = upstreamBridges.get(serviceId)
  if (existing) {
    existing.viewers.add(viewerSocket.id)
    viewerSocket.emit('monitor:upstream-status', {
      service_id: serviceId,
      connected: existing.socket.connected,
    })
    if (existing.lastSnapshot) viewerSocket.emit('monitor:snapshot', existing.lastSnapshot)
    if (existing.lastPresence) viewerSocket.emit('monitor:presence', existing.lastPresence)
    return
  }

  const service = await alive(db('services')).where({ id: serviceId }).first()
  if (!service) {
    viewerSocket.emit('monitor:upstream-status', {
      service_id: serviceId,
      connected: false,
      error: 'Service tidak ditemukan',
    })
    return
  }

  const upstreamUrl = resolveServiceSocketUrl(service)
  const internalKey = resolveProvisioningKey(service)
  const upstream = createUpstreamSocket(upstreamUrl, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: { internalKey },
    reconnectionDelay: 2000,
    reconnectionDelayMax: 15000,
  })

  const bridge = {
    socket: upstream,
    viewers: new Set([viewerSocket.id]),
    lastSnapshot: null,
    lastPresence: null,
  }
  upstreamBridges.set(serviceId, bridge)

  upstream.on('connect', () => {
    logger.info(`[monitor-bridge] connected upstream to ${service.code} (${upstreamUrl})`)
    monitorNsp.to(room).emit('monitor:upstream-status', { service_id: serviceId, connected: true })
  })

  upstream.on('disconnect', (reason) => {
    monitorNsp.to(room).emit('monitor:upstream-status', {
      service_id: serviceId,
      connected: false,
      reason,
    })
  })

  upstream.on('connect_error', (err) => {
    monitorNsp.to(room).emit('monitor:upstream-status', {
      service_id: serviceId,
      connected: false,
      error: err.message,
    })
  })

  upstream.on('monitor:snapshot', (data) => {
    bridge.lastSnapshot = data
    monitorNsp.to(room).emit('monitor:snapshot', data)
  })

  upstream.on('monitor:request', (entry) => {
    monitorNsp.to(room).emit('monitor:request', entry)
  })

  upstream.on('monitor:presence', (presence) => {
    bridge.lastPresence = presence
    monitorNsp.to(room).emit('monitor:presence', presence)
  })

  upstream.on('monitor:settings', (settings) => {
    monitorNsp.to(room).emit('monitor:settings', settings)
  })
}

const init = (httpServer) => {
  if (io) return io

  io = new Server(httpServer, {
    path: '/socket.io',
    cors: {
      origin: config.app.corsOrigins?.includes('*') ? '*' : (config.app.corsOrigins || '*'),
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  })

  monitorNsp = io.of('/monitor')
  monitorNsp.use((socket, next) => {
    const token = socket.handshake.auth?.token || ''
    if (!token) return next(new Error('UNAUTHORIZED'))
    try {
      const payload = jwt.verify(String(token), config.jwt.accessSecret, { algorithms: ['HS256'] })
      if (payload.typ !== 'access') return next(new Error('UNAUTHORIZED'))
      // eslint-disable-next-line no-param-reassign
      socket.admin = payload
      return next()
    } catch {
      return next(new Error('UNAUTHORIZED'))
    }
  })

  monitorNsp.on('connection', (socket) => {
    const subscribedServices = new Set()

    socket.on('monitor:subscribe', async ({ serviceId } = {}) => {
      if (!serviceId || typeof serviceId !== 'string') return
      subscribedServices.add(serviceId)
      try {
        await attachViewerToService(serviceId, socket)
      } catch (err) {
        socket.emit('monitor:upstream-status', {
          service_id: serviceId,
          connected: false,
          error: err.message,
        })
      }
    })

    socket.on('monitor:unsubscribe', ({ serviceId } = {}) => {
      if (!serviceId) return
      socket.leave(`service:${serviceId}`)
      subscribedServices.delete(serviceId)
      detachViewerFromService(serviceId, socket.id)
    })

    socket.on('disconnect', () => {
      subscribedServices.forEach((serviceId) => detachViewerFromService(serviceId, socket.id))
      subscribedServices.clear()
    })
  })

  logger.info('Socket.IO monitor bridge initialized (/monitor)')
  return io
}

const broadcastDeployment = (record) => {
  if (!monitorNsp || !record) return
  monitorNsp.emit('deployment:update', record)
}

const close = async () => {
  upstreamBridges.forEach((b) => b.socket.disconnect())
  upstreamBridges.clear()
  if (io) {
    await new Promise((resolve) => {
      io.close(() => resolve())
    })
    io = null
    monitorNsp = null
  }
}

module.exports = { init, close, broadcastDeployment }
