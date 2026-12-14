/**
 * Creates (or promotes) the platform super admin — the only role that can
 * register other admins.
 *
 *   SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... SEED_ADMIN_NAME="..." \
 *     node sms-backend/dist/scripts/seedAdmin.js
 *
 * Needs DATABASE_URL (and DB_SCHEMA) like the server.
 */
import 'reflect-metadata'
import '@models/index'
import { connectDatabase, sequelize } from '@config/db'
import { User, UserRole } from '@models/User'
import bcrypt from 'bcrypt'

async function seed() {
  const email = (process.env.SEED_ADMIN_EMAIL ?? '').toLowerCase().trim()
  const password = process.env.SEED_ADMIN_PASSWORD ?? ''
  const fullName = process.env.SEED_ADMIN_NAME ?? 'Platform Admin'
  if (!email || password.length < 8) {
    throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (8+ characters)')
  }

  await connectDatabase()

  const existing = await User.findOne({ where: { email } })
  if (existing) {
    await existing.update({ role: UserRole.SUPER_ADMIN, is_active: true })
    console.log(`Existing user ${email} is now super_admin (password unchanged)`)
  } else {
    await User.create({
      email,
      password_hash: await bcrypt.hash(password, 12),
      full_name: fullName,
      role: UserRole.SUPER_ADMIN,
      is_active: true,
    })
    console.log(`Super admin created: ${email}`)
  }
  await sequelize.close()
}

seed().catch(err => {
  console.error('Seed failed:', err)
  process.exit(1)
})
