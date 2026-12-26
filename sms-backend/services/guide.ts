import { mpesa } from './MpesaService'
import { settlements } from './SettlementService'
import { env } from '@config/env'
import { logger } from '@config/logger'

/**
 * The guide for agents, from the first property to the landlord's statement.
 * Written once here: the welcome email carries it and the app shows it under
 * Help. Names of pages and buttons are the ones on screen, so change them
 * here when a screen changes.
 */
export interface GuideStep {
  id: string
  title: string
  text: string
  points: string[]
  /** The page this step happens on */
  link: { label: string; to: string }
}

const clock = (h: number) => (h === 0 ? 'midnight' : h === 12 ? 'midday' : h < 12 ? `${h} am` : `${h - 12} pm`)

export async function guide(): Promise<GuideStep[]> {
  const config = await mpesa.config().catch(() => null)
  const paybill = config?.source === 'console' && config.shortcode ? `Paybill ${config.shortcode}` : 'the FPESA paybill'
  const schedule = await settlements.schedule().catch((err) => { logger.warn(`Guide: ${(err as Error).message}`); return null })
  const when = schedule?.mode === 'instant'
    ? 'Your share of each payment is sent to your bank or M-Pesa as it comes in.'
    : `Your share is sent once a day, after ${clock(schedule?.hour ?? 18)}, in one transfer, so Safaricom charges you once and not on every payment.`

  return [
    {
      id: 'owner', title: 'Add the landlord',
      text: 'Every property belongs to an owner. That is who gets the monthly statement.',
      points: [
        'Open Owners and press Add owner.',
        'Enter the name and phone number. Statements go to that phone by SMS.',
        'Add an email too and the statement is emailed as well.',
      ],
      link: { label: 'Open Owners', to: '/owners' },
    },
    {
      id: 'property', title: 'Add the property and its units',
      text: 'Three short steps: details, units and rent, then billing.',
      points: [
        'Open Properties and press Add property. Choose the owner, then enter the name and location.',
        'Add each type of unit with its monthly rent and how many there are, for example 12 bedsitters at KES 6,000 numbered A1 to A12.',
        'Set the day rent is due, the late fee, and any service charge.',
        'Each property gets its own code, for example KA27. You will see it at the top of the property page.',
      ],
      link: { label: 'Open Properties', to: '/properties' },
    },
    {
      id: 'utilities', title: 'Set up water and electricity',
      text: 'Choose how each one is paid when you add the property, or later under Billing settings on the property page.',
      points: [
        'Included in rent: nothing extra is billed.',
        'Fixed amount every month: added to every tenant’s bill.',
        'By meter reading: open Water & electricity each month, type the readings and press Save & bill tenants.',
        'Prepaid tokens (electricity): tenants buy their own tokens, so nothing is billed. Save each unit’s meter number under Water & electricity so it is always at hand.',
        'If you buy tokens for a tenant, press Bill tokens next to their unit and the cost goes on their account.',
      ],
      link: { label: 'Open Water & electricity', to: '/utilities' },
    },
    {
      id: 'tenant', title: 'Move your tenants in',
      text: 'Rent is billed automatically every month from the day a tenant is added.',
      points: [
        'Open Tenants and press Add tenant. Choose the vacant unit, then enter the name, phone, move-in date and deposit.',
        'If they already owe rent, enter it under Arrears brought forward.',
        'Many tenants? Press Import and upload a spreadsheet. Every row is checked before anything is saved.',
        'Leave “Text them how to pay” ticked and the tenant gets the paybill and their account number by SMS.',
      ],
      link: { label: 'Open Tenants', to: '/tenants' },
    },
    {
      id: 'pay', title: 'Tell tenants how to pay',
      text: `Tenants pay to ${paybill}, from M-Pesa or from their bank app. The account number is the property code plus the unit.`,
      points: [
        'Unit A20 in a property with code KA27 pays to account KA27A20.',
        'From a bank app: choose Pay to M-Pesa Paybill (some apps say Lipa na M-Pesa), then enter the same paybill and account number.',
        'Every unit’s account number is on the Rent board, under the unit.',
        'To text everyone in a building at once, open the property and press Text tenants how to pay.',
        'The tenant gets a receipt by SMS as soon as the payment lands.',
      ],
      link: { label: 'Open Rent board', to: '/rent' },
    },
    {
      id: 'track', title: 'See who has paid',
      text: 'The Rent board shows every unit: billed, paid, balance and status. It updates by itself.',
      points: [
        'Paid in cash, or into your own bank account? Press Record next to the unit. It works offline too, and syncs when the internet is back.',
        'Paying a few months ahead is fine. The extra is carried forward and the coming months show as paid.',
        'Press the three dots for a tenant’s full statement, or to send an M-Pesa prompt to their phone.',
        'If a tenant types a wrong account number, the payment waits under Payments → Unmatched. Press Assign and choose the unit.',
      ],
      link: { label: 'Open Payments', to: '/payments' },
    },
    {
      id: 'payout', title: 'Get your money',
      text: when,
      points: [
        'You receive the rent less charges. They are set out in the terms at ineac.co/terms.',
        'Change your bank account or M-Pesa number under Settings → Payout account. We text and email you whenever it changes.',
      ],
      link: { label: 'Open Settings', to: '/settings#payout' },
    },
    {
      id: 'remind', title: 'Remind tenants who owe',
      text: 'Reminders go out by SMS on the days you choose, each with that tenant’s own balance and a link to pay.',
      points: [
        'Type the name tenants should see under Name on your reminders, on your dashboard. Every text to your tenants starts with it.',
        'Set the days and the wording under Settings → Rent reminders. You can also remind tenants a few days before rent is due.',
        'The tenant taps the link, sees the balance and gets the M-Pesa prompt on their phone.',
        'To send some now, open Reminders and press Send reminders. You see each message before it goes.',
        'Nobody is texted twice in the same day.',
      ],
      link: { label: 'Open Reminders', to: '/reminders' },
    },
    {
      id: 'lease', title: 'Send leases to sign by phone',
      text: 'The tenant opens a link, reads the lease and signs on their phone. The signed copy is saved on their record.',
      points: [
        'Open Leases and press Send a lease.',
        'Use the standard agreement, write your own, or upload the PDF you already use.',
        'You will see when a lease is about to end on your Dashboard.',
      ],
      link: { label: 'Open Leases', to: '/leases' },
    },
    {
      id: 'expenses', title: 'Record repairs and costs',
      text: 'Anything you pay for on the landlord’s behalf comes off their statement.',
      points: [
        'Open Expenses and press Record expense.',
        'Choose the property, what it was for, and the amount.',
      ],
      link: { label: 'Open Expenses', to: '/expenses' },
    },
    {
      id: 'report', title: 'Send the landlord’s report',
      text: 'A statement for each property is made for you every month: rent collected, fees, expenses, and what the landlord gets.',
      points: [
        'Statements go to landlords by themselves on the day set under Settings → Owner statements & fees. Set your management fee there too.',
        'To send one now, open Owner statements, choose the month and press Send to owner.',
        'Press Download PDF or Print for a paper copy, or Owner view to see what the landlord sees.',
        'Lists of tenants, properties and owners are under Records & exports.',
      ],
      link: { label: 'Open Owner statements', to: '/reports' },
    },
    {
      id: 'leave', title: 'When a tenant leaves',
      text: 'The unit is free for the next tenant and the old account stays on record.',
      points: [
        'When they give notice, open the tenant and press Record notice.',
        'On the day, press Move out and enter any deposit refunded.',
      ],
      link: { label: 'Open Tenants', to: '/tenants' },
    },
  ]
}

/** The same steps, shaped for an email. */
export async function guideSections(): Promise<Array<{ title: string; text: string; points: string[] }>> {
  return (await guide()).map(({ title, text, points }) => ({ title, text, points }))
}
