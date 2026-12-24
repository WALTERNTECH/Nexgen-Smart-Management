import { Request, Response, NextFunction } from 'express'
import { AuthService } from '@services/AuthService'
import { LoginResult } from '@shared-types/auth.types'

const svc = new AuthService()

export class AuthController {
  register = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await svc.register(req.body)
      if ('codeRequired' in result) { res.status(202).json({ success: true, data: result }); return }
      this.signedIn(res, result, 201)
    } catch (err) { next(err) }
  }

  login = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { email, password } = req.body
      const result = await svc.login(email, password)
      if ('codeRequired' in result) { res.json({ success: true, data: result }); return }
      this.signedIn(res, result)
    } catch (err) { next(err) }
  }

  /** The emailed code: finishes a sign-in, a sign-up or an email change. */
  verifyCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      this.signedIn(res, await svc.verifyCode(req.body?.ticket, req.body?.code))
    } catch (err) { next(err) }
  }

  resendCode = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ success: true, data: await svc.resendCode(req.body?.ticket, req.body?.text) })
    } catch (err) { next(err) }
  }

  private signedIn(res: Response, result: LoginResult, status = 200): void {
    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true, secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict', maxAge: 30 * 24 * 60 * 60 * 1000,
    })
    res.status(status).json({ success: true, data: { accessToken: result.accessToken, user: result.user } })
  }

  refresh = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = req.cookies?.refreshToken || req.body?.refreshToken
      if (!token) { res.status(401).json({ success: false, message: 'Refresh token required' }); return }
      const result = await svc.refresh(token)
      res.json({ success: true, data: result })
    } catch (err) { next(err) }
  }

  logout = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await svc.logout(req.user!.id)
      res.clearCookie('refreshToken')
      res.json({ success: true, message: 'Logged out' })
    } catch (err) { next(err) }
  }

  me = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = await svc.getMe(req.user!.id)
      res.json({ success: true, data: user })
    } catch (err) { next(err) }
  }

  forgotPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await svc.forgotPassword(req.body?.identifier ?? req.body?.email ?? req.body?.phone)
      res.json({ success: true, data })
    } catch (err) { next(err) }
  }

  resetPassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      await svc.resetPassword(req.body?.identifier, req.body?.code, req.body?.newPassword)
      res.json({ success: true, message: 'Password changed — sign in with your new password' })
    } catch (err) { next(err) }
  }

  changePassword = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { currentPassword, newPassword } = req.body
      const data = await svc.changePassword(req.user!.id, currentPassword, newPassword)
      res.json({ success: true, message: 'Password updated — other devices were signed out', data })
    } catch (err) { next(err) }
  }

  changeEmail = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const data = await svc.changeEmail(req.user!.id, req.body?.password, req.body?.email)
      res.json({ success: true, message: 'codeRequired' in data ? 'Enter the code we sent to the new address' : 'Email changed', data })
    } catch (err) { next(err) }
  }

  changePhone = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.json({ success: true, data: await svc.changePhone(req.user!.id, req.body?.password, req.body?.phone) })
    } catch (err) { next(err) }
  }
}

export async function registerAdmin(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction): Promise<void> {
  try {
    const data = await svc.registerAdmin(req.body)
    res.status(201).json({ success: true, data })
  } catch (err) { next(err) }
}
