import { Router } from 'express'
import { AuthController } from '@controllers/AuthController'
import { authenticate } from '@middleware/authenticate'
import { validate } from '@middleware/validate'
import { registerSchema, loginSchema, changePasswordSchema } from '@shared-types/auth.schemas'

const router = Router()
const ctrl = new AuthController()

router.post('/register', validate(registerSchema), ctrl.register)
router.post('/login',    validate(loginSchema),    ctrl.login)
router.post('/verify-code', ctrl.verifyCode)
router.post('/resend-code', ctrl.resendCode)
router.post('/refresh',  ctrl.refresh)
router.post('/forgot-password', ctrl.forgotPassword)
router.post('/reset-password',  ctrl.resetPassword)
router.post('/logout',   authenticate, ctrl.logout)
router.get('/me',        authenticate, ctrl.me)
router.patch('/change-password', authenticate, validate(changePasswordSchema), ctrl.changePassword)
router.patch('/change-email', authenticate, ctrl.changeEmail)
router.patch('/change-phone', authenticate, ctrl.changePhone)

export default router
