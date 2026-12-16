import Joi from 'joi'

export const registerSchema = Joi.object({
  firstName: Joi.string().trim().min(2).max(50).required(),
  lastName: Joi.string().trim().min(2).max(50).required(),
  email: Joi.string().trim().email().lowercase().required(),
  password: Joi.string().min(8).max(72).required()
    .messages({ 'string.min': 'Password must be at least 8 characters' }),
  // Normalised and checked as a Kenyan mobile number in the service
  phone: Joi.string().trim().max(20).required(),
  businessName: Joi.string().trim().min(2).max(100).required()
    .messages({ 'any.required': 'Enter your agency or business name' }),
  officeLocation: Joi.string().trim().max(120).allow('', null),
  idNumber: Joi.string().trim().pattern(/^[0-9]{6,10}$/).allow('', null)
    .messages({ 'string.pattern.base': 'ID number must be 6 to 10 digits' }),
  kraPin: Joi.string().trim().uppercase().pattern(/^[AP][0-9]{9}[A-Z]$/).allow('', null)
    .messages({ 'string.pattern.base': 'KRA PIN looks like A123456789B' }),
  payoutBank: Joi.string().trim().max(40).required()
    .messages({ 'any.required': 'Choose the bank your rent payouts go to' }),
  payoutPaybill: Joi.string().trim().pattern(/^[0-9]{5,7}$/).allow('', null),
  payoutAccount: Joi.string().trim().pattern(/^[0-9A-Za-z-]{5,30}$/).required()
    .messages({ 'string.pattern.base': 'Enter the bank account number (5 to 30 characters)' }),
  payoutAccountName: Joi.string().trim().min(2).max(120).required(),
})

export const loginSchema = Joi.object({
  email: Joi.string().email().lowercase().required(),
  password: Joi.string().required(),
})

export const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().allow('').default(''),
  newPassword: Joi.string().min(8).max(72).required()
    .messages({ 'string.min': 'New password must be at least 8 characters' }),
})
