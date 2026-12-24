import { Router } from 'express'
import { authenticate } from '@middleware/authenticate'
import { getProfile, updateProfile, getStats, emailGuide } from '@controllers/AgentController'

const router = Router()
router.use(authenticate)

router.get('/profile', getProfile)
router.patch('/profile', updateProfile)
router.post('/guide/email', emailGuide)
router.get('/stats', getStats)

export default router
