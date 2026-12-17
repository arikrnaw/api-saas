const { ok, wrapAll } = require('../../utils/response')
const { ctxOf } = require('../../utils/context')
const service = require('./service')

const login = async (req, res) => ok(res, await service.login(req.body, ctxOf(req)))

const verifyOtp = async (req, res) => ok(res, await service.verifyOtp(req.body, ctxOf(req)))

const resendOtp = async (req, res) => ok(res, await service.resendOtp(req.body, ctxOf(req)))

const refresh = async (req, res) => ok(res, await service.refresh(req.body, ctxOf(req)))

const logout = async (req, res) => ok(res, await service.logout(req.body, ctxOf(req)))

const me = async (req, res) => ok(res, await service.me(req.actorId))

const updateMe = async (req, res) => ok(res, await service.updateMe(req.actorId, req.body, ctxOf(req)))

const changePassword = async (req, res) => ok(res, await service.changePassword(req.actorId, req.body, ctxOf(req)))

module.exports = wrapAll({
  login, verifyOtp, resendOtp, refresh, logout, me, updateMe, changePassword,
})
