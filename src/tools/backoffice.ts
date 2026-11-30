import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { YukiClient } from '../yuki-client.js';
import { rowsOfOneKind } from './rows.js';

/**
 * Register tools for the Yuki Backoffice service.
 *
 * Backoffice.asmx exposes documents and questions that require manual
 * review by the accountant before they can be processed.
 *
 * Yuki service: Backoffice.asmx
 * Note: uses sessionID / administrationID (uppercase D), same as Accounting.asmx.
 */
export function registerBackofficeTools(server: McpServer, client: YukiClient): void {
  /**
   * get_workflow
   *
   * Retrieve backoffice workflow items — documents (purchase and sales invoices)
   * that could not be processed automatically and are waiting to be reviewed
   * and booked by the accountant.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_workflow',
    {
      description:
        'Retrieve the Yuki backoffice workflow items for an administration. ' +
        'These are documents (purchase and sales invoices) that could not be processed ' +
        'automatically and are waiting to be reviewed and booked by the accountant. ' +
        'Returns count and documents: one entry per waiting document. Nothing waiting gives count 0 and an ' +
        'empty list. An answer in a form the tool does not know comes back as result, with a note.',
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
        if (!adminId) {
          throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        }

        const sessionID = await client.getSessionID(adminId);

        // Backoffice.asmx uses sessionID / administrationID (uppercase D)
        const result = await client.callSoap({
          service: 'Backoffice.asmx',
          method: 'GetWorkflow',
          params: {
            sessionID,
            administrationID: adminId,
          },
        });

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(listOrAnswer(result, 'Workflow', 'documents'), null, 2),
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

  /**
   * get_outstanding_questions
   *
   * Retrieve outstanding backoffice questions for an administration.
   * These are questions raised by the accountant that require a response
   * before the related documents can be processed.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_outstanding_questions',
    {
      description:
        'Retrieve outstanding backoffice questions for an administration in Yuki. ' +
        'These are questions raised by the accountant that require a response ' +
        'before the related documents can be processed. ' +
        'Returns count and questions: one entry per question. No questions gives count 0 and an empty list. ' +
        'An answer in a form the tool does not know comes back as result, with a note.',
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
        if (!adminId) {
          throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        }

        const sessionID = await client.getSessionID(adminId);

        const result = await client.callSoap({
          service: 'Backoffice.asmx',
          method: 'GetOutstandingQuestions',
          params: {
            sessionID,
            administrationID: adminId,
          },
        });

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(listOrAnswer(result, 'OutstandingQuestions', 'questions'), null, 2),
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
 * `count` and the rows under `name`.
 *
 * The demo administration has no workflow documents and no outstanding questions, so the rows of
 * these two answers were never seen. The rows are taken to be the one kind of element inside
 * Yuki's wrapper. An answer of another form is passed on as `result`, with a note, rather than
 * refused: nothing is known about it that would justify an error.
 */
function listOrAnswer(result: unknown, wrapper: string, name: string): Record<string, unknown> {
  const rows = rowsOfOneKind(result, wrapper);
  if (!rows) {
    return {
      success: true,
      note: `Yuki answered in a form this tool does not know. The answer is passed on as result, without count and ${name}.`,
      result,
    };
  }
  return { success: true, count: rows.length, [name]: rows };
}
