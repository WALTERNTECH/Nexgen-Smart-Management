/**
 * Brings the database schema up to date. Runs during each Vercel build (so
 * serverless cold starts don't pay for it) and can be run by hand:
 *
 *   node sms-backend/dist/scripts/syncDb.js
 */
import 'reflect-metadata'
import '@models/index'
import { connectDatabase, syncDatabase, sequelize } from '@config/db'

async function main() {
  if (!process.env.DATABASE_URL && !process.env.DB_HOST) {
    console.log('syncDb: no DATABASE_URL — skipping schema sync')
    return
  }
  await connectDatabase()
  await syncDatabase()
  await sequelize.close()
  console.log('syncDb: schema is up to date')
}

main().catch(err => {
  console.error('syncDb failed:', err)
  process.exit(1)
})
