import type { BillRow } from './bills';
import { karachiDateKey, servicePeriodLabel } from './expensePeriod';
import type { FundAddition } from './fundAdditions';
import type { BalanceSheetLiabilityPayment, BalanceSheetOpeningEntry } from './balanceSheetCalc';

export type PayableKind =
  | 'vendorBill' | 'financeAccount' | 'openingEntry'
  | 'fundAddition' | 'customerAdvance' | 'coaAccount' | 'person';

export interface PayableLedgerEntry {
  id: string;
  date: string | null;
  description: string;
  detail: string;
  amount: number;
  runningTotal: number;
}

export interface PayableItem {
  key: string;
  kind: PayableKind;
  targetId: string;
  label: string;
  category: string;
  amount: number;
  originalAmount: number;
  paidAmount: number;
  dueDate: string | null;
  startDate: string | null;
  ageDays: number | null;
  overdue: boolean;
  adminOnly: boolean;
  interShop: boolean;
  /** Person/lender owed, when known. */
  person?: string;
  /** Term loan / loan received (dashboard Loans list). */
  isLoan?: boolean;
  entries: PayableLedgerEntry[];
}

export interface PayablesInput {
  bills?: Array<BillRow & { vendorName?: string | null }>;
  financeAccounts?: any[];
  openingEntries?: BalanceSheetOpeningEntry[];
  fundAdditions?: FundAddition[];
  liabilityPayments?: BalanceSheetLiabilityPayment[];
  liabilityCharges?: any[];
  chartOfAccounts?: any[];
  coaMappings?: any[];
  customers?: any[];
  today?: string;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v: number) => Math.round(v * 100) / 100;
const day = (v?: string | null) => {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(d);
};
const age = (start: string | null, today: string) => {
  if (!start) return null;
  const ms = Date.parse(`${today}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`);
  return Number.isNaN(ms) ? null : Math.max(0, Math.floor(ms / 86400000));
};

function finish(entries: Array<Omit<PayableLedgerEntry, 'runningTotal'>>): PayableLedgerEntry[] {
  let running = 0;
  return [...entries]
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || a.id.localeCompare(b.id))
    .map(e => {
      running = round2(running + e.amount);
      return { ...e, amount: round2(e.amount), runningTotal: running };
    });
}

export function computePayables(input: PayablesInput): {
  items: PayableItem[]; total: number;
  byKind: Record<PayableKind, number>;
} {
  const today = input.today
    || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const payments = (input.liabilityPayments || [])
    .filter(p => String(p.status || 'posted') === 'posted');
  const paidFor = (kind: string, id: string) => round2(payments
    .filter(p => p.targetType === kind && p.targetId === id)
    .reduce((s, p) => s + num(p.amount), 0));
  const charges = (input.liabilityCharges || [])
    .filter((c:any) => String(c.status || 'posted') === 'posted');
  const chargedFor = (kind: string, id: string) => round2(charges
    .filter((c:any) => c.sourceType === kind && c.sourceId === id)
    .reduce((sum:number,c:any) => sum + num(c.amount),0));
  const chargeEntries = (kind: string, id: string) => charges
    .filter((c:any) => c.sourceType === kind && c.sourceId === id)
    .map((c:any) => ({
      id: `charge:${c.id}`, date: c.chargeDate || null,
      description: `Paid via liability — ${c.relatedLabel || c.relatedType}`,
      detail: [c.reference,c.note,'No shop cash effect'].filter(Boolean).join(' · '),
      amount: round2(num(c.amount)),
    }));
  const paymentEntries = (kind: string, id: string) => payments
    .filter(p => p.targetType === kind && p.targetId === id)
    .map(p => ({
      id: `payment:${p.id}`, date: p.paymentDate || null,
      description: 'Liability payment',
      detail: [p.paidFromAccountName, p.reference, p.note].filter(Boolean).join(' · '),
      amount: -round2(num(p.amount)),
    }));
  const items: PayableItem[] = [];

  for (const b of input.bills || []) {
    if (b.status === 'paid' || b.status === 'void') continue;
    const open = round2(num(b.amount) - num(b.amountPaid));
    if (open <= 0) continue;
    const start = karachiDateKey(b.expenseDate) || day(b.billDate);
    items.push({
      key: `vendorBill:${b.id}`, kind: 'vendorBill', targetId: b.id,
      label: `${b.vendorName || 'Vendor'} — ${b.description || b.category}`,
      category: 'Vendor open bill', amount: open,
      originalAmount: round2(num(b.amount)), paidAmount: round2(num(b.amountPaid)),
      dueDate: day(b.dueDate), startDate: start, ageDays: age(start, today),
      overdue: !!b.dueDate && day(b.dueDate)! < today,
      adminOnly: true, interShop: false,
      entries: finish([
        { id: `bill:${b.id}`, date: b.expenseDate || b.billDate, description: 'Bill incurred (accrued)', detail: `${b.kind} · ${b.category}${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd) ? ` · expense period ${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd)}` : ''}${b.dueDate ? ` · due ${b.dueDate}` : ''}`, amount: round2(num(b.amount)) },
        ...(num(b.amountPaid) > 0 ? [{
          id: `bill-paid:${b.id}`, date: null, description: 'Bill payments',
          detail: 'Existing Bills payment history; pay from Bills & Expense or Pay Liability',
          amount: -round2(num(b.amountPaid)),
        }] : []),
      ]),
    });
  }

  for (const a of input.financeAccounts || []) {
    if (a.isArchived || String(a.accountClass || '') !== 'currentLiability') continue;
    const owed = round2(-num(a.balance));
    if (owed <= 0) continue;
    const paid = paidFor('financeAccount', a.id);
    items.push({
      key: `financeAccount:${a.id}`, kind: 'financeAccount', targetId: a.id,
      label: a.name,
      category: /loan/i.test(`${a.name} ${a.accountClass || ''}`)
        ? 'Current Loans / Loan Payable'
        : a.counterpartyShopId || /payable/i.test(a.name)
          ? 'Inter-shop payable' : 'Current liability account',
      amount: owed, originalAmount: round2(owed + paid), paidAmount: paid,
      dueDate: null, startDate: day(a.createdAt), ageDays: age(day(a.createdAt), today),
      overdue: false, adminOnly: a.accessScope === 'adminOnly' || !!a.counterpartyShopId,
      interShop: !!a.counterpartyShopId || /payable/i.test(a.name),
      person: a.counterpartyName || undefined,
      isLoan: /loan/i.test(`${a.name} ${a.accountClass || ''}`),
      entries: finish([
        { id: `finance-opening:${a.id}`, date: a.createdAt || null, description: 'Liability account balance before liability payments', detail: a.name, amount: round2(owed + paid) },
        ...paymentEntries('financeAccount', a.id),
      ]),
    });
  }

  for (const e of input.openingEntries || []) {
    if (String(e.status || 'posted') !== 'posted') continue;
    const partnerCurrent = e.section === 'equity'
      && e.accountType === 'partnerCurrentAccount';
    if (!partnerCurrent
      && !['currentLiabilities', 'nonCurrentLiabilities'].includes(e.section)) continue;
    const paid = paidFor('openingEntry', e.id);
    const owed = round2(num(e.amount) + chargedFor('openingEntry',e.id) - paid);
    const ledgerTaken = Array.isArray(e.ledgerEntries)
      ? round2(e.ledgerEntries.reduce((sum, item) => sum + num(item.taken), 0)) : 0;
    const ledgerGiven = Array.isArray(e.ledgerEntries)
      ? round2(e.ledgerEntries.reduce((sum, item) => sum + num(item.given), 0)) : 0;
    const openingDue = day((e as any).dueDate);
    if (owed <= 0) continue;
    items.push({
      key: `openingEntry:${e.id}`, kind: 'openingEntry', targetId: e.id,
      label: e.counterpartyName ? `${e.accountName} — ${e.counterpartyName}` : e.accountName,
      category: e.accountType === 'vendorPayable' ? 'Accounts Payable / Vendor Payable'
        : e.accountType === 'partnerCurrentAccount' ? 'Partner Current Account'
        : e.accountType === 'loanPayable' ? (e.section === 'nonCurrentLiabilities' ? 'Long-term Loans / Term Loans' : 'Current Loans / Loan Payable')
        : e.accountType.includes('interShop') ? 'Inter-shop payable adjustment'
          : 'Opening / manual liability',
      amount: owed,
      originalAmount: ledgerTaken > 0 ? round2(ledgerTaken + chargedFor('openingEntry',e.id)) : round2(num(e.amount) + chargedFor('openingEntry',e.id)),
      paidAmount: round2(ledgerGiven + paid),
      dueDate: openingDue, startDate: e.openingDate, ageDays: age(e.openingDate, today),
      overdue: !!openingDue && openingDue < today, adminOnly: true,
      interShop: e.accountType.includes('interShop'),
      person: e.counterpartyName || undefined,
      isLoan: e.accountType === 'loanPayable',
      entries: finish([
        ...(Array.isArray(e.ledgerEntries) && e.ledgerEntries.length
          ? [
              ...e.ledgerEntries.map((item, index) => ({
                id: `opening:${e.id}:ledger:${index}`, date: item.date,
                description: item.description,
                detail: [
                  num(item.taken) ? `Taken Rs ${num(item.taken).toLocaleString('en-PK')}` : '',
                  num(item.given) ? `Given Rs ${num(item.given).toLocaleString('en-PK')}` : '',
                  e.counterpartyName, e.source,
                ].filter(Boolean).join(' · '),
                amount: round2(num(item.taken) - num(item.given)),
              })),
              ...(round2(num(e.amount)
                - e.ledgerEntries.reduce((sum, item) =>
                  sum + num(item.taken) - num(item.given), 0)) !== 0
                ? [{
                    id: `opening:${e.id}:ledger-adjustment`, date: e.openingDate,
                    description: 'Opening amount adjustment vs supporting ledger',
                    detail: [e.counterpartyName, e.note, e.source].filter(Boolean).join(' · '),
                    amount: round2(num(e.amount)
                      - e.ledgerEntries.reduce((sum, item) =>
                        sum + num(item.taken) - num(item.given), 0)),
                  }] : []),
            ]
          : [{ id: `opening:${e.id}`, date: e.openingDate, description: e.accountName, detail: [e.counterpartyName, e.note, e.source].filter(Boolean).join(' · '), amount: round2(num(e.amount)) }]),
        ...chargeEntries('openingEntry', e.id),
        ...paymentEntries('openingEntry', e.id),
      ]),
    });
  }

  for (const f of input.fundAdditions || []) {
    if (f.status !== 'posted') continue;
    if (!['loanReceived', 'customerAdvance', 'other'].includes(f.sourceType)) continue;
    const paid = paidFor('fundAddition', f.id);
    const owed = round2(num(f.amount) + chargedFor('fundAddition',f.id) - paid);
    if (owed <= 0) continue;
    const start = day(f.occurredAt);
    items.push({
      key: `fundAddition:${f.id}`, kind: 'fundAddition', targetId: f.id,
      label: `${f.sourceType === 'loanReceived' ? 'Loan' : f.sourceType === 'customerAdvance' ? 'Customer advance' : 'Other funds'} — ${f.sourceName || 'Source not named'}`,
      category: f.sourceType === 'loanReceived' ? 'Current Loans / Loan Received (Add Funds)' : 'Add Funds liability', amount: owed,
      originalAmount: round2(num(f.amount)+chargedFor('fundAddition',f.id)), paidAmount: paid,
      dueDate: day((f as any).dueDate), startDate: start, ageDays: age(start, today),
      overdue: !!day((f as any).dueDate) && day((f as any).dueDate)! < today, adminOnly: true, interShop: false,
      person: f.sourceName || undefined,
      isLoan: f.sourceType === 'loanReceived',
      entries: finish([
        { id: `fund:${f.id}`, date: f.occurredAt, description: 'Funds received creating liability', detail: [f.accountName, f.reference, f.note].filter(Boolean).join(' · '), amount: round2(num(f.amount)) },
        ...chargeEntries('fundAddition', f.id),
        ...paymentEntries('fundAddition', f.id),
      ]),
    });
  }

  for (const c of input.customers || []) {
    if (c.deletedAt) continue;
    const owed = round2(-num(c.creditBalance));
    if (owed <= 0) continue;
    const paid = paidFor('customerAdvance', c.id);
    items.push({
      key: `customerAdvance:${c.id}`, kind: 'customerAdvance', targetId: c.id,
      label: `${c.name} — customer advance / credit balance`,
      category: 'Customer advance', amount: owed,
      originalAmount: round2(owed + paid), paidAmount: paid,
      dueDate: null, startDate: day(c.createdAt), ageDays: age(day(c.createdAt), today),
      overdue: false, adminOnly: true, interShop: false,
      entries: finish([
        { id: `customer-advance:${c.id}`, date: c.createdAt || null, description: 'Customer credit balance', detail: c.name, amount: round2(owed + paid) },
        ...paymentEntries('customerAdvance', c.id),
      ]),
    });
  }

  const standalone = new Map<string, any[]>();
  for (const c of charges) {
    if (!['coaAccount','person'].includes(c.sourceType)) continue;
    const key = `${c.sourceType}:${c.sourceId}`;
    standalone.set(key,[...(standalone.get(key)||[]),c]);
  }
  // COA loan opening balances with no charges and no mapping to a live
  // opening/fund/person source are payable once (mapped COA is display
  // only; its source item above already carries the amount).
  const mappedCoaIds = new Set((input.coaMappings || [])
    .filter((m:any) => m.isActive !== false).map((m:any) => m.coaId));
  for (const coa of input.chartOfAccounts || []) {
    if (coa.isActive === false || coa.statement !== 'balanceSheet') continue;
    if (!['currentLiabilities','nonCurrentLiabilities'].includes(coa.section)) continue;
    if (!/loan|term loan|long-term/i.test(`${coa.name} ${coa.accountClass || ''}`)) continue;
    if (mappedCoaIds.has(coa.id) || !num(coa.openingBalance)) continue;
    const key = `coaAccount:${coa.id}`;
    if (!standalone.has(key)) standalone.set(key, []);
  }
  for (const [key,list] of standalone) {
    const [kind,targetId] = key.split(/:(.+)/).filter(Boolean) as [PayableKind,string];
    const coa = (input.chartOfAccounts||[]).find((c:any)=>c.id===targetId);
    const charged = chargedFor(kind,targetId);
    const paid = paidFor(kind,targetId);
    const base = kind==='coaAccount' ? num(coa?.openingBalance) : 0;
    const owed = round2(base + charged - paid);
    if (owed <= 0) continue;
    items.push({
      key, kind, targetId,
      label: list[0]?.sourceLabel || coa?.name || targetId,
      category: kind==='coaAccount'
        ? (coa?.section === 'nonCurrentLiabilities'
          ? 'Long-term Loans / Term Loans (COA)' : 'Current Loans / Loan Payable (COA)')
        : 'Person Loan / Payable',
      amount: owed, originalAmount: round2(base+charged), paidAmount: paid,
      dueDate: day(coa?.dueDate || list[0]?.dueDate), startDate: day(list[0]?.chargeDate || coa?.createdAt),
      ageDays: age(day(list[0]?.chargeDate || coa?.createdAt),today),
      overdue: !!day(coa?.dueDate || list[0]?.dueDate) && day(coa?.dueDate || list[0]?.dueDate)! < today,
      adminOnly:true, interShop:false,
      person: kind === 'person' ? targetId : (coa?.counterpartyName || undefined),
      isLoan: kind === 'person' || /loan|term loan|long-term/i.test(`${list[0]?.sourceLabel || ''} ${coa?.name || ''} ${coa?.accountClass || ''}`),
      entries: finish([
        ...(base ? [{id:`coa-opening:${targetId}`,date:null,description:'COA opening balance',detail:coa?.code||'',amount:round2(base)}] : []),
        ...chargeEntries(kind,targetId), ...paymentEntries(kind,targetId),
      ]),
    });
  }

  items.sort((a, b) =>
    Number(b.overdue) - Number(a.overdue)
    || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999'))
    || b.amount - a.amount || a.label.localeCompare(b.label));
  const byKind: Record<PayableKind, number> = {
    vendorBill: 0, financeAccount: 0, openingEntry: 0,
    fundAddition: 0, customerAdvance: 0, coaAccount: 0, person: 0,
  };
  for (const item of items) byKind[item.kind] = round2(byKind[item.kind] + item.amount);
  return { items, byKind, total: round2(items.reduce((s, i) => s + i.amount, 0)) };
}



export type LoanGroup = 'longTerm' | 'current';
export function loanGroup(item: PayableItem): LoanGroup {
  return /long-term|term loan|non-current/i.test(`${item.category} ${item.label}`)
    ? 'longTerm' : 'current';
}
export function summarizeLoans(items: PayableItem[]) {
  const loans = items.filter(i => i.isLoan);
  const sum = (list: PayableItem[], pick: (i: PayableItem) => number) =>
    round2(list.reduce((total, i) => total + pick(i), 0));
  const longTerm = loans.filter(i => loanGroup(i) === 'longTerm');
  const current = loans.filter(i => loanGroup(i) === 'current');
  return {
    loans, longTerm, current,
    total: sum(loans, i => i.amount),
    longTermTotal: sum(longTerm, i => i.amount),
    currentTotal: sum(current, i => i.amount),
    principalTotal: sum(loans, i => i.originalAmount),
    paidTotal: sum(loans, i => i.paidAmount),
  };
}
