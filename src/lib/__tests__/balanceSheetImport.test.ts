import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BalanceSheetImportError,
  runBalanceSheetDraftImport,
} from '../balanceSheetImport';

test('draft import applies template before COA seed', async () => {
  const calls: string[] = [];
  await runBalanceSheetDraftImport({ id: 'draft' }, {
    applyTemplate: async draft => { calls.push(`template:${draft.id}`); },
    applyCoaSeed: async () => { calls.push('coaSeed'); },
  });
  assert.deepEqual(calls, ['template:draft', 'coaSeed']);
});

test('draft import surfaces template failure and does not seed COA', async () => {
  let seeded = false;
  await assert.rejects(
    runBalanceSheetDraftImport({}, {
      applyTemplate: async () => { throw new Error('permission denied'); },
      applyCoaSeed: async () => { seeded = true; },
    }),
    (error: unknown) => {
      assert.ok(error instanceof BalanceSheetImportError);
      assert.equal(error.stage, 'template');
      assert.match(error.message, /Opening draft import failed: permission denied/);
      return true;
    },
  );
  assert.equal(seeded, false);
});

test('draft import surfaces COA seed failure after template succeeds', async () => {
  await assert.rejects(
    runBalanceSheetDraftImport({}, {
      applyTemplate: async () => undefined,
      applyCoaSeed: async () => { throw new Error('seed RPC missing'); },
    }),
    (error: unknown) => {
      assert.ok(error instanceof BalanceSheetImportError);
      assert.equal(error.stage, 'coaSeed');
      assert.match(error.message, /Opening draft imported, but Chart of Accounts seed failed: seed RPC missing/);
      return true;
    },
  );
});
