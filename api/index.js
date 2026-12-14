// Vercel serverless entry: every request is rewritten here (see vercel.json)
// and handled by the compiled Express app in sms-backend/dist.
require('reflect-metadata')
require('../sms-backend/dist/models')
module.exports = require('../sms-backend/dist/app').default
