import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { YukiClient } from '../yuki-client.js';
import { outstandingItems, rowsOf } from './rows.js';

/**
 * Register tools for the Yuki AccountingInfo service.
 *
 * AccountingInfo.asmx provides richer read-only views of accounting data
 * that are not available through the main Accounting.asmx service:
 *
 *   - Full GL account scheme (codes, types, subtypes, active/inactive)
 *   - Fiscal period table (period names and date ranges per year)
 *   - Detailed transaction listing (includes document type, folder, period, project)
 *   - Transaction document download (retrieve the source PDF as base64)
 *   - Opening balances per GL account per fiscal year
 *
 * Yuki service: AccountingInfo.asmx
 * Note: uses sessionID / administrationID (uppercase D), same as Accounting.asmx.
 */
export function registerAccountingInfoTools(server: McpServer, client: YukiClient): void {
  // ── get_gl_account_scheme ────────────────────────────────────────────────────

  /**
   * get_gl_account_scheme
   *
   * Retrieve the complete GL account scheme (rekeningschema) for an
   * administration: all account codes with their type, subtype, and
   * active/inactive status.
   *
   * Use this instead of get_gl_accounts when you need the full account
   * definition (type, subtype, enabled flag) rather than current balances.
   * Useful for building GL account pickers, validating codes before booking,
   * or understanding the chart-of-accounts structure.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_gl_account_scheme',
    {
      description:
        'Retrieve the complete GL account scheme (rekeningschema) for an administration. ' +
        'Returns count and accounts: one entry per account with code, type, subtype, isEnabled, descripton ' +
        "(Yuki's spelling), isVATApplicable, deductableVATPercentage and professionalPercentage. " +
        'Use this to validate GL codes before booking or to build account pickers. ' +
        'For current balances use get_gl_accounts instead.',
      inputSchema: {
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'AccountingInfo.asmx',
          method: 'GetGLAccountScheme',
          params: { sessionID, administrationID: adminId },
        });

        // AccountingInfo puts the rows directly in the result. The row is <GlAccount>, with a lower-case l.
        const accounts = rowsOf(result, 'GlAccount');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ success: true, count: accounts.length, accounts }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // ── get_period_table ─────────────────────────────────────────────────────────

  /**
   * get_period_table
   *
   * Retrieve the fiscal period table for a given year: period names, numbers,
   * and the date range each period covers.
   *
   * This is essential for Theun's depreciation and salary reports, which need
   * to display "the last period in which a booking was made" in human-readable
   * form (e.g. "Periode 3 · maart 2025") rather than a raw date.
   *
   * Use the returned period names to annotate gl_balances and
   * workflow_snapshots in the monorepo dashboard.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_period_table',
    {
      description:
        'Retrieve the fiscal period table (periodeoverzicht) for a given fiscal year. ' +
        'Returns count and periods. Yuki answers with one record for the year: name (the administration), ' +
        'period (the first day), wholePeriod (the first and the last day) and ISO8601Period. ' +
        'No record for the year gives count 0 and an empty list.',
      inputSchema: {
        yearId: z
          .number()
          .int()
          .describe('Fiscal year as a 4-digit integer (e.g. 2025).'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ yearId, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'AccountingInfo.asmx',
          method: 'GetPeriodDateTable',
          params: { sessionID, administrationID: adminId, yearID: yearId },
        });

        // Not a list in Yuki's schema: the result is one AdministrationPeriod record, or empty
        const record = result !== null && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
        const periods = record && Object.keys(record).some((key) => !key.startsWith('@_')) ? [record] : [];

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ success: true, yearId, count: periods.length, periods }, null, 2),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // ── get_gl_transactions_detailed ────────────────────────────────────────────

  /**
   * get_gl_transactions_detailed
   *
   * Retrieve a detailed transaction listing for a GL account (or all accounts)
   * within a date range. Returns richer data than get_transactions:
   * document type, archive folder, fiscal period ID, project code,
   * mutation user, and company name.
   *
   * Use this when you need to determine *when* a specific type of booking
   * (e.g. depreciation, salary journal) was last made on an account, or
   * when you need to link a transaction back to its source document.
   *
   * financialMode: '1' = fiscal (default, matches Yuki's fiscal year),
   *                '0' = commercial (calendar year).
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_gl_transactions_detailed',
    {
      description:
        'Retrieve detailed transaction data for a GL account within a date range. ' +
        'Returns richer fields than get_transactions: document type, archive folder, ' +
        'fiscal period ID, project code, and mutation user. ' +
        'Leave glAccountCode empty to fetch all accounts. ' +
        'Returns count and transactions; nothing in the period gives count 0 and an empty list. ' +
        'Use this to find the last period in which a depreciation or salary booking was made.',
      inputSchema: {
        startDate: z.string().describe('Start date in YYYY-MM-DD format (inclusive)'),
        endDate: z.string().describe('End date in YYYY-MM-DD format (inclusive)'),
        glAccountCode: z
          .string()
          .optional()
          .describe('GL account code to filter (e.g. "0300" for depreciation). Leave empty for all accounts.'),
        financialMode: z
          .enum(['0', '1'])
          .optional()
          .default('1')
          .describe("Financial mode: '1' = fiscal (default), '0' = commercial."),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ startDate, endDate, glAccountCode, financialMode, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'AccountingInfo.asmx',
          method: 'GetTransactionDetails',
          params: {
            sessionID,
            administrationID: adminId,
            GLAccountCode: glAccountCode ?? '',
            StartDate: startDate,
            EndDate: endDate,
            financialMode: financialMode ?? '1',
          },
        });

        const transactions = rowsOf(result, 'TransactionInfo');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  count: transactions.length,
                  period: { startDate, endDate },
                  glAccountCode: glAccountCode ?? '(all)',
                  financialMode,
                  transactions,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // ── get_transaction_document ─────────────────────────────────────────────────

  /**
   * get_transaction_document
   *
   * Download the source document (PDF) associated with a transaction in Yuki,
   * returned as a base64-encoded string.
   *
   * Use the transactionId from a get_gl_transactions_detailed response (the `id`
   * or `hID` field). Useful for retrieving the original invoice PDF from a
   * booked transaction for verification or re-archival.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_transaction_document',
    {
      description:
        'Download the source document (PDF) for a booked transaction, returned as base64. ' +
        'Use the transaction ID from get_gl_transactions_detailed. ' +
        'Returns fileName and base64-encoded fileData.',
      inputSchema: {
        transactionId: z
          .string()
          .describe('Transaction ID (from the id or hID field in get_gl_transactions_detailed).'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ transactionId, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'AccountingInfo.asmx',
          method: 'GetTransactionDocument',
          params: { sessionID, administrationID: adminId, transactionID: transactionId },
        });

        // Result shape: { fileName: string, filedata: string (base64) }
        const doc = result as Record<string, unknown>;
        const fileName = doc['fileName'] ?? doc['FileName'] ?? null;
        const fileData = doc['filedata'] ?? doc['fileData'] ?? doc['FileData'] ?? null;

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  transactionId,
                  fileName,
                  fileDataBase64: fileData,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // ── get_missing_invoices ─────────────────────────────────────────────────────

  /**
   * get_missing_invoices
   *
   * Retrieve bank payments for which no purchase invoice has been delivered yet
   * — equivalent to "Postbus → Ontbrekende facturen" / "Aan te leveren
   * inkoopfacturen" in the Yuki web interface.
   *
   * How it works: uses OutstandingCreditorItems with includeBankTransactions=true
   * and keeps the bank-side items: payments that Yuki has matched to a creditor
   * but for which no purchase invoice document has been uploaded. The <Type>
   * label of those items depends on the region of the administration — Dutch
   * administrations report "Afschriftregel", Belgian ones "Banktransactie" and
   * "Creditcardbetaling" (see DEFAULT_MISSING_INVOICE_TYPES). The documentID on
   * each item refers to the bank statement, not to a purchase invoice.
   *
   * Yuki service: Accounting.asmx · OutstandingCreditorItems
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_missing_invoices',
    {
      description:
        'Retrieve bank payments that still need a matching purchase invoice — ' +
        'equivalent to "Postbus → Ontbrekende facturen" in the Yuki web interface. ' +
        'Returns count and missingInvoices: creditor name, creditor ID, open amount, date, and bank description ' +
        'for each unmatched payment. ' +
        'Use upload_document or process_purchase_invoice to resolve items in this list.',
      inputSchema: {
        types: z
          .array(z.string())
          .optional()
          .describe(
            '<Type> labels to treat as unmatched bank payments. Defaults to ' +
              `${DEFAULT_MISSING_INVOICE_TYPES.join(', ')} (Dutch and Belgian labels). ` +
              'Override when the response reports other labels in typesSeen.',
          ),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ types, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'Accounting.asmx',
          method: 'OutstandingCreditorItems',
          params: {
            sessionID,
            administrationID: adminId,
            includeBankTransactions: true,
            sortOrder: 'DateDesc',
          },
        });

        const items = outstandingItems(result, 'OutstandingCreditorItems') as Array<Record<string, unknown>>;

        // Keep the bank-side items; invoice-side items ("Aankoopfactuur",
        // "Aankoop creditnota", …) are open purchase invoices, not missing ones.
        // typesSeen is reported back so an unexpected label is easy to spot.
        const accepted = types && types.length > 0 ? types : DEFAULT_MISSING_INVOICE_TYPES;
        const typesSeen: Record<string, number> = {};
        const missing = items.filter((item) => {
          const type = readItemType(item) || '(empty)';
          typesSeen[type] = (typesSeen[type] ?? 0) + 1;
          return isMissingInvoiceType(type, accepted);
        });

        const invoices = missing.map((item) => ({
          type: readItemType(item),
          bankStatementDocumentId: item['DocumentID'] ?? item['documentID'] ?? null,
          date: item['Date'] ?? item['date'] ?? null,
          creditorName: item['Contact'] ?? item['ContactName'] ?? null,
          creditorId: item['ContactID'] ?? item['contactID'] ?? null,
          openAmount: item['OpenAmount'] ?? item['openAmount'] ?? null,
          originalAmount: item['OriginalAmount'] ?? item['originalAmount'] ?? null,
          description: item['Description'] ?? item['description'] ?? null,
          reference: item['Reference'] ?? item['reference'] ?? null,
          dueDate: item['DueDate'] ?? item['dueDate'] ?? null,
        }));

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  count: invoices.length,
                  totalItems: items.length,
                  typesSeen,
                  note:
                    'Bank payments without a matching purchase invoice. ' +
                    'Use upload_document or process_purchase_invoice to resolve each item. ' +
                    'If count is 0 while typesSeen lists bank-side labels, pass those labels via the types parameter.',
                  missingInvoices: invoices,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );

  // ── get_start_balances ───────────────────────────────────────────────────────

  /**
   * get_start_balances
   *
   * Retrieve the opening balances (beginbalansen) per GL account for a
   * specific fiscal year.
   *
   * Use this when building year-over-year comparisons or verifying that
   * opening entries match the closing balances of the prior year.
   *
   * financialMode: '1' = fiscal (default), '0' = commercial.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_start_balances',
    {
      description:
        'Retrieve opening balances (beginbalansen) per GL account for a fiscal year. ' +
        'Returns count and balances: accountID (the GL account code), accountDescription, and startBalance ' +
        'for each GL account. ' +
        'Use this for year-over-year balance verification.',
      inputSchema: {
        yearId: z
          .number()
          .int()
          .describe('Fiscal year as a 4-digit integer (e.g. 2025).'),
        financialMode: z
          .enum(['0', '1'])
          .optional()
          .default('1')
          .describe("Financial mode: '1' = fiscal (default), '0' = commercial."),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ yearId, financialMode, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'AccountingInfo.asmx',
          // Yuki spells this method with a lower-case l (AccountingInfo.wsdl)
          method: 'GetStartBalanceByGlAccount',
          params: {
            sessionID,
            administrationID: adminId,
            // The WSDL calls the year `bookyear`; under another name Yuki ignores it
            bookyear: yearId,
            financialMode: financialMode ?? '1',
          },
        });

        const balances = rowsOf(result, 'AccountStartBalance');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                { success: true, yearId, financialMode, count: balances.length, balances },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        return errorResponse(err);
      }
    },
  );
}

// ── Shared helpers ─────────────────────────────────────────────────────────────

// ── get_missing_invoices helpers ──────────────────────────────────────────────

/**
 * <Type> labels that OutstandingCreditorItems uses for bank-side items, i.e.
 * payments without a matching purchase invoice. The label depends on the region
 * of the administration: Dutch administrations report "Afschriftregel", Belgian
 * ones "Banktransactie" / "Creditcardbetaling". Invoice-side items
 * ("Aankoopfactuur", "Aankoop creditnota", …) never belong in this list.
 */
export const DEFAULT_MISSING_INVOICE_TYPES: readonly string[] = [
  'Afschriftregel',
  'Banktransactie',
  'Creditcardbetaling',
];

/**
 * Read the <Type> label of an OutstandingCreditorItems row. The element carries
 * an ID attribute, so fast-xml-parser returns it as { "@_ID": "", "#text": "…" }
 * rather than a plain string.
 */
export function readItemType(item: Record<string, unknown>): string {
  const raw = item['Type'] ?? item['type'];
  const text = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['#text'] : raw;
  return String(text ?? '').trim();
}

/** Case-insensitive membership test against the accepted bank-side labels. */
export function isMissingInvoiceType(
  type: string,
  accepted: readonly string[] = DEFAULT_MISSING_INVOICE_TYPES,
): boolean {
  const needle = type.trim().toLowerCase();
  return accepted.some((label) => label.trim().toLowerCase() === needle);
}

/** Uniform error response shape. */
function errorResponse(err: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  const message = err instanceof Error ? err.message : String(err);
  return {
    content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message }, null, 2) }],
    isError: true,
  };
}
