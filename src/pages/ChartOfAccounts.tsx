import React from 'react';
import { ChartOfAccountsManager } from '../components/coa/ChartOfAccountsManager';

// Sidebar Chart of Account contains ONLY the chart (QBO-style account list).
// Balance Sheet, Profit & Loss and Cash Flow reports live in Detailed Reports.
const ChartOfAccounts: React.FC = () => (
  <div className="space-y-6 animate-in fade-in duration-500 pb-12">
    <ChartOfAccountsManager mode="manage" />
  </div>
);
export default ChartOfAccounts;
