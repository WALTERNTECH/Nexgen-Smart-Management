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

/** The password was right (or the sign-up is complete): a code was sent and must be entered next. */
export interface CodeRequired {
  codeRequired: true
  /** Stands for this attempt; sent back with the code */
  ticket: string
  /** Where the code went, partly hidden, e.g. "ja•••@agency.co.ke" */
  sentTo: string
  via: 'email' | 'sms'
  /** A text can be sent instead when the email does not arrive */
  canText: boolean
  expiresInMinutes: number
  /** Automated tests on a *_test database only */
  devCode?: string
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
