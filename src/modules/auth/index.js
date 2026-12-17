const router = require('express').Router()
const { authenticate } = require('../../middlewares/auth')
const { authLimiter } = require('../../middlewares/rate-limit')
const { validate } = require('../../middlewares/validate')
const schema = require('./validation')
const controller = require('./controller')

/**
 * @route   POST /api/v1/auth/login
 * @desc    Login admin -> access/refresh token, atau challenge OTP email jika diaktifkan
 * @access  Public (rate limit)
 */
router.post('/login', authLimiter, validate({ body: schema.login }), controller.login)

/**
 * @route   POST /api/v1/auth/verify-otp
 * @desc    Verifikasi kode OTP email untuk menyelesaikan login
 * @access  Public (rate limit)
 */
router.post('/verify-otp', authLimiter, validate({ body: schema.verifyOtp }), controller.verifyOtp)

/**
 * @route   POST /api/v1/auth/resend-otp
 * @desc    Kirim ulang kode OTP email
 * @access  Public (rate limit)
 */
router.post('/resend-otp', authLimiter, validate({ body: schema.resendOtp }), controller.resendOtp)

/**
 * @route   POST /api/v1/auth/refresh
 * @desc    Tukar refresh token (rotasi: token lama dicabut)
 * @access  Public (rate limit)
 */
router.post('/refresh', authLimiter, validate({ body: schema.refresh }), controller.refresh)

/**
 * @route   POST /api/v1/auth/logout
 * @desc    Cabut refresh token
 * @access  Admin
 */
router.post('/logout', authenticate, validate({ body: schema.refresh }), controller.logout)

/**
 * @route   GET /api/v1/auth/me
 * @desc    Profil & pengaturan keamanan admin yang login
 * @access  Admin
 */
router.get('/me', authenticate, controller.me)
router.patch('/me', authenticate, validate({ body: schema.updateMe }), controller.updateMe)
router.post('/change-password', authenticate, validate({ body: schema.changePassword }), controller.changePassword)

module.exports = router
