export enum UserRole {
  AGENT = 'agent',
  OWNER = 'owner',
  ADMIN = 'admin',
  SUPER_ADMIN = 'super_admin',
}

export interface JwtPayload {
  id: string
  agentId?: string
  role: UserRole
  email: string
  /** The user's token_version when signed: a password or email change raises it */
  tv?: number
  iat?: number
  exp?: number
}

export interface RegisterDto {
  firstName: string
  lastName: string
  email: string
  password: string
  phone: string
  businessName: string
  officeLocation?: string | null
  idNumber?: string | null
  kraPin?: string | null
  payoutBank: string
  payoutPaybill?: string | null
  payoutAccount: string
  payoutAccountName: string
}

export interface LoginResult {
  accessToken: string
  refreshToken: string
  user: {
    id: string
    email: string
    firstName: string
    lastName: string
    role: UserRole
    agentId?: string
    /** A temporary password is in use: it must be changed before anything else */
    mustChangePassword?: boolean
  }
}
