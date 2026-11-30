import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { YukiClient } from '../yuki-client.js';
import { rowsOf } from './rows.js';


/**
 * Register tools for working with the Yuki chart of accounts.
 *
 * GLAccountBalance returns the GL accounts that Yuki has bookings for up to a given date,
 * with that balance. The whole chart of accounts is GetGLAccountScheme, see
 * get_gl_account_scheme.
 *
 * Yuki service: Accounting.asmx
 * Method:       GLAccountBalance(sessionID, administrationID, transactionDate)
 */
export function registerAccountingTools(server: McpServer, client: YukiClient): void {
  /**
   * get_gl_accounts
   *
   * Retrieve the GL accounts (grootboekrekeningen) with bookings up to a
   * given date. Returns the account code, balance type, description and amount.
   *
   * Use this to:
   *   - Find the GL account code for a bank account before calling get_transactions
   *   - Understand the account structure before booking a journal entry
   *   - Get a financial snapshot (balance sheet / P&L) at a specific date
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_gl_accounts',
    {
      description:
        'Retrieve the balance of GL accounts (grootboekrekeningen) on a given date. ' +
        'Use this to find account codes (e.g. bank account codes) or get a financial snapshot. ' +
        'Yuki sends the accounts that were booked on, not the whole chart: get_gl_account_scheme lists every account. ' +
        'Returns count and accounts: one entry per account with @_Code, @_BalanceType (B for a balance sheet ' +
        'account, W for a profit and loss account), Description and Amount. No accounts gives count 0 and an ' +
        "empty list. Defaults to today's date if no date is provided.",
      inputSchema: {
        date: z.string().optional().describe('Date for the balance snapshot in YYYY-MM-DD format. Defaults to today.'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ date, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) {
          throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        }

        const sessionID = await client.getSessionID(adminId);

        // Default to today's date in ISO format when not specified
        const transactionDate = date ?? new Date().toISOString().split('T')[0];

        const result = await client.callSoap({
          service: 'Accounting.asmx',
          method: 'GLAccountBalance',
          params: {
            sessionID,
            administrationID: adminId,
            transactionDate,
          },
        });

        // Both balance methods answer <GLAccountBalance><GLAccount Code="…" BalanceType="…">
        const accounts = rowsOf(result, 'GLAccount', 'GLAccountBalance');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  count: accounts.length,
                  balanceDate: transactionDate,
                  accounts,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ success: false, error: message }, null, 2),
            },
          ],
          isError: true,
        };
      }
    },
  );
}

/**
 * Register additional accounting tools (fiscal variants and revenue).
 * Called separately from registerAccountingTools so each can be exported
 * and imported individually if needed.
 */
export function registerAccountingExtendedTools(server: McpServer, client: YukiClient): void {
  // ── get_gl_accounts_fiscal ─────────────────────────────────────────────────

  /**
   * get_gl_accounts_fiscal
   *
   * Retrieve all GL accounts with their balance at a given date, *including*
   * fiscal corrections (e.g. end-of-year accruals, depreciation entries posted
   * after the commercial year-end).
   *
   * Use this instead of get_gl_accounts when you need a balance that matches
   * Yuki's fiscal reporting view rather than the commercial/operational view.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_gl_accounts_fiscal',
    {
      description:
        'Retrieve the balance of GL accounts on a given date, including fiscal corrections (fiscale stand). ' +
        'Use this for balance sheet and P&L views that must match Yuki fiscal reports. ' +
        'For the commercial/operational view use get_gl_accounts instead. ' +
        'Returns count and accounts in the same form as get_gl_accounts.',
      inputSchema: {
        date: z
          .string()
          .optional()
          .describe("Date for the balance snapshot in YYYY-MM-DD format. Defaults to today."),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ date, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);
        const transactionDate = date ?? new Date().toISOString().split('T')[0];

        const result = await client.callSoap({
          service: 'Accounting.asmx',
          method: 'GLAccountBalanceFiscal',
          params: { sessionID, administrationID: adminId, transactionDate },
        });

        // Both balance methods answer <GLAccountBalance><GLAccount Code="…" BalanceType="…">
        const accounts = rowsOf(result, 'GLAccount', 'GLAccountBalance');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                { success: true, count: accounts.length, balanceDate: transactionDate, fiscal: true, accounts },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message }, null, 2) }],
          isError: true,
        };
      }
    },
  );

  // ── get_net_revenue ────────────────────────────────────────────────────────

  /**
   * get_net_revenue
   *
   * Retrieve the net revenue (netto-omzet) for an administration within a
   * date range. Optionally includes fiscal corrections.
   *
   * Use this for revenue dashboards, period comparisons, and quick P&L checks
   * without having to sum individual GL account balances manually.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_net_revenue',
    {
      description:
        'Retrieve net revenue (netto-omzet) for an administration within a date range. ' +
        'Set fiscal=true to include fiscal corrections (matches Yuki fiscal reports).',
      inputSchema: {
        startDate: z.string().describe('Start date in YYYY-MM-DD format (inclusive)'),
        endDate: z.string().describe('End date in YYYY-MM-DD format (inclusive)'),
        fiscal: z
          .boolean()
          .optional()
          .default(false)
          .describe('Include fiscal corrections. Default false (commercial view).'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ startDate, endDate, fiscal, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        const sessionID = await client.getSessionID(adminId);
        const method = fiscal ? 'NetRevenueFiscal' : 'NetRevenue';

        const result = await client.callSoap({
          service: 'Accounting.asmx',
          method,
          params: { sessionID, administrationID: adminId, StartDate: startDate, EndDate: endDate },
        });

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                { success: true, period: { startDate, endDate }, fiscal: fiscal ?? false, result },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error: message }, null, 2) }],
          isError: true,
        };
      }
    },
  );
}
