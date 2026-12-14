import React from 'react';
import { ChartOfAccountsReport } from '../components/reports/BalanceSheetReport';

const ChartOfAccounts: React.FC = () => (
  <div className="space-y-6 animate-in fade-in duration-500 pb-12">
    <ChartOfAccountsReport />
  </div>
);
export default ChartOfAccounts;
