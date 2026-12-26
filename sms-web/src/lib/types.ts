/** 'token': the tenant buys prepaid electricity, so nothing is billed */
export type Utility = 'none' | 'metered' | 'flat' | 'token'

export interface GuideStep { id: string; title: string; text: string; points: string[]; link: { label: string; to: string } }

export interface Owner {
  id: string; full_name: string; phone: string; email?: string | null; mpesa_number?: string | null
  created_at: string; properties?: Array<{ id: string; name: string }>
  /** True until the landlord has opened their portal link and chosen a password */
  must_change_password?: boolean; last_login_at?: string | null
}

export interface RentTier { id: string; name: string; rent_amount: number; sort_order: number }
export interface Unit { id: string; unit_number: string; status: 'occupied' | 'vacant'; floor: string | null; unit_type_group_id: string | null; electricity_meter?: string | null; electricity_token?: boolean }

export interface Property {
  id: string; name: string; location: string; default_rent: number; is_active: boolean; pay_code: string | null
  rent_due_day: number; late_fee: number
  water_billing: Utility; water_rate: number; electricity_billing: Utility; electricity_rate: number; service_charge: number
  owner?: { id: string; full_name: string; phone: string; email?: string | null }
  units?: Unit[]; unit_type_groups?: RentTier[]
  created_at: string
}

export type BoardStatus = 'paid' | 'partial' | 'unpaid' | 'vacant'
export interface BoardUnit {
  unit_id: string; unit_number: string; account: string; floor: string | null; rent_type: string; rent: number
  rent_due: number; brought_forward: number; amount_paid: number; balance: number; credit: number
  breakdown: Record<string, number> | null; last_paid_at: string | null; status: BoardStatus
  months_ahead: number; paid_through: string | null
  power_token?: boolean; electricity_meter?: string | null
  tenant: { id: string; name: string; phone: string; move_in: string; moving_out: string | null } | null
}
export interface Board {
  property: { id: string; name: string; pay_code: string | null }
  period: { month: number; year: number }
  summary: { total_units: number; paid: number; partial: number; unpaid: number; vacant: number; total_expected: number; total_collected: number; total_arrears: number }
  units: BoardUnit[]
}

export interface Tenant {
  id: string; unit_id: string; full_name: string; phone: string; email: string | null; national_id: string | null
  emergency_contact: string | null; lease_start: string; lease_end: string | null
  deposit_amount: number; deposit_paid: boolean; opening_balance: number; is_active: boolean
  move_out_date: string | null; deposit_refunded: number | null; move_out_note: string | null
  notice_date: string | null; planned_move_out: string | null
  created_at: string; balance: number | null
  unit?: { id: string; unit_number: string; property_id: string; electricity_meter?: string | null; electricity_token?: boolean; property?: { id: string; name: string; pay_code: string | null; electricity_billing?: Utility } }
}

export interface Paged<T> { rows: T[]; meta: { page: number; pageSize: number; total: number } }

export type PayoutStatus = 'none' | 'pending' | 'processing' | 'sent' | 'failed' | 'held'
export interface Payment {
  id: string; unit_id: string; tenant_id: string | null; property_id: string
  gross_amount: number; agent_amount: number; month: number; year: number
  payment_method: 'paybill' | 'mpesa_stk' | 'cash' | 'bank' | 'kopokopo'
  mpesa_receipt: string | null; payer_phone: string | null; payer_name: string | null; notes: string | null
  payout_status: PayoutStatus; payout_receipt: string | null; payout_error: string | null
  is_voided: boolean; voided_reason: string | null; created_at: string
  unit?: { id: string; unit_number: string }; tenant?: { id: string; full_name: string; phone: string } | null
  property?: { id: string; name: string }
}

export interface Unmatched {
  id: string; trans_id: string; amount: number; bill_ref: string | null; msisdn: string | null
  payer_name: string | null; trans_time: string | null; status: string; created_at: string
  /** Accounts the typed one probably meant */
  suggestions?: Array<{ account: string; unit: string; property: string }>
}

export interface Overview {
  period: { year: number; month: number }
  properties: number; units: number; occupied: number; owners: number; tenants: number
  expected: number; collected: number; fees: number; payment_count: number; paid_out: number; payout_pending: number
  arrears: number; tenants_owing: number; tenants_paid: number; tenants_partial: number
  unmatched_payments: number; expenses: number
  leases_expiring: Array<{ id: string; full_name: string; lease_end: string; unit: string; property: string }>
  moving_out: Array<{ id: string; full_name: string; planned_move_out: string; unit: string; property: string }>
}

export interface StatementLine {
  id: string; date: string; period: string; kind: 'charge' | 'payment'; type: string; description: string
  debit: number; credit: number; ref: string | null; balance: number
}
export interface Statement {
  tenant: { id: string; full_name: string; phone: string; email: string | null; lease_start: string; is_active: boolean; deposit_amount: number; deposit_paid: boolean }
  unit: { id: string; unit_number: string; account: string }
  property: { id: string; name: string; location: string }
  lines: StatementLine[]
  totals: { charged: number; paid: number; balance: number }
}

export interface AgentProfile {
  id: string; email: string; full_name: string; phone: string | null; role: string
  agent: {
    id: string; business_name: string; office_location: string | null; id_number: string | null; kra_pin: string | null
    payout_bank: string | null; payout_paybill: string | null; payout_account: string | null; payout_account_name: string | null
    reminder_schedule: { day1: number; day2: number; day3: number; before?: number; channels: string[] }
    reminder_name?: string | null; reminder_template_sms: string | null; reminder_template_partial: string | null; agent_fee_percent: number; report_auto_send_day: number
  }
}

export interface Bank { code: string; name: string; paybill: string }
export interface PayInfo { paybill: string; live: boolean; environment: string; stk: boolean }

export interface Report {
  id: string; property_id: string; month: number; year: number
  total_expected: number; total_collected: number; fees_total: number
  maintenance_total: number; net_to_owner: number; collection_rate: number
  owner_token: string | null; sent_at: string | null; created_at: string; updated_at: string
  property?: { id: string; name: string; location: string }
}

export interface Expense {
  id: string; property_id: string; unit_id: string | null; description: string; amount: number; month: number; year: number
  created_at: string; property?: { id: string; name: string }; unit?: { id: string; unit_number: string } | null
}

export interface ReminderLog {
  id: string; channel: string; status: 'pending' | 'delivered' | 'failed'; triggered_by: 'manual' | 'auto'
  message_body: string | null; error_message: string | null; created_at: string
  tenant?: { id: string; full_name: string; phone: string }; unit?: { id: string; unit_number: string }
}

export interface ReadingSheet {
  property: { id: string; name: string }; utility: 'water' | 'electricity'; billing: Utility; rate: number
  period: { year: number; month: number }
  units: Array<{ unit_id: string; unit_number: string; tenant: { id: string; name: string } | null; previous_reading: number | null; current_reading: number | null; amount: number | null; saved: boolean; token: boolean; meter: string | null }>
}

export type MonthStatus = 'paid' | 'partial' | 'unpaid' | 'ahead' | 'upcoming'
export interface TenantMonths {
  tenant: { id: string; full_name: string; lease_start: string; is_active: boolean }
  property: { id: string; name: string }
  monthly: number; balance: number; months_paid: number; months_ahead: number; paid_through: string | null; toward_next: number
  months: Array<{ period: string; due: number; covered: number; paid_in_month: number; status: MonthStatus }>
}

export type LeaseStatus = 'sent' | 'viewed' | 'signed' | 'cancelled'
export interface LeaseTerms {
  start_date: string; end_date: string | null; rent: number; deposit: number; term: string; notice: string
  due_day: number; late_fee: number; service_charge: number; water: string; electricity: string; paybill: string; account: string
}
export interface Lease {
  id: string; tenant_id: string; unit_id: string; property_id: string; title: string; kind: 'text' | 'pdf'; status: LeaseStatus
  start_date: string; end_date: string | null; terms: LeaseTerms
  sent_at: string | null; viewed_at: string | null; signed_at: string | null; signer_name: string | null
  link_expires_at: string | null; created_at: string
  tenant?: { id: string; full_name: string; phone: string; lease_start: string; unit: string; property: string } | null
}
export interface LeaseTemplate {
  id: string; name: string; kind: 'text' | 'pdf'; body: string | null; file_name: string | null; file_size: number | null
  created_at: string; updated_at: string
}
export interface LeasePreview { kind: 'text' | 'pdf'; title: string; terms: LeaseTerms; body: string | null; tenant: { id: string; full_name: string; phone: string; lease_start: string } }
export interface LeaseSent { lease: Lease; link: string; sms_sent: boolean; sms_error: string | null }
export interface TenantFile { id: string; title: string; kind: 'lease' | 'id' | 'other'; mime: string; file_name: string; size: number; created_at: string }
export interface TenantDocs { leases: Lease[]; files: TenantFile[] }

export type ReminderGroup = 'unpaid' | 'partial' | 'owing'
export interface ReminderPreview {
  group: ReminderGroup
  counts: { total: number; unpaid: number; partial: number; reminded_today: number }
  tenants: Array<{ tenant_id: string; name: string; phone: string; unit: string; property: string; status: 'unpaid' | 'partial'
    balance: number; paid: number; arrears: number; reminded_today: boolean; message: string }>
}
