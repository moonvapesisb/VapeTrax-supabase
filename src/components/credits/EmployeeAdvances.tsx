import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Edit2, HandCoins, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  createEmployeeAdvance, createEmployeeAdvanceRecovery,
  deleteEmployeeAdvance, deleteEmployeeAdvanceRecovery,
  fetchEmployeeAdvanceOptions, fetchEmployeeAdvancesByCode,
  fetchEmployeeSalaryStatement, fetchEmployeeSalaryStatementByCode,
  upsertEmployeeSalaryProfile, generateEmployeeSalaryBill,
  reverseEmployeeAdvance, reverseEmployeeAdvanceRecovery,
  updateEmployeeAdvance, updateEmployeeAdvanceRecovery,
  type AdvanceRecoveryType, type EmployeeAdvance,
  type EmployeeAdvanceOptions, type EmployeeAdvanceRecovery,
  type EmployeeAdvancesByCode, type EmployeeSalaryStatement,
} from '../../lib/employeeAdvances';
import {
  advanceInstallmentSchedule, recoveryMaxAmount,
} from '../../lib/employeeAdvancesCalc';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
const RECOVERY_LABELS: Record<AdvanceRecoveryType, string> = {
  salaryDeduction: 'Salary deduction',
  cashOnline: 'Cash / online repayment',
  allowanceOveruse: 'Allowance overuse deduction',
};
const todayKey = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Karachi',
}).format(new Date());

// Admin-only Advances tab. Advance = receivable asset, not salary
// expense. Salary deduction settles the gross salary bill; net salary
// cash is the bill remainder paid normally. Allowance-overuse
// deduction is separate and settles employee credit payable.
export const EmployeeAdvancesAdmin: React.FC<{ shopId: string }> = ({ shopId }) => {
  const [options, setOptions] = useState<EmployeeAdvanceOptions | null>(null);
  const [error, setError] = useState('');
  const [advanceForm, setAdvanceForm] = useState<EmployeeAdvance | 'new' | null>(null);
  const [recoveryForm, setRecoveryForm] = useState<{
    advance: EmployeeAdvance; editing?: EmployeeAdvanceRecovery;
  } | null>(null);
  const [statementEmployee, setStatementEmployee] = useState('');
  const [statementMonth, setStatementMonth] = useState(todayKey().slice(0, 7));
  const [statement, setStatement] = useState<EmployeeSalaryStatement | null>(null);
  const [profile, setProfile] = useState({
    joiningDate: '', leavingDate: '', cycleStartDay: '1',
    accrualMode: 'cycleStartMonth' as 'cycleStartMonth' | 'dailySplit',
    dueAfterCycleEndDays: '1', monthlyAmount: '', rateEffectiveFrom: '',
  });
  const saveProfile = async (generate: boolean) => {
    const allowanceId = statementEmployee || options?.employees[0]?.allowanceId;
    if (!allowanceId) return;
    try {
      await upsertEmployeeSalaryProfile({
        shopId, allowanceId,
        joiningDate: profile.joiningDate || null,
        leavingDate: profile.leavingDate || null,
        cycleStartDay: Number(profile.cycleStartDay),
        accrualMode: profile.accrualMode,
        dueAfterCycleEndDays: Number(profile.dueAfterCycleEndDays),
        monthlyAmount: profile.monthlyAmount
          ? Number(profile.monthlyAmount) : null,
        rateEffectiveFrom: profile.rateEffectiveFrom || null,
      });
      if (generate) {
        await generateEmployeeSalaryBill(shopId, allowanceId, statementMonth);
        toast.success('Salary cycle saved and salary bill generated for the cycle.');
      } else {
        toast.success('Salary cycle profile saved.');
      }
      await loadStatement();
    } catch (e) {
      toast.error(friendlyError(e, 'Salary cycle could not save.'));
    }
  };
  const loadStatement = async () => {
    const allowanceId = statementEmployee || options?.employees[0]?.allowanceId;
    if (!allowanceId || !statementMonth) return;
    try {
      setStatement(await fetchEmployeeSalaryStatement(
        shopId, allowanceId, statementMonth));
    } catch (e) {
      toast.error(friendlyError(e, 'Statement could not load.'));
    }
  };

  const load = useCallback(() => {
    fetchEmployeeAdvanceOptions(shopId)
      .then(data => { setOptions(data); setError(''); })
      .catch(e => setError(e?.message || 'Employee advances could not load.'));
  }, [shopId]);
  useEffect(load, [load]);

  const totalOutstanding = (options?.advances || [])
    .filter(a => a.status === 'posted')
    .reduce((s, a) => s + Number(a.outstanding || 0), 0);

  const act = async (fn: () => Promise<unknown>, okMsg: string) => {
    try { await fn(); toast.success(okMsg); load(); }
    catch (e) { toast.error(friendlyError(e, 'Action failed.')); }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <HandCoins size={18} /> Employee Advances
            </h2>
            <p className="text-xs text-slate-500 max-w-2xl">
              Advance paid is a receivable asset (Other Current Asset), not
              salary expense. Recover by salary deduction against the gross
              salary bill (net salary cash = bill remainder), cash/online
              repayment, or separate allowance-overuse deduction.
            </p>
          </div>
          <button
            onClick={() => setAdvanceForm('new')}
            disabled={!options?.employees.length || !options?.sourceAccounts.length}
            className="flex items-center gap-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
            <Plus size={14} /> Pay advance
          </button>
        </div>
        {error && (
          <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">
            {error}
          </p>
        )}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="bg-violet-50 rounded-xl p-4">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
              Advance receivable outstanding
            </p>
            <p className="text-2xl font-black text-slate-900 mt-1">
              {formatCurrency(totalOutstanding)}
            </p>
            <p className="text-[11px] text-slate-500">
              {options?.receivableAccount
                ? `${options.receivableAccount.name} · COA 1150 · balance ${formatCurrency(options.receivableAccount.balance)}`
                : 'Receivable account is created with the first advance'}
            </p>
          </div>
          {(options?.employees || []).map(e => (
            <div key={e.allowanceId} className="bg-slate-50 rounded-xl p-4">
              <p className="font-bold text-slate-800">{e.employeeName}</p>
              <p className="text-sm text-slate-600">
                Advance outstanding <b>{formatCurrency(e.advanceOutstanding)}</b>
                {' '}· Allowance payable {formatCurrency(e.allowancePayable)}
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-3">
        <h3 className="font-bold text-slate-900">Salary / Advance Statement</h3>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-52">
            <label className={labelCls}>Employee</label>
            <select className={inputCls}
              value={statementEmployee || options?.employees[0]?.allowanceId || ''}
              onChange={e => setStatementEmployee(e.target.value)}>
              {(options?.employees || []).map(e => (
                <option key={e.allowanceId} value={e.allowanceId}>
                  {e.employeeName}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Month</label>
            <input className={inputCls} type="month" value={statementMonth}
              onChange={e => setStatementMonth(e.target.value)} />
          </div>
          <button onClick={() => void loadStatement()}
            disabled={!options?.employees.length}
            className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold disabled:opacity-40">
            View statement
          </button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-2 border-t border-slate-100">
          <div><label className={labelCls}>Joining date</label>
            <input className={inputCls} type="date" value={profile.joiningDate}
              onChange={e => setProfile({ ...profile, joiningDate: e.target.value })} /></div>
          <div><label className={labelCls}>Leaving date (if any)</label>
            <input className={inputCls} type="date" value={profile.leavingDate}
              onChange={e => setProfile({ ...profile, leavingDate: e.target.value })} /></div>
          <div><label className={labelCls}>Cycle start day</label>
            <input className={inputCls} type="number" min="1" max="28"
              value={profile.cycleStartDay}
              onChange={e => setProfile({ ...profile, cycleStartDay: e.target.value })} /></div>
          <div><label className={labelCls}>Accrual</label>
            <select className={inputCls} value={profile.accrualMode}
              onChange={e => setProfile({ ...profile,
                accrualMode: e.target.value as typeof profile.accrualMode })}>
              <option value="cycleStartMonth">Cycle-start month (default)</option>
              <option value="dailySplit">Daily split across months</option>
            </select></div>
          <div><label className={labelCls}>Due days after cycle end</label>
            <input className={inputCls} type="number" min="0" max="62"
              value={profile.dueAfterCycleEndDays}
              onChange={e => setProfile({ ...profile, dueAfterCycleEndDays: e.target.value })} /></div>
          <div><label className={labelCls}>Monthly salary amount</label>
            <input className={inputCls} type="number" min="0"
              placeholder="Not assumed — enter amount"
              value={profile.monthlyAmount}
              onChange={e => setProfile({ ...profile, monthlyAmount: e.target.value })} /></div>
          <div><label className={labelCls}>Amount effective from</label>
            <input className={inputCls} type="date" value={profile.rateEffectiveFrom}
              onChange={e => setProfile({ ...profile, rateEffectiveFrom: e.target.value })} /></div>
          <div className="flex items-end gap-2">
            <button onClick={() => void saveProfile(false)}
              className="px-3 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold">
              Save cycle
            </button>
            <button onClick={() => void saveProfile(true)}
              className="px-3 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold">
              Save + generate salary bill
            </button>
          </div>
        </div>
        <p className="text-[11px] text-slate-400">
          Example: Saim joined 2nd — cycle start day 2, cycle 2 Dec to 1 Jan,
          accrued in December, due days after cycle end set so payment falls
          after 2 Jan. Sabtain cycle start day 1. No salary amount or due
          date is assumed.
        </p>
      </div>
      {statement && <SalaryStatementCard statement={statement} />}

      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="bg-slate-50 text-[10px] uppercase tracking-widest text-slate-400">
              <th className="px-5 py-3">Date</th><th className="px-5 py-3">Advance</th>
              <th className="px-5 py-3">Amount</th><th className="px-5 py-3">Outstanding</th>
              <th className="px-5 py-3">Status</th><th className="px-5 py-3">Action</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {(options?.advances || []).map(a => (
                <React.Fragment key={a.id}>
                  <tr>
                    <td className="px-5 py-3 text-xs text-slate-500">
                      {String(a.advanceDate).slice(0, 10)}
                    </td>
                    <td className="px-5 py-3">
                      <span className="font-semibold">{a.employeeName}</span>
                      <span className="block text-xs text-slate-400">
                        From {a.sourceAccountName}
                        {a.recoverySalaryMonth
                          ? ` · recover from salary ${a.recoverySalaryMonth}` : ''}
                        {a.installmentAmount
                          ? ` · installment ${formatCurrency(a.installmentAmount)}` : ''}
                        {a.installmentCount ? ` × ${a.installmentCount}` : ''}
                        {[a.reference, a.note, a.reverseReason].filter(Boolean).length
                          ? ` · ${[a.reference, a.note, a.reverseReason]
                              .filter(Boolean).join(' · ')}` : ''}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-black">{formatCurrency(a.amount)}</td>
                    <td className="px-5 py-3 font-black">
                      {formatCurrency(a.outstanding)}
                      <span className="block text-xs font-normal text-slate-400">
                        recovered {formatCurrency(a.recovered)}
                      </span>
                    </td>
                    <td className="px-5 py-3">{a.status}</td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      {a.status === 'posted' && (<>
                        {a.outstanding > 0 && (
                          <button className="px-2 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 mr-1"
                            onClick={() => setRecoveryForm({ advance: a })}>
                            Recover
                          </button>
                        )}
                        <button className="px-2 py-1 rounded-lg text-xs font-bold bg-violet-50 text-violet-700 mr-1"
                          onClick={() => setAdvanceForm(a)}>
                          <Edit2 size={12} className="inline mr-1" />Edit
                        </button>
                        <button className="px-2 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 mr-1"
                          onClick={() => {
                            const reason = window.prompt('Reason for reversing this advance?') || '';
                            void act(() => reverseEmployeeAdvance(a.id, shopId, reason),
                              'Advance reversed');
                          }}>
                          <RotateCcw size={12} className="inline mr-1" />Reverse
                        </button>
                      </>)}
                      <button className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-50 text-rose-700"
                        onClick={() => {
                          if (!window.confirm('Delete this advance? Posted amount will be reversed first. Recoveries must be removed first.')) return;
                          void act(() => deleteEmployeeAdvance(a.id, shopId, 'deleted from Advances'),
                            'Advance deleted');
                        }}>
                        <Trash2 size={12} className="inline mr-1" />Delete
                      </button>
                    </td>
                  </tr>
                  {(options?.recoveries || [])
                    .filter(r => r.advanceId === a.id)
                    .map(r => (
                      <tr key={r.id} className="bg-slate-50/60">
                        <td className="px-5 py-2 text-xs text-slate-500">
                          {String(r.recoveryDate).slice(0, 10)}
                        </td>
                        <td className="px-5 py-2 text-xs">
                          <span className="font-semibold">
                            {RECOVERY_LABELS[r.recoveryType]}
                          </span>
                          <span className="block text-slate-400">
                            {r.recoveryType === 'salaryDeduction'
                              ? `${r.salaryBillLabel || 'Salary bill'}${r.salaryMonth ? ` · salary ${r.salaryMonth}` : ''}`
                              : r.recoveryType === 'cashOnline'
                                ? `Received in ${r.accountName}`
                                : 'Settled allowance overuse payable'}
                            {[r.reference, r.note, r.reverseReason].filter(Boolean).length
                              ? ` · ${[r.reference, r.note, r.reverseReason]
                                  .filter(Boolean).join(' · ')}` : ''}
                          </span>
                        </td>
                        <td className="px-5 py-2 font-bold">{formatCurrency(r.amount)}</td>
                        <td className="px-5 py-2 text-xs text-slate-500">
                          {r.outstandingAfter != null
                            ? `${formatCurrency(r.outstandingAfter)} left` : ''}
                        </td>
                        <td className="px-5 py-2 text-xs">{r.status}</td>
                        <td className="px-5 py-2 whitespace-nowrap">
                          {r.status === 'posted' && (<>
                            <button className="px-2 py-1 rounded-lg text-xs font-bold bg-violet-50 text-violet-700 mr-1"
                              onClick={() => setRecoveryForm({ advance: a, editing: r })}>
                              Edit
                            </button>
                            <button className="px-2 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 mr-1"
                              onClick={() => {
                                const reason = window.prompt('Reason for reversing this recovery?') || '';
                                void act(() => reverseEmployeeAdvanceRecovery(r.id, shopId, reason),
                                  'Recovery reversed');
                              }}>
                              Reverse
                            </button>
                          </>)}
                          <button className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-50 text-rose-700"
                            onClick={() => {
                              if (!window.confirm('Delete this recovery? Posted amount will be reversed first.')) return;
                              void act(() => deleteEmployeeAdvanceRecovery(r.id, shopId, 'deleted from Advances'),
                                'Recovery deleted');
                            }}>
                            Delete
                          </button>
                        </td>
                      </tr>
                    ))}
                </React.Fragment>
              ))}
              {!options?.advances.length && (
                <tr><td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                  No employee advances yet.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {advanceForm && options && (
        <AdvanceModal
          shopId={shopId} options={options}
          editing={advanceForm === 'new' ? undefined : advanceForm}
          onClose={() => setAdvanceForm(null)}
          onSaved={load}
        />
      )}
      {recoveryForm && options && (
        <RecoveryModal
          shopId={shopId} options={options}
          advance={recoveryForm.advance} editing={recoveryForm.editing}
          onClose={() => setRecoveryForm(null)}
          onSaved={load}
        />
      )}
    </div>
  );
};

const ModalShell: React.FC<{
  title: string; onClose: () => void; children: React.ReactNode;
}> = ({ title, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-slate-900">{title}</h3>
        <button onClick={onClose} aria-label="Close"
          className="p-2 rounded-lg hover:bg-slate-100"><X size={18} /></button>
      </div>
      {children}
    </div>
  </div>
);

const AdvanceModal: React.FC<{
  shopId: string; options: EmployeeAdvanceOptions;
  editing?: EmployeeAdvance; onClose: () => void; onSaved: () => void;
}> = ({ shopId, options, editing, onClose, onSaved }) => {
  const [allowanceId, setAllowanceId] = useState(
    editing?.allowanceId || options.employees[0]?.allowanceId || '');
  const [sourceId, setSourceId] = useState(
    editing?.sourceAccountId || options.sourceAccounts[0]?.id || '');
  const [amount, setAmount] = useState(String(editing?.amount || ''));
  const [date, setDate] = useState(editing
    ? String(editing.advanceDate).slice(0, 10) : todayKey());
  const [salaryMonth, setSalaryMonth] = useState(editing?.recoverySalaryMonth || '');
  const [installmentAmount, setInstallmentAmount] = useState(
    editing?.installmentAmount ? String(editing.installmentAmount) : '');
  const [installmentCount, setInstallmentCount] = useState(
    editing?.installmentCount ? String(editing.installmentCount) : '');
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const amt = Number(amount) || 0;
  const schedule = useMemo(() => advanceInstallmentSchedule({
    amount: amt, recoverySalaryMonth: salaryMonth || null,
    installmentAmount: Number(installmentAmount) || null,
    installmentCount: Number(installmentCount) || null,
  }), [amt, salaryMonth, installmentAmount, installmentCount]);
  const source = options.sourceAccounts.find(a => a.id === sourceId);

  const submit = async () => {
    if (!allowanceId || !sourceId || !Number.isInteger(amt) || amt <= 0) {
      toast.error('Select employee and source account; enter whole rupees.');
      return;
    }
    setSaving(true);
    try {
      const input = {
        shopId, allowanceId, sourceAccountId: sourceId, amount: amt, date,
        recoverySalaryMonth: salaryMonth || undefined,
        installmentAmount: Number(installmentAmount) || null,
        installmentCount: Number(installmentCount) || null,
        reference, note,
      };
      if (editing) await updateEmployeeAdvance(editing.id, input);
      else await createEmployeeAdvance(input);
      toast.success(editing ? 'Advance updated' : 'Advance paid — receivable recorded, no salary expense');
      onSaved(); onClose();
    } catch (e) {
      toast.error(friendlyError(e, 'Could not save advance.'));
    } finally { setSaving(false); }
  };

  return (
    <ModalShell title={editing ? 'Edit Employee Advance' : 'Pay Employee Advance'}
      onClose={onClose}>
      <div className="space-y-3">
        <div>
          <label className={labelCls}>Employee</label>
          <select className={inputCls} value={allowanceId}
            onChange={e => setAllowanceId(e.target.value)}>
            {options.employees.map(e => (
              <option key={e.allowanceId} value={e.allowanceId}>
                {e.employeeName} — outstanding {formatCurrency(e.advanceOutstanding)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Pay from Cash / Online</label>
          <select className={inputCls} value={sourceId}
            onChange={e => setSourceId(e.target.value)}>
            {options.sourceAccounts.map(a => (
              <option key={a.id} value={a.id}>
                {a.name} — {formatCurrency(a.balance)}
                {a.accessScope === 'adminOnly' ? ' · Owner/Admin only, own share' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className={labelCls}>Amount</label>
            <input className={inputCls} type="number" value={amount}
              onChange={e => setAmount(e.target.value)} /></div>
          <div><label className={labelCls}>Date</label>
            <input className={inputCls} type="date" value={date}
              onChange={e => setDate(e.target.value)} /></div>
          <div><label className={labelCls}>Recover from salary month</label>
            <input className={inputCls} type="month" value={salaryMonth}
              onChange={e => setSalaryMonth(e.target.value)} /></div>
          <div><label className={labelCls}>Installment amount (optional)</label>
            <input className={inputCls} type="number" value={installmentAmount}
              onChange={e => setInstallmentAmount(e.target.value)} /></div>
          <div><label className={labelCls}>Installments (optional)</label>
            <input className={inputCls} type="number" value={installmentCount}
              onChange={e => setInstallmentCount(e.target.value)} /></div>
        </div>
        <input className={inputCls} placeholder="Reference (optional)"
          value={reference} onChange={e => setReference(e.target.value)} />
        <input className={inputCls} placeholder="Note (optional)"
          value={note} onChange={e => setNote(e.target.value)} />
        <div className="text-xs text-slate-600 bg-violet-50 border border-violet-100 rounded-xl p-3 space-y-1">
          <p>{source?.name || 'Source'} falls {formatCurrency(amt)} ·
            Employee Advance Receivable rises {formatCurrency(amt)}.
            No salary/P&amp;L expense.</p>
          {schedule.length > 0 && (
            <p>Plan: {schedule.map(s =>
              `${s.month || 'salary'} ${formatCurrency(s.amount)}`).join(' · ')}</p>
          )}
        </div>
        <button disabled={saving} onClick={() => void submit()}
          className="w-full py-3 rounded-xl bg-violet-600 text-white font-bold disabled:opacity-50">
          {saving ? 'Saving…' : editing ? 'Save advance' : 'Pay advance'}
        </button>
      </div>
    </ModalShell>
  );
};

const RecoveryModal: React.FC<{
  shopId: string; options: EmployeeAdvanceOptions;
  advance: EmployeeAdvance; editing?: EmployeeAdvanceRecovery;
  onClose: () => void; onSaved: () => void;
}> = ({ shopId, options, advance, editing, onClose, onSaved }) => {
  const [type, setType] = useState<AdvanceRecoveryType>(
    editing?.recoveryType || 'salaryDeduction');
  const [amount, setAmount] = useState(String(editing?.amount || ''));
  const [date, setDate] = useState(editing
    ? String(editing.recoveryDate).slice(0, 10) : todayKey());
  const [salaryMonth, setSalaryMonth] = useState(
    editing?.salaryMonth || advance.recoverySalaryMonth || '');
  const salaryBills = options.salaryBills;
  const [billId, setBillId] = useState(
    editing?.salaryBillId || salaryBills[0]?.id || '');
  const bill = salaryBills.find(b => b.id === billId);
  const [accountId, setAccountId] = useState(
    editing?.accountId || options.sourceAccounts[0]?.id || '');
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const employee = options.employees.find(e => e.allowanceId === advance.allowanceId);
  const amt = Number(amount) || 0;
  const maxAmount = recoveryMaxAmount({
    advance, recoveryType: type, salaryBill: bill,
    allowancePayable: employee?.allowancePayable || 0, editing,
  });

  const submit = async () => {
    if (!Number.isInteger(amt) || amt <= 0) {
      toast.error('Enter whole rupees.'); return;
    }
    if (amt > maxAmount) {
      toast.error(`Amount is more than recoverable ${formatCurrency(maxAmount)}.`);
      return;
    }
    if (type === 'salaryDeduction' && !billId) {
      toast.error('Select the gross salary bill.'); return;
    }
    if (type === 'cashOnline' && !accountId) {
      toast.error('Select the Cash/Online account received in.'); return;
    }
    setSaving(true);
    try {
      const input = {
        shopId, advanceId: advance.id, recoveryType: type, amount: amt, date,
        salaryMonth: salaryMonth || undefined,
        salaryBillId: type === 'salaryDeduction' ? billId : undefined,
        accountId: type === 'cashOnline' ? accountId : undefined,
        reference, note,
      };
      if (editing) await updateEmployeeAdvanceRecovery(editing.id, input);
      else await createEmployeeAdvanceRecovery(input);
      toast.success('Advance recovery recorded');
      onSaved(); onClose();
    } catch (e) {
      toast.error(friendlyError(e, 'Could not record recovery.'));
    } finally { setSaving(false); }
  };

  return (
    <ModalShell
      title={`${editing ? 'Edit recovery' : 'Recover advance'} — ${advance.employeeName}`}
      onClose={onClose}>
      <div className="space-y-3">
        <p className="text-xs text-slate-500">
          Advance outstanding {formatCurrency(
            Number(advance.outstanding) + (editing ? Number(editing.amount) : 0))}.
          Over-recovery is blocked.
        </p>
        <div>
          <label className={labelCls}>Recovery by</label>
          <select className={inputCls} value={type}
            onChange={e => setType(e.target.value as AdvanceRecoveryType)}>
            {(Object.keys(RECOVERY_LABELS) as AdvanceRecoveryType[]).map(t => (
              <option key={t} value={t}>{RECOVERY_LABELS[t]}</option>
            ))}
          </select>
        </div>
        {type === 'salaryDeduction' && (
          <>
            <div>
              <label className={labelCls}>Gross salary bill</label>
              <select className={inputCls} value={billId}
                onChange={e => setBillId(e.target.value)}>
                {salaryBills.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.category} — {b.description || b.vendorName || 'Bill'} ·
                    gross {formatCurrency(b.amount)} · balance {formatCurrency(
                      b.balance + (editing?.salaryBillId === b.id
                        ? Number(editing.amount) : 0))}
                    {b.dueDate ? ` · due ${b.dueDate}` : ''}
                  </option>
                ))}
              </select>
              {!salaryBills.length && (
                <p className="text-xs text-rose-600 mt-1">
                  No open salary bill. Generate the recurring salary bill first,
                  then deduct here and pay the net remainder normally.
                </p>
              )}
            </div>
            <div>
              <label className={labelCls}>Salary month</label>
              <input className={inputCls} type="month" value={salaryMonth}
                onChange={e => setSalaryMonth(e.target.value)} />
            </div>
          </>
        )}
        {type === 'cashOnline' && (
          <div>
            <label className={labelCls}>Received in Cash / Online</label>
            <select className={inputCls} value={accountId}
              onChange={e => setAccountId(e.target.value)}>
              {options.sourceAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.name} — {formatCurrency(a.balance)}
                </option>
              ))}
            </select>
          </div>
        )}
        {type === 'allowanceOveruse' && (
          <p className="text-xs text-slate-600 bg-amber-50 border border-amber-100 rounded-xl p-3">
            {advance.employeeName} allowance payable{' '}
            {formatCurrency((employee?.allowancePayable || 0)
              + (editing?.recoveryType === 'allowanceOveruse'
                ? Number(editing.amount) : 0))}.
            This settles overuse/coil payable separately from salary; no cash moves.
          </p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <div><label className={labelCls}>Amount</label>
            <input className={inputCls} type="number" value={amount}
              onChange={e => setAmount(e.target.value)} /></div>
          <div><label className={labelCls}>Date</label>
            <input className={inputCls} type="date" value={date}
              onChange={e => setDate(e.target.value)} /></div>
        </div>
        <input className={inputCls} placeholder="Reference (optional)"
          value={reference} onChange={e => setReference(e.target.value)} />
        <input className={inputCls} placeholder="Note (optional)"
          value={note} onChange={e => setNote(e.target.value)} />
        <div className="text-xs text-slate-600 bg-violet-50 border border-violet-100 rounded-xl p-3">
          {type === 'salaryDeduction' && bill
            ? <>Gross salary {formatCurrency(bill.amount)} stays the expense.
                Deduction {formatCurrency(amt)} settles part of the bill;
                net salary cash to pay = bill balance after deduction{' '}
                {formatCurrency(Math.max(0,
                  bill.balance
                  + (editing?.salaryBillId === bill.id ? Number(editing.amount) : 0)
                  - amt))}.</>
            : <>Max recoverable now {formatCurrency(maxAmount)}.
                Advance receivable falls {formatCurrency(amt)}.</>}
        </div>
        <button disabled={saving} onClick={() => void submit()}
          className="w-full py-3 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50">
          {saving ? 'Saving…' : editing ? 'Save recovery' : 'Record recovery'}
        </button>
      </div>
    </ModalShell>
  );
};

// Employee own advances after code entry (used inside code entry view).
export const EmployeeAdvancesByCodeView: React.FC<{
  shopId: string; code: string;
}> = ({ shopId, code }) => {
  const [data, setData] = useState<EmployeeAdvancesByCode | null>(null);
  const [month, setMonth] = useState(todayKey().slice(0, 7));
  const [statement, setStatement] = useState<EmployeeSalaryStatement | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchEmployeeSalaryStatementByCode(shopId, code, month)
      .then(d => { if (!cancelled) setStatement(d); })
      .catch(() => { if (!cancelled) setStatement(null); });
    return () => { cancelled = true; };
  }, [shopId, code, month]);
  useEffect(() => {
    let cancelled = false;
    fetchEmployeeAdvancesByCode(shopId, code)
      .then(d => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setData(null); });
    return () => { cancelled = true; };
  }, [shopId, code]);
  if ((!data || data.status !== 'ok' || !data.advances?.length) && !statement) {
    return null;
  }
  return (
    <div className="space-y-4">
      <div className="flex items-end gap-2">
        <div>
          <label className={labelCls}>Statement month</label>
          <input className={inputCls} type="month" value={month}
            onChange={e => e.target.value && setMonth(e.target.value)} />
        </div>
      </div>
      {statement && <SalaryStatementCard statement={statement} />}
      {data?.advances?.length ? (
    <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-3">
      <h3 className="font-bold text-slate-900 flex items-center gap-2">
        <HandCoins size={18} className="text-violet-600" />
        My Advance — outstanding {formatCurrency(data.totalOutstanding || 0)}
      </h3>
      {data.advances.map(a => (
        <div key={a.id} className="bg-slate-50 rounded-xl p-4 text-sm">
          <p className="font-semibold text-slate-800">
            {a.shopName} · {formatCurrency(a.amount)} advance ·{' '}
            {formatCurrency(a.outstanding)} outstanding
          </p>
          <p className="text-xs text-slate-500">
            {String(a.advanceDate).slice(0, 10)}
            {a.recoverySalaryMonth
              ? ` · recover from salary ${a.recoverySalaryMonth}` : ''}
            {a.installmentAmount
              ? ` · installment ${formatCurrency(a.installmentAmount)}` : ''}
            {a.status === 'reversed' ? ' · reversed' : ''}
          </p>
          {a.recoveries.filter(r => r.status === 'posted').map(r => (
            <p key={r.id} className="text-xs text-slate-500 mt-1">
              {String(r.recoveryDate).slice(0, 10)} ·{' '}
              {RECOVERY_LABELS[r.recoveryType]} {formatCurrency(r.amount)}
              {r.salaryMonth ? ` · salary ${r.salaryMonth}` : ''}
            </p>
          ))}
        </div>
      ))}
    </div>
      ) : null}
    </div>
  );
};

// Official printable salary / advance statement (admin any employee,
// employee own only via code). Print opens a clean A4 statement.
export function printSalaryStatement(s: EmployeeSalaryStatement) {
  const esc = (v: unknown) => String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const money = (v: number) => `Rs ${Number(v || 0).toLocaleString('en-PK', {
    minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const day = (v?: string | null) => v ? String(v).slice(0, 10) : '—';
  const rows = (items: string[]) => items.length
    ? items.join('') : '<tr><td colspan="3">None</td></tr>';
  const html = `<!doctype html><html><head><meta charset="utf-8">
<title>Salary Statement — ${esc(s.employeeName)} — ${esc(s.month)}</title>
<style>
body{font-family:Arial,sans-serif;color:#111;margin:32px;font-size:13px}
h1{font-size:20px;margin:0}h2{font-size:14px;margin:22px 0 8px}
.sub{color:#555;margin-top:4px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin-top:16px}
table{width:100%;border-collapse:collapse;margin-top:6px}
th,td{border:1px solid #ccc;padding:7px 9px;text-align:left}
th{background:#f3f0ff}.r{text-align:right}.total{font-weight:bold;background:#fafafa}
.foot{margin-top:24px;color:#555;font-size:11px}
@media print{body{margin:12mm}}
</style></head><body>
<h1>${esc(s.shopName)}</h1>
<div class="sub">Employee Salary / Advance Statement</div>
<div class="grid">
<div><b>Employee:</b> ${esc(s.employeeName)}</div>
<div><b>Period:</b> ${esc(s.periodStart)} to ${esc(s.periodEnd)} (${esc(s.month)})</div>
<div><b>Generated:</b> ${esc(day(s.generatedAt))}</div>
<div><b>Statement:</b> Salary, advances, deductions and balance</div>
${s.salaryCycle ? `<div><b>Salary cycle:</b> ${esc(s.salaryCycle.cycleStart)} to ${esc(s.salaryCycle.cycleEnd)}</div>
<div><b>Accrual:</b> ${s.salaryCycle.accrualMode === 'dailySplit' ? 'Daily split across calendar months' : `Cycle-start month (${esc(s.salaryCycle.accrualMonth)})`}</div>
<div><b>Payment due:</b> ${esc(s.salaryCycle.dueDate)}</div>
<div><b>Accrued till date:</b> ${money(s.salaryCycle.accruedTillDate)}</div>` : ''}
</div>
<h2>Salary</h2>
<table><tr><th>Item</th><th class="r">Amount</th></tr>
<tr><td>Gross salary for month</td><td class="r">${money(s.grossSalary)}</td></tr>
<tr><td>Less: advance salary deductions</td><td class="r">(${money(s.advanceSalaryDeductions)})</td></tr>
<tr><td>Less: salary cash/online already paid${s.salaryCashPaidDate ? ` (${day(s.salaryCashPaidDate)})` : ''}</td><td class="r">(${money(s.salaryCashPaid)})</td></tr>
<tr class="total"><td>Net pending salary left to receive</td><td class="r">${money(s.netPendingSalary)}</td></tr>
</table>
<h2>Advances taken in month</h2>
<table><tr><th>Date</th><th>Detail</th><th class="r">Amount</th></tr>
${rows(s.advancesTaken.map(a => `<tr><td>${day(a.advanceDate)}</td><td>${esc([a.sourceAccountName, a.reference, a.note].filter(Boolean).join(' · '))}</td><td class="r">${money(a.amount)}</td></tr>`))}
<tr class="total"><td colspan="2">Total advances taken</td><td class="r">${money(s.advancesTakenTotal)}</td></tr>
</table>
<h2>Deductions / repayments in month</h2>
<table><tr><th>Date</th><th>Detail</th><th class="r">Amount</th></tr>
${rows(s.recoveries.map(r => `<tr><td>${day(r.recoveryDate)}</td><td>${esc(RECOVERY_LABELS[r.recoveryType])}${r.salaryMonth ? ` · salary ${esc(r.salaryMonth)}` : ''}${r.accountName ? ` · ${esc(r.accountName)}` : ''}</td><td class="r">${money(r.amount)}</td></tr>`))}
<tr><td colspan="2">Cash/online repayments</td><td class="r">${money(s.cashRepaymentsTotal)}</td></tr>
<tr><td colspan="2">Allowance overuse deductions</td><td class="r">${money(s.allowanceOveruseDeductionsTotal)}</td></tr>
</table>
<h2>Balance carried forward</h2>
<table><tr><th>Item</th><th class="r">Amount</th></tr>
<tr class="total"><td>Outstanding advance carried forward</td><td class="r">${money(s.outstandingAdvanceCarriedForward)}</td></tr>
<tr><td>Allowance overuse payable still outstanding</td><td class="r">${money(s.allowancePayableOutstanding)}</td></tr>
<tr class="total"><td>Net pending salary left to receive</td><td class="r">${money(s.netPendingSalary)}</td></tr>
</table>
<p class="foot">${esc(s.note)}</p>
<script>window.onload=()=>window.print()</script>
</body></html>`;
  const win = window.open('', '_blank');
  if (!win) {
    toast.error('Allow pop-ups to print the statement, or use browser Print.');
    return;
  }
  win.document.write(html);
  win.document.close();
}

export const SalaryStatementCard: React.FC<{
  statement: EmployeeSalaryStatement;
}> = ({ statement: s }) => (
  <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="font-bold text-slate-900">
          Salary / Advance Statement — {s.employeeName} · {s.month}
        </h3>
        <p className="text-xs text-slate-500">
          {s.shopName} · {s.periodStart} to {s.periodEnd} ·
          generated {String(s.generatedAt).slice(0, 10)}
        </p>
      </div>
      <button onClick={() => printSalaryStatement(s)}
        className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold">
        Print / PDF statement
      </button>
    </div>
    {s.salaryCycle && (
      <p className="text-xs text-slate-600 bg-violet-50 rounded-xl p-3">
        Salary cycle <b>{s.salaryCycle.cycleStart} to {s.salaryCycle.cycleEnd}</b>
        {' '}· accrual {s.salaryCycle.accrualMode === 'dailySplit'
          ? 'daily split across calendar months'
          : `cycle-start month ${s.salaryCycle.accrualMonth}`}
        {' '}· payment due <b>{s.salaryCycle.dueDate}</b>
        {' '}· accrued till date <b>{formatCurrency(s.salaryCycle.accruedTillDate)}</b>
        {s.salaryCycle.joiningDate
          ? ` · joined ${s.salaryCycle.joiningDate}` : ''}
      </p>
    )}
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
      {[
        ['Gross salary', s.grossSalary],
        ['Advance salary deductions', -s.advanceSalaryDeductions],
        ['Salary cash already paid', -s.salaryCashPaid],
        ['Net pending salary', s.netPendingSalary],
        ['Advances taken', s.advancesTakenTotal],
        ['Cash repayments', s.cashRepaymentsTotal],
        ['Allowance overuse deductions', s.allowanceOveruseDeductionsTotal],
        ['Advance carried forward', s.outstandingAdvanceCarriedForward],
      ].map(([label, value]) => (
        <div key={String(label)} className="bg-slate-50 rounded-xl p-3">
          <span className="block text-[10px] font-bold uppercase tracking-widest text-slate-400">
            {label}
          </span>
          <b className="text-slate-900">{formatCurrency(Number(value))}</b>
        </div>
      ))}
    </div>
    {!!s.advancesTaken.length && (
      <div className="text-xs text-slate-600 space-y-1">
        <p className="font-bold text-slate-800">Advances taken</p>
        {s.advancesTaken.map(a => (
          <p key={a.id}>
            {String(a.advanceDate).slice(0, 10)} · {formatCurrency(a.amount)}
            {a.sourceAccountName ? ` · ${a.sourceAccountName}` : ''}
            {' '}· outstanding {formatCurrency(a.outstanding)}
          </p>
        ))}
      </div>
    )}
    {!!s.recoveries.length && (
      <div className="text-xs text-slate-600 space-y-1">
        <p className="font-bold text-slate-800">Deductions / repayments</p>
        {s.recoveries.map(r => (
          <p key={r.id}>
            {String(r.recoveryDate).slice(0, 10)} ·{' '}
            {RECOVERY_LABELS[r.recoveryType]} {formatCurrency(r.amount)}
            {r.salaryMonth ? ` · salary ${r.salaryMonth}` : ''}
          </p>
        ))}
      </div>
    )}
    <p className="text-[11px] text-slate-400">{s.note}</p>
  </div>
);
