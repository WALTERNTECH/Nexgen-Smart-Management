import { Router } from 'express'
import { authenticate } from '@middleware/authenticate'
import { listOwners, createOwner, updateOwner, inviteOwner } from '@controllers/OwnerController'

const router = Router()
router.use(authenticate)

router.get('/', listOwners)
router.post('/', createOwner)
router.patch('/:id', updateOwner)
router.post('/:id/invite', inviteOwner)

export default router
