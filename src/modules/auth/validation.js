const { Joi } = require('../../utils/validation')

const login = Joi.object({
  email: Joi.string().email({ tlds: { allow: false } }).max(150).required(),
  password: Joi.string().max(200).required(),
})

const verifyOtp = Joi.object({
  challenge_token: Joi.string().min(16).max(200).required(),
  code: Joi.string().trim().pattern(/^\d{6}$/).required(),
})

const resendOtp = Joi.object({
  challenge_token: Joi.string().min(16).max(200).required(),
})

const refresh = Joi.object({
  refresh_token: Joi.string().max(200).required(),
})

const updateMe = Joi.object({
  name: Joi.string().trim().min(2).max(150),
  email: Joi.string().email({ tlds: { allow: false } }).max(150),
  login_otp_enabled: Joi.boolean(),
}).min(1)

const changePassword = Joi.object({
  current_password: Joi.string().max(200).required(),
  new_password: Joi.string().min(8).max(200).required(),
})

module.exports = {
  login, verifyOtp, resendOtp, refresh, updateMe, changePassword,
}
