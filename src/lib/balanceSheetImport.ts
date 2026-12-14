export type BalanceSheetImportStage = 'template' | 'coaSeed';

export class BalanceSheetImportError extends Error {
  readonly stage: BalanceSheetImportStage;
  readonly cause: unknown;

  constructor(stage: BalanceSheetImportStage, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause || 'Unknown error');
    super(stage === 'template'
      ? `Opening draft import failed: ${detail}`
      : `Opening draft imported, but Chart of Accounts seed failed: ${detail}`);
    this.name = 'BalanceSheetImportError';
    this.stage = stage;
    this.cause = cause;
  }
}

/**
 * Runs the two server writes in order and never swallows a failure.
 * Keeping the operations injected makes the stage/error behaviour testable
 * without a live Supabase client.
 */
export async function runBalanceSheetDraftImport<TDraft>(
  draft: TDraft,
  operations: {
    applyTemplate: (draft: TDraft) => Promise<unknown>;
    applyCoaSeed: () => Promise<unknown>;
  },
): Promise<void> {
  try {
    await operations.applyTemplate(draft);
  } catch (error) {
    throw new BalanceSheetImportError('template', error);
  }

  try {
    await operations.applyCoaSeed();
  } catch (error) {
    throw new BalanceSheetImportError('coaSeed', error);
  }
}
