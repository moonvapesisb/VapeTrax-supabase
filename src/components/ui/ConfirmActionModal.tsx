import React, { useState } from 'react';
import { X } from 'lucide-react';

// In-app confirmation dialog. Replaces window.confirm / window.prompt,
// which some browsers (and agent-driven browsers) suppress silently,
// making the action button appear to do nothing.
export const ConfirmActionModal: React.FC<{
  title: string;
  lines: string[];
  confirmLabel: string;
  danger?: boolean;
  reasonLabel?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}> = ({ title, lines, confirmLabel, danger, reasonLabel, busy,
        onCancel, onConfirm }) => {
  const [reason, setReason] = useState('');
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog" aria-modal="true" aria-label={title}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-lg font-bold text-slate-900">{title}</h3>
          <button onClick={onCancel} aria-label="Close" disabled={busy}
            className="p-2 rounded-lg hover:bg-slate-100 disabled:opacity-50">
            <X size={18} />
          </button>
        </div>
        <div className="text-sm text-slate-600 space-y-1.5">
          {lines.map((line, i) => (
            <p key={i} className={i === 0 ? 'font-semibold text-slate-800' : ''}>
              {line}
            </p>
          ))}
        </div>
        {reasonLabel && (
          <label className="block text-xs font-bold text-slate-500 mt-4">
            {reasonLabel}
            <input
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm mt-1"
              value={reason} onChange={e => setReason(e.target.value)}
              placeholder="Reason (optional)" />
          </label>
        )}
        <div className="flex gap-2 mt-5">
          <button onClick={onCancel} disabled={busy}
            className="flex-1 py-3 rounded-xl bg-slate-100 text-slate-700 font-bold disabled:opacity-50">
            Cancel
          </button>
          <button onClick={() => onConfirm(reason)} disabled={busy}
            className={`flex-1 py-3 rounded-xl text-white font-bold disabled:opacity-50 ${
              danger ? 'bg-rose-600 hover:bg-rose-700'
                     : 'bg-teal-600 hover:bg-teal-700'}`}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
