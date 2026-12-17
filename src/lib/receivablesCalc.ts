import { creditAmountOfSale } from './saleItems';
import type { FundAddition } from './fundAdditions';
import type { BalanceSheetOpeningEntry } from './balanceSheetCalc';

export type ReceivableKind =
  | 'customer' | 'employee' | 'interShop' | 'otherCurrentAsset'
  | 'openingReceivable' | 'collection';

export interface ReceivableLedgerEntry {
  id: string;
  date: string | null;
  description: string;
  detail: string;
  amount: number;
  runningTotal: number;
}

export interface ReceivableItem {
  key: string;
  kind: ReceivableKind;
  targetId: string;
  label: string;
  category: string;
  /** Signed: collections are negative deductions. */
  amount: number;
  originalAmount: number;
  receivedAmount: number;
  dueDate: string | null;
  startDate: string | null;
  ageDays: number | null;
  overdue: boolean;
  person?: string;
  entries: ReceivableLedgerEntry[];
}

export interface ReceivablesInput {
  financeAccounts?: any[];
  financeTransactions?: any[];
  customers?: any[];
  credits?: any[];
  sales?: any[];
  allowanceProfiles?: any[];
  openingEntries?: BalanceSheetOpeningEntry[];
  fundAdditions?: FundAddition[];
  today?: string;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v: number) => Math.round(v * 100) / 100;
const day = (v?: string | Date | null) => {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null
    : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(d);
};
const age = (start: string | null, today: string) => {
  if (!start) return null;
  const ms = Date.parse(`${today}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`);
  return Number.isNaN(ms) ? null : Math.max(0, Math.floor(ms / 86400000));
};

function finish(entries: Array<Omit<ReceivableLedgerEntry, 'runningTotal'>>): ReceivableLedgerEntry[] {
  let running = 0;
  return [...entries]
    .sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999'))
      || a.id.localeCompare(b.id))
    .map(e => {
      running = round2(running + e.amount);
      return { ...e, amount: round2(e.amount), runningTotal: running };
    });
}

const OPENING_RECEIVABLE_TYPES = new Set([
  'interShopReceivable', 'interShopReceivableAdjustment',
  'customerReceivable', 'otherReceivable', 'otherCurrentAsset',
  'receivable', 'loanReceivable',
]);

export function computeReceivables(input: ReceivablesInput): {
  items: ReceivableItem[]; total: number;
  byKind: Record<ReceivableKind, number>;
  grossReceivable: number; collections: number;
} {
  const today = input.today
    || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const items: ReceivableItem[] = [];
  const employeeByCustomer = new Map<string, any>(
    (input.allowanceProfiles || [])
      .filter(p => p.customerId)
      .map(p => [String(p.customerId), p]),
  );

  // Customer / employee credit by person. Employee payable is the same
  // customer credit balance, classified once as employee — never both.
  for (const c of input.customers || []) {
    if (c.deletedAt) continue;
    const balance = round2(num(c.creditBalance));
    if (balance <= 0) continue;
    const profile = employeeByCustomer.get(String(c.id));
    const drafts: Array<Omit<ReceivableLedgerEntry, 'runningTotal'>> = [];
    let gross = 0;
    let received = 0;
    for (const s of input.sales || []) {
      if (String(s.customerId || '') !== String(c.id)) continue;
      if (s.paymentMethod === 'return') continue;
      const creditPart = round2(creditAmountOfSale(s));
      if (creditPart <= 0) continue;
      gross = round2(gross + creditPart);
      drafts.push({
        id: `sale:${s.id}`,
        date: day(s._date || s.saleDate || s.saleDateClient),
        description: `Credit sale — Receipt #${String(s.id || '').slice(-6).toUpperCase()}`,
        detail: `${s.paymentMethod || 'credit'} · receipt total Rs ${num(s.totalAmount).toLocaleString('en-PK')}`,
        amount: creditPart,
      });
    }
    for (const cr of input.credits || []) {
      if (String(cr.customerId || '') !== String(c.id)) continue;
      const amt = round2(Math.abs(num(cr.amount)));
      if (!amt) continue;
      const taken = cr.transactionType === 'taken'
        || cr.transactionType === 'contraSettlement';
      const waiver = cr.transactionType === 'waiver';
      if (taken || waiver) received = round2(received + amt);
      else gross = round2(gross + amt);
      drafts.push({
        id: `credit:${cr.id}`,
        date: day(cr._date || cr.createdAt || cr.createdAtClient),
        description: cr.description || (waiver
          ? 'Credit waived / written off (non-cash)'
          : taken ? 'Credit payment received' : 'Manual credit given'),
        detail: [cr.paymentMethod, cr.actorName,
          waiver ? 'Waiver — never cash received, no account effect' : '']
          .filter(Boolean).join(' · '),
        amount: taken || waiver ? -amt : amt,
      });
    }
    const ledgerSum = round2(drafts.reduce((s, e) => s + e.amount, 0));
    const adjustment = round2(balance - ledgerSum);
    if (adjustment !== 0) {
      if (adjustment > 0) gross = round2(gross + adjustment);
      else received = round2(received - adjustment);
      drafts.push({
        id: `customer-opening:${c.id}`, date: day(c.createdAt),
        description: 'Opening / pre-ledger credit balance',
        detail: 'Customer credit balance less ledger entries shown',
        amount: adjustment,
      });
    }
    const entries = finish(drafts);
    const start = entries.find(e => e.amount > 0)?.date || day(c.createdAt);
    items.push({
      key: `${profile ? 'employee' : 'customer'}:${c.id}`,
      kind: profile ? 'employee' : 'customer',
      targetId: String(c.id),
      label: profile ? `${profile.employeeName || c.name} — employee payable` : c.name,
      category: profile ? 'Employee payable (allowance overuse / coil / credit)' : 'Customer receivable',
      amount: balance, originalAmount: gross, receivedAmount: received,
      dueDate: null, startDate: start, ageDays: age(start, today), overdue: false,
      person: profile?.employeeName || c.name,
      entries,
    });
  }

  // Finance other-current-asset accounts: inter-shop receivable and
  // other current assets, own shop only (caller filters owner shop).
  const txs = input.financeTransactions || [];
  for (const a of input.financeAccounts || []) {
    if (a.isArchived) continue;
    const cls = String(a.accountClass || (/receivable/i.test(a.name || '') ? 'otherCurrentAsset' : ''));
    if (cls !== 'otherCurrentAsset') continue;
    const balance = round2(num(a.balance));
    if (balance === 0) continue;
    const interShop = !!a.counterpartyShopId;
    const employeeAdvance = /employee advance/i.test(a.name || '');
    const drafts: Array<Omit<ReceivableLedgerEntry, 'runningTotal'>> = txs
      .filter(t => String(t.accountId) === String(a.id))
      .map(t => ({
        id: `finance:${t.id}`,
        date: day(t.occurredAt || t.createdAt),
        description: t.description || 'Finance transaction',
        detail: [t.referenceType, t.notes].filter(Boolean).join(' · '),
        amount: round2((String(t.direction || '').toLowerCase() === 'out' ? -1 : 1)
          * Math.abs(num(t.amount))),
      }));
    const ledgerSum = round2(drafts.reduce((s, e) => s + e.amount, 0));
    const adjustment = round2(balance - ledgerSum);
    if (adjustment !== 0) {
      drafts.push({
        id: `finance-opening:${a.id}`, date: day(a.createdAt),
        description: drafts.length
          ? 'Opening / pre-ledger balance'
          : 'Account balance (no finance transactions loaded)',
        detail: a.name, amount: adjustment,
      });
    }
    const entries = finish(drafts);
    const start = entries.find(e => e.amount > 0)?.date || day(a.createdAt);
    const received = round2(entries.filter(e => e.amount < 0)
      .reduce((s, e) => s - e.amount, 0));
    items.push({
      key: `${interShop ? 'interShop' : 'otherCurrentAsset'}:${a.id}`,
      kind: interShop ? 'interShop' : 'otherCurrentAsset',
      targetId: String(a.id), label: a.name,
      category: interShop ? 'Inter-shop receivable'
        : employeeAdvance ? 'Employee advance receivable (Other Current Asset)'
        : 'Other current asset',
      amount: balance,
      originalAmount: round2(balance + received),
      receivedAmount: received,
      dueDate: null, startDate: start, ageDays: age(start, today), overdue: false,
      entries,
    });
  }

  // Opening/manual receivable entries only (security deposit and fixed
  // assets are Balance Sheet assets, not Dashboard receivables).
  for (const e of input.openingEntries || []) {
    if (String(e.status || 'posted') !== 'posted') continue;
    if (e.section !== 'currentAssets') continue;
    if (!OPENING_RECEIVABLE_TYPES.has(e.accountType)) continue;
    const amount = round2(num(e.amount));
    if (amount === 0) continue;
    const interShop = e.accountType.includes('interShop');
    items.push({
      key: `openingReceivable:${e.id}`, kind: 'openingReceivable',
      targetId: e.id,
      label: e.counterpartyName ? `${e.accountName} — ${e.counterpartyName}` : e.accountName,
      category: interShop ? 'Inter-shop receivable adjustment' : 'Opening receivable / other current asset',
      amount, originalAmount: amount, receivedAmount: 0,
      dueDate: null, startDate: e.openingDate,
      ageDays: age(e.openingDate, today), overdue: false,
      person: e.counterpartyName || undefined,
      entries: finish([{
        id: `opening:${e.id}`, date: e.openingDate,
        description: e.accountName,
        detail: [e.counterpartyName, e.note, e.source,
          'Opening setup · non-cash, no finance account effect']
          .filter(Boolean).join(' · '),
        amount,
      }]),
    });
  }

  // Receivable-received collections: negative deduction, exactly as the
  // Dashboard Receivable Total subtracts them. Cash/bank leg already in
  // the account balance, so this never changes Cash/Online/Askari.
  for (const f of input.fundAdditions || []) {
    if (f.status !== 'posted' || f.sourceType !== 'receivableReceived') continue;
    const amount = round2(num(f.amount));
    if (!amount) continue;
    const start = day(f.occurredAt);
    items.push({
      key: `collection:${f.id}`, kind: 'collection', targetId: f.id,
      label: `Less: Receivable received — ${f.sourceName || 'Source not named'}`,
      category: 'Receivable received (collection deduction)',
      amount: -amount, originalAmount: 0, receivedAmount: amount,
      dueDate: null, startDate: start, ageDays: age(start, today), overdue: false,
      person: f.sourceName || undefined,
      entries: finish([{
        id: `fund:${f.id}`, date: start,
        description: 'Receivable received — collection of existing receivable',
        detail: [f.accountName, f.reference, f.note,
          'Not income, not a loan · bank/cash balance unchanged by correction']
          .filter(Boolean).join(' · '),
        amount: -amount,
      }]),
    });
  }

  items.sort((a, b) =>
    Number(a.kind === 'collection') - Number(b.kind === 'collection')
    || b.amount - a.amount || a.label.localeCompare(b.label));
  const byKind: Record<ReceivableKind, number> = {
    customer: 0, employee: 0, interShop: 0,
    otherCurrentAsset: 0, openingReceivable: 0, collection: 0,
  };
  for (const item of items) byKind[item.kind] = round2(byKind[item.kind] + item.amount);
  const total = round2(items.reduce((s, i) => s + i.amount, 0));
  return {
    items, byKind, total,
    grossReceivable: round2(total - byKind.collection),
    collections: round2(-byKind.collection),
  };
}
