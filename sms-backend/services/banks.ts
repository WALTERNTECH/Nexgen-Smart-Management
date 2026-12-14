/**
 * Banks an agent can be paid out to. The payout is an M-Pesa business
 * payment to the bank's paybill with the agent's account number as the
 * account reference — the same route as "Pay Bill → bank → account no."
 * Agents should confirm the paybill with their bank; "other" lets them
 * enter any paybill directly.
 */
export const BANKS: Array<{ code: string; name: string; paybill: string }> = [
  { code: 'equity', name: 'Equity Bank', paybill: '247247' },
  { code: 'kcb', name: 'KCB Bank', paybill: '522522' },
  { code: 'coop', name: 'Co-operative Bank', paybill: '400200' },
  { code: 'ncba', name: 'NCBA Bank', paybill: '880100' },
  { code: 'absa', name: 'Absa Bank Kenya', paybill: '303030' },
  { code: 'stanbic', name: 'Stanbic Bank', paybill: '600100' },
  { code: 'stanchart', name: 'Standard Chartered', paybill: '329329' },
  { code: 'im', name: 'I&M Bank', paybill: '542542' },
  { code: 'dtb', name: 'Diamond Trust Bank', paybill: '516600' },
  { code: 'family', name: 'Family Bank', paybill: '222111' },
]

export function bankByCode(code: string | null | undefined) {
  return BANKS.find(b => b.code === code) ?? null
}
