import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { YukiClient, XmlValue, escapeXml } from '../yuki-client.js';
import { outstandingItems } from './rows.js';

/**
 * Register tools for retrieving outstanding invoices from Yuki.
 *
 * Note: The Yuki SOAP API exposes outstanding (open) invoice items via
 * the Accounting service. Full invoice history with date-range filtering
 * is not available via SOAP — use the Yuki web interface or the
 * ProcessSalesInvoices/ProcessPurchaseInvoices methods for write operations.
 *
 * Sales receivables:  OutstandingDebtorItems
 * Purchase payables:  OutstandingCreditorItems
 *
 * Yuki service: Accounting.asmx
 */
export function registerInvoiceTools(server: McpServer, client: YukiClient): void {
  // ──────────────────────────────────────────────────────────────────────────
  // Sales invoices (debitors / receivables)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * get_sales_invoices
   *
   * Retrieve outstanding (unpaid) sales invoice items for an administration.
   * Returns debtor name, invoice reference, due date, open amount, and currency.
   *
   * Use this to track receivables: which customers still owe money, how much,
   * and for how long. Optionally filter by due date.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_sales_invoices',
    {
      description:
        'Retrieve outstanding (unpaid) sales invoices from Yuki. ' +
        'Returns count and invoices: one entry per outstanding item with @_ID, Date, Description, Contact (the ' +
        'name of the debtor), ContactID, OpenAmount, OriginalAmount, Type, Reference, DueDate, DocumentID and ' +
        "the contact's code, address and e-mail fields. Nothing outstanding gives count 0 and an empty list. " +
        'Optionally filter by due date cutoff using dateOutstanding.',
      inputSchema: {
        dateOutstanding: z
          .string()
          .optional()
          .describe(
            'ISO date string (YYYY-MM-DD). When provided, returns only items ' +
              'outstanding as of this date. Omit for all outstanding items.',
          ),
        sortOrder: z
          .enum(['ContactAsc', 'ContactDesc', 'AmountAsc', 'AmountDesc', 'DateAsc', 'DateDesc'])
          .optional()
          .default('DateDesc')
          .describe('Sort order for results.'),
        includeBankTransactions: z
          .boolean()
          .optional()
          .default(false)
          .describe('Include bank transaction data alongside invoice items.'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ dateOutstanding, sortOrder, includeBankTransactions, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) {
          throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        }

        const sessionID = await client.getSessionID(adminId);

        let result: unknown;

        if (dateOutstanding) {
          // Filter by specific outstanding date
          result = await client.callSoap({
            service: 'Accounting.asmx',
            method: 'OutstandingDebtorItemsByDateOutstanding',
            params: {
              sessionID,
              administrationID: adminId,
              // Names and order as in the WSDL; Yuki ignores a parameter under another name
              includeBankTransactions: includeBankTransactions ?? false,
              dateOutstanding,
            },
          });
        } else {
          result = await client.callSoap({
            service: 'Accounting.asmx',
            method: 'OutstandingDebtorItems',
            params: {
              sessionID,
              administrationID: adminId,
              includeBankTransactions: includeBankTransactions ?? false,
              sortOrder: sortOrder ?? 'DateDesc',
            },
          });
        }

        // With and without a date the answer is <OutstandingDebtorItems><Item>
        const invoices = outstandingItems(result, 'OutstandingDebtorItems');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  count: invoices.length,
                  note: 'Only outstanding (unpaid) items are returned.',
                  invoices,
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

  // ──────────────────────────────────────────────────────────────────────────
  // Purchase invoices (creditors / payables)
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * get_purchase_invoices
   *
   * Retrieve outstanding (unpaid) purchase invoice items for an administration.
   * Returns creditor name, invoice reference, due date, open amount, and currency.
   *
   * Use this to track payables: which suppliers are still owed money.
   *
   * Rate cost: 1 request.
   */
  server.registerTool(
    'get_purchase_invoices',
    {
      description:
        'Retrieve outstanding (unpaid) purchase invoices from Yuki. ' +
        'Returns count and invoices: one entry per outstanding item with @_ID, Date, Description, Contact (the ' +
        'name of the creditor), ContactID, OpenAmount, OriginalAmount, Type, Reference, DueDate, DocumentID and ' +
        "the contact's code, address and e-mail fields. Nothing outstanding gives count 0 and an empty list. " +
        'Optionally filter by due date cutoff using dateOutstanding.',
      inputSchema: {
        dateOutstanding: z
          .string()
          .optional()
          .describe(
            'ISO date string (YYYY-MM-DD). When provided, returns only items ' +
              'outstanding as of this date. Omit for all outstanding items.',
          ),
        sortOrder: z
          .enum(['ContactAsc', 'ContactDesc', 'AmountAsc', 'AmountDesc', 'DateAsc', 'DateDesc'])
          .optional()
          .default('DateDesc')
          .describe('Sort order for results.'),
        includeBankTransactions: z
          .boolean()
          .optional()
          .default(false)
          .describe('Include bank transaction data alongside invoice items.'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({ dateOutstanding, sortOrder, includeBankTransactions, administrationId }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) {
          throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        }

        const sessionID = await client.getSessionID(adminId);

        let result: unknown;

        if (dateOutstanding) {
          result = await client.callSoap({
            service: 'Accounting.asmx',
            method: 'OutstandingCreditorItemsByDateOutstanding',
            params: {
              sessionID,
              administrationID: adminId,
              // Names and order as in the WSDL; Yuki ignores a parameter under another name
              includeBankTransactions: includeBankTransactions ?? false,
              dateOutstanding,
            },
          });
        } else {
          result = await client.callSoap({
            service: 'Accounting.asmx',
            method: 'OutstandingCreditorItems',
            params: {
              sessionID,
              administrationID: adminId,
              includeBankTransactions: includeBankTransactions ?? false,
              sortOrder: sortOrder ?? 'DateDesc',
            },
          });
        }

        // With and without a date the answer is <OutstandingCreditorItems><Item>
        const invoices = outstandingItems(result, 'OutstandingCreditorItems');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  count: invoices.length,
                  note: 'Only outstanding (unpaid) items are returned.',
                  invoices,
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

// ── Zod schemas shared between write tools ────────────────────────────────────

/** Contact block used in both sales and purchase invoice XML documents. */
const ContactSchema = z.object({
  contactCode: z
    .string()
    .optional()
    .describe("Existing Yuki contact code (e.g. 'CUST001'). When provided, Yuki will link to the existing contact."),
  fullName: z.string().describe('Full company or person name'),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  emailAddress: z.string().optional(),
  phone: z.string().optional(),
  countryCode: z.string().optional().default('NL').describe("ISO 3166-1 alpha-2 country code, e.g. 'NL'"),
  city: z.string().optional(),
  zipcode: z.string().optional(),
  addressLine1: z.string().optional(),
  addressLine2: z.string().optional(),
  vatNumber: z.string().optional(),
  cocNumber: z.string().optional(),
  bankAccount: z.string().optional().describe('IBAN bank account number'),
  bic: z.string().optional(),
  contactType: z
    .enum(['Person', 'Company'])
    .optional()
    .describe(
      'Yuki contact type. Set Company for a business: Yuki creates a new contact as Person when this is omitted. ' +
        'Leave it out to keep the type of an existing contact unchanged.',
    ),
});

/**
 * Yuki's numeric VAT types for the named `vatType` values of process_sales_invoice, with the Dutch
 * rate that goes with each. Yuki looks up the VAT code by the combination of type and percentage and
 * cancels the invoice when that combination does not exist, so the two have to agree.
 *
 * Source: the VATType table in Yuki's "Sales - Functional description of fields sales invoices XML".
 */
const SALES_VAT_TYPES = new Map<string, { code: number; percentage: number }>([
  ['NL_Normal', { code: 1, percentage: 21 }], // high VAT rate
  ['NL_Reduced', { code: 2, percentage: 9 }], // low VAT rate
  ['NL_Zero', { code: 4, percentage: 0 }], // VAT 0%
  ['NL_None', { code: 0, percentage: 0 }], // exempt from VAT
]);

/**
 * Resolve a line's `vatType` and `vatPercentage` to the numeric VATType and the percentage Yuki
 * expects. A named type brings its own default percentage; a numeric Yuki VAT type is passed
 * through and needs an explicit percentage, because its rate cannot be guessed.
 */
function resolveSalesVat(
  vatType: string | undefined,
  vatPercentage: number | undefined,
): { code: number; percentage: number } {
  const type = (vatType ?? 'NL_Normal').trim();
  const named = SALES_VAT_TYPES.get(type);
  if (named) return { code: named.code, percentage: vatPercentage ?? named.percentage };

  if (!/^\d+$/.test(type)) {
    throw new Error(
      `Unknown vatType "${type}". Use ${[...SALES_VAT_TYPES.keys()].join(', ')}, ` +
        'or a numeric Yuki VAT type from Settings > VAT rates.',
    );
  }
  if (vatPercentage === undefined) {
    throw new Error(`vatPercentage is required with the numeric vatType ${type}`);
  }
  return { code: Number(type), percentage: vatPercentage };
}

/** What Yuki did with a submitted invoice, according to its own counters. */
type InvoiceOutcome = {
  status: 'succeeded' | 'failed' | 'skipped' | 'unknown';
  message?: string;
};

/**
 * Read Yuki's verdict from a ProcessSalesInvoices or ProcessPurchaseInvoices response. Yuki answers
 * HTTP 200 whatever happened to the invoice, so the counters in <SalesInvoicesImportResponse> or
 * <PurchaseInvoicesImportResponse> decide — not the transport. Both carry the same three counters.
 *
 * A skipped invoice and a response without counters are reported as such instead of as a plain
 * failure: in both cases the caller must look in Yuki before sending the invoice again, or it may
 * end up twice in the books.
 */
function readInvoiceOutcome(result: unknown): InvoiceOutcome {
  const succeeded = readCounter(result, 'TotalSucceeded');
  const failed = readCounter(result, 'TotalFailed');
  const skipped = readCounter(result, 'TotalSkipped') ?? 0;

  if (succeeded === undefined || failed === undefined) {
    return {
      status: 'unknown',
      message:
        "Yuki's response did not contain the TotalSucceeded and TotalFailed counters, so the outcome is unknown. " +
        'Check in Yuki whether the invoice exists before sending it again.',
    };
  }
  if (failed > 0) return { status: 'failed', message: 'Yuki rejected the invoice. See Message in result.' };
  if (succeeded > 0) return { status: 'succeeded' };
  if (skipped > 0) {
    return {
      status: 'skipped',
      message:
        'Yuki skipped the invoice and did not create it. See Message in result, and check in Yuki whether an ' +
        'invoice with this reference already exists before sending it again.',
    };
  }
  return { status: 'failed', message: 'Yuki processed no invoice. See result.' };
}

/** Read a counter such as TotalFailed from a parsed Yuki response, or from one that is still raw XML. */
function readCounter(result: unknown, name: string): number | undefined {
  if (typeof result === 'string') {
    const match = new RegExp(`<${name}\\b[^>]*>\\s*(\\d+)\\s*<`).exec(result);
    return match ? Number(match[1]) : undefined;
  }
  const value = findProperty(result, name);
  // fast-xml-parser wraps the text of an element that also carries attributes in { "#text": … }
  const text = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)['#text'] : value;
  if (typeof text === 'number' && Number.isInteger(text)) return text;
  if (typeof text === 'string' && /^\d+$/.test(text.trim())) return Number(text.trim());
  return undefined;
}

/** Breadth-first search for a property by name, so a counter near the root wins over anything nested deeper. */
function findProperty(root: unknown, name: string): unknown {
  let level: unknown[] = [root];
  for (let depth = 0; depth < 6 && level.length > 0; depth++) {
    const next: unknown[] = [];
    for (const node of level) {
      if (node === null || typeof node !== 'object') continue;
      if (!Array.isArray(node) && name in node) return (node as Record<string, unknown>)[name];
      next.push(...Object.values(node));
    }
    level = next;
  }
  return undefined;
}

/**
 * The supplier on a purchase invoice: the shared contact block, with the limits and the meaning
 * that PurchaseInvoices.xsd gives to the bank account, the BIC and the phone number.
 *
 * The country has no default here. For a supplier that Yuki finds by its contact code, Yuki
 * overwrites the address with what the document holds, so a default would turn a foreign supplier
 * Dutch without anyone asking for it.
 */
const PurchaseContactSchema = ContactSchema.extend({
  countryCode: z
    .string()
    .optional()
    .describe(
      "ISO 3166-1 alpha-2 country code of the supplier, e.g. 'NL'. Yuki's schema calls it mandatory, so give " +
        'it for a supplier Yuki has to create. Left out, it is not sent and an existing supplier keeps its country.',
    ),
  bankAccount: z
    .string()
    .max(40)
    .optional()
    .describe(
      "Supplier's bank account number (IBAN). Yuki's documentation requires it when paymentMethod is " +
        'ElectronicTransfer. Yuki stores it with the supplier and uses it to pay this invoice.',
    ),
  bic: z.string().max(40).optional().describe('BIC / SWIFT code of that bank account'),
  phone: z.string().max(40).optional().describe("Supplier's phone number"),
});

/** The payment methods of PurchaseInvoices.xsd. They differ from those of a sales invoice. */
const PURCHASE_PAYMENT_METHODS = [
  'ElectronicTransfer',
  'DirectCollection',
  'Cash',
  'DebitCard',
  'CreditCard',
  'ReceivedElectronically',
  'ReceivedCash',
  'ToSettle',
  'PaidByEmployee',
] as const;

/**
 * Added when a purchase invoice got no verdict from Yuki while the server has no API client
 * configured: a fault, an HTTP error or an answer without counters. Not added once Yuki has judged
 * the invoice itself (failed, skipped), because the session was evidently accepted then.
 */
const NO_API_CLIENT_HINT =
  "No Client-ID and Secret are configured, and Yuki's documentation says the Purchase web service needs them " +
  'next to the API key. Request them from Yuki and set YUKI_CLIENT_ID and YUKI_CLIENT_SECRET, or clientId and ' +
  'clientSecret for this administration in the keys file.';

// ── process_sales_invoice ─────────────────────────────────────────────────────

/**
 * Register the write tools for sales and purchase invoices.
 * Called from registerInvoiceTools — same server/client instance.
 */
export function registerInvoiceWriteTools(server: McpServer, client: YukiClient): void {
  /**
   * process_sales_invoice
   *
   * Create and book a sales invoice in Yuki.
   * Yuki will send the invoice to the customer if emailToCustomer is true.
   *
   * Use this when:
   *   - A new sale needs to be invoiced
   *   - An order has been fulfilled and must be recorded in the ledger
   *   - An existing invoice from another system needs to be mirrored in Yuki
   *
   * Note: Sales.asmx uses sessionId / administrationId (lowercase d).
   * Rate cost: 1 request.
   */
  server.registerTool(
    'process_sales_invoice',
    {
      description:
        'Create a sales invoice in Yuki: booked at once (process=true, needs a reference) or left under ' +
        '"To be sent" (process=false, Yuki assigns the number). ' +
        'Accepts invoice header, contact, and line items. ' +
        'Optionally sends a booked invoice to the customer by email. ' +
        "Returns success, a status (succeeded, failed, skipped or unknown) and Yuki's response. " +
        'On skipped or unknown, check in Yuki before sending the invoice again.',
      inputSchema: {
        reference: z
          .string()
          .optional()
          .describe(
            "Invoice number (e.g. '2024-0042'). Required when process=true. Must be omitted when process=false: Yuki assigns the number.",
          ),
        subject: z.string().describe('Invoice title shown to the customer'),
        date: z.string().describe('Invoice date in YYYY-MM-DD format'),
        dueDate: z.string().describe('Payment due date in YYYY-MM-DD format'),
        contact: ContactSchema.describe('Customer contact details'),
        lines: z
          .array(
            z.object({
              description: z.string().describe('Line item description'),
              quantity: z.number().optional().default(1).describe('Quantity (default 1)'),
              salesPrice: z.number().describe('Unit price excluding VAT'),
              vatPercentage: z
                .number()
                .optional()
                .describe(
                  'VAT percentage. Defaults to the Dutch rate of a named vatType (21, 9 or 0). ' +
                    'Pass it for any other rate, e.g. 6 or 12 in Belgium.',
                ),
              vatIncluded: z.boolean().optional().default(false).describe('Whether salesPrice already includes VAT'),
              vatType: z
                .string()
                .optional()
                .default('NL_Normal')
                .describe(
                  'VAT type: NL_Normal (high rate), NL_Reduced (low rate), NL_Zero (0%) or NL_None (exempt). ' +
                    'For anything else pass the numeric Yuki VAT type from Settings > VAT rates ' +
                    '(e.g. 17 for reverse charge) together with vatPercentage.',
                ),
              glAccountCode: z.string().optional().describe('GL account code to post this line to'),
              productDescription: z
                .string()
                .optional()
                .describe(
                  'Name of the Yuki sales item (max 60 characters). Yuki matches on it and creates the sales item ' +
                    'when it does not exist yet. Defaults to the line description, so every new description adds ' +
                    'a sales item: pass one fixed name to reuse the same item across lines and invoices.',
                ),
              productReference: z.string().optional().describe('Product/SKU reference code'),
            }),
          )
          .min(1)
          .describe('Invoice line items'),
        paymentMethod: z
          .enum(['ElectronicTransfer', 'DirectCollection', 'Cash', 'DebitCard', 'CreditCard'])
          .optional()
          .default('ElectronicTransfer'),
        currency: z.string().optional().default('EUR').describe('ISO 4217 currency code'),
        process: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            'true books the invoice (needs reference). false leaves it in Yuki under To be sent (no reference allowed).',
          ),
        emailToCustomer: z
          .boolean()
          .optional()
          .default(false)
          .describe("Send the invoice to the customer's email address"),
        remarks: z.string().optional().describe('Internal remarks (not visible on invoice)'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({
      reference,
      subject,
      date,
      dueDate,
      contact,
      lines,
      paymentMethod,
      currency,
      process: doProcess,
      emailToCustomer,
      remarks,
      administrationId,
    }) => {
      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');
        if (doProcess && !reference) throw new Error('reference is required when process=true');
        if (!doProcess && reference) {
          throw new Error('Yuki does not accept a reference when process=false: omit it and Yuki assigns the number');
        }
        if (!doProcess && emailToCustomer) throw new Error('emailToCustomer needs process=true');

        // Build the document first: an invalid VAT type should fail before a request is spent on it
        const xmlDoc = buildSalesInvoiceXml({
          reference,
          subject,
          date,
          dueDate,
          contact,
          lines,
          paymentMethod,
          currency,
          process: doProcess,
          emailToCustomer,
          remarks,
        });
        const sessionId = await client.getSessionID(adminId);

        // Sales.asmx uses sessionId / administrationId (lowercase d)
        const result = await client.callSoap({
          service: 'Sales.asmx',
          method: 'ProcessSalesInvoices',
          params: {
            sessionId,
            administrationId: adminId,
            xmlDoc: new XmlValue(xmlDoc),
          },
        });

        // Yuki answers HTTP 200 even when an invoice is rejected; its own counters decide.
        const outcome = readInvoiceOutcome(result);
        const ok = outcome.status === 'succeeded';

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ success: ok, ...outcome, reference, result }, null, 2),
            },
          ],
          ...(ok ? {} : { isError: true }),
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

  // ── process_purchase_invoice ───────────────────────────────────────────────

  /**
   * process_purchase_invoice
   *
   * Book an incoming purchase invoice in Yuki, together with the original document that Yuki
   * requires with it.
   *
   * Use this when:
   *   - An incoming invoice from a supplier needs to be booked
   *   - OCR has extracted invoice data from a PDF and it must be recorded
   *   - Automating the AP (accounts payable) workflow
   *
   * Note: Purchase.asmx uses sessionId / administrationId (lowercase d), and it is the one service
   * that wants a session opened with an API client (AuthenticateClient) instead of the API key alone.
   * Rate cost: 1 request.
   */
  server.registerTool(
    'process_purchase_invoice',
    {
      description:
        'Book an incoming purchase invoice in Yuki from its totals, supplier and lines, together with the ' +
        'original document, which Yuki requires (documentFileName and documentBase64). ' +
        'process=true books the invoice without approval; process=false leaves it for the accountant. ' +
        'Yuki matches the supplier on contactCode, then on fullName, and creates it when neither matches. ' +
        'The server needs a Client-ID and Secret next to the API key: Yuki issues them on request for its ' +
        'Purchase web service. ' +
        "Returns success, a status (succeeded, failed, skipped or unknown) and Yuki's response. " +
        'On skipped or unknown, check in Yuki before sending the invoice again. ' +
        "KNOWN LIMITATION in this version: the request passes Yuki's published schema, but the tool has not " +
        'been run against Yuki itself, which takes that Client-ID and Secret. Check the result in Yuki.',
      inputSchema: {
        reference: z.string().min(1).describe("Supplier's invoice number"),
        date: z.string().describe('Invoice date in YYYY-MM-DD format'),
        dueDate: z
          .string()
          .optional()
          .describe('Payment due date in YYYY-MM-DD format. Omit to use the payment term Yuki has for the supplier.'),
        invoiceAmount: z.number().describe('Total invoice amount including VAT, at most two decimals'),
        invoiceVatAmount: z.number().describe('Total VAT amount on the invoice, at most two decimals'),
        contact: PurchaseContactSchema.describe(
          'Supplier contact details. When contactCode matches, Yuki overwrites the address of the existing ' +
            'contact with the values given here; when only the name matches, it fills in empty fields.',
        ),
        lines: z
          .array(
            z.object({
              description: z
                .string()
                .optional()
                .describe('Line description. Yuki uses the subject of the invoice when it is omitted.'),
              glAccountCode: z
                .string()
                .optional()
                .describe(
                  "GL account code to post this line to (e.g. '4000' for cost of goods). " +
                    'Yuki picks a default account when it is omitted or does not exist.',
                ),
              lineAmount: z.number().describe('Line amount excluding VAT, at most two decimals'),
              lineVatType: z
                .number()
                .int()
                .min(0)
                .max(9999)
                .describe(
                  "Yuki's numeric VAT type for this line. There is no default: look it up in Yuki under " +
                    'Settings > VAT rates. A standard Dutch administration has 11 = input tax (21, 9 or 0%), ' +
                    '5 = reverse-charged VAT, 12 = import from outside the EU, 13 = acquisition inside the EU, ' +
                    '16 = non-deductible and 0 = exempt. Types 1 and 2 are the high and low rate of sales invoices.',
                ),
              lineVatPercentage: z
                .number()
                .optional()
                .describe(
                  'VAT percentage of the line (e.g. 21), at most two decimals. Yuki advises to leave it out and ' +
                    'calculates the VAT from invoiceAmount and invoiceVatAmount; send it when one invoice mixes rates.',
                ),
              lineVatDescription: z
                .string()
                .optional()
                .describe(
                  "Description of the VAT code as Settings > VAT rates shows it (e.g. 'VAT 21%'). Yuki finds the " +
                    'VAT code by lineVatType together with this description and the percentage.',
                ),
              vatDeductibilityPercentage: z
                .number()
                .int()
                .min(0)
                .max(100)
                .optional()
                .describe(
                  'Deductible share of the VAT as a whole percentage (0-100), for partially deductible costs. ' +
                    'Omit to use the default Yuki has for the GL account.',
                ),
            }),
          )
          .min(1)
          .describe('Invoice line items'),
        paymentMethod: z
          .enum(PURCHASE_PAYMENT_METHODS)
          .optional()
          .default('ElectronicTransfer')
          .describe('How the invoice is paid. ElectronicTransfer needs contact.bankAccount.'),
        currency: z.string().optional().default('EUR').describe('ISO 4217 currency code'),
        process: z
          .boolean()
          .optional()
          .default(true)
          .describe(
            'true books the invoice at once, without approval in Yuki. ' +
              'false stores it unprocessed, for the accountant to process in Yuki.',
          ),
        documentFileName: z
          .string()
          .min(5)
          .describe("File name of the original document, with its extension (e.g. 'invoice-2024-0042.pdf')"),
        documentBase64: z
          .string()
          .min(1)
          .describe('The original document, a PDF according to Yuki, as a base64 string without a data: prefix'),
        remarks: z.string().optional().describe('Internal note stored with the invoice'),
        administrationId: z
          .string()
          .optional()
          .describe('Administration ID (GUID). Defaults to YUKI_DOMAIN_ID env var.'),
      },
    },
    async ({
      reference,
      date,
      dueDate,
      invoiceAmount,
      invoiceVatAmount,
      contact,
      lines,
      paymentMethod,
      currency,
      process: doProcess,
      documentFileName,
      documentBase64,
      remarks,
      administrationId,
    }) => {
      // Whether the session carried the API client; undefined until a session has been opened
      let usedApiClient: boolean | undefined;

      try {
        const adminId = administrationId ?? client.defaultDomainId;
        if (!adminId) throw new Error('administrationId is required (or set YUKI_DOMAIN_ID env var)');

        // Build the document first: invalid input should fail before a request is spent on it
        const xmlDoc = buildPurchaseInvoiceXml({
          reference,
          date,
          dueDate,
          invoiceAmount,
          invoiceVatAmount,
          contact,
          lines,
          paymentMethod,
          currency,
          process: doProcess,
          documentFileName,
          documentBase64,
          remarks,
        });

        // The Purchase web service wants a session that carries Yuki's API client next to the API key.
        // Without one configured the ordinary session is tried, and Yuki decides.
        const clientSessionId = await client.getClientSessionID(adminId);
        const sessionId = clientSessionId ?? (await client.getSessionID(adminId));
        usedApiClient = clientSessionId !== undefined;

        // Purchase.asmx uses sessionId / administrationId (lowercase d). The WSDL also lists an
        // optional disableAutoCorrect, which Yuki does not document; it is left out.
        const result = await client.callSoap({
          service: 'Purchase.asmx',
          method: 'ProcessPurchaseInvoices',
          params: {
            sessionId,
            administrationId: adminId,
            xmlDoc: new XmlValue(xmlDoc),
          },
        });

        // Yuki answers HTTP 200 even when an invoice is rejected; its own counters decide.
        const outcome = readInvoiceOutcome(result);
        const ok = outcome.status === 'succeeded';

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: ok,
                  ...outcome,
                  ...(outcome.status === 'unknown' && !usedApiClient ? { hint: NO_API_CLIENT_HINT } : {}),
                  reference,
                  result,
                },
                null,
                2,
              ),
            },
          ],
          ...(ok ? {} : { isError: true }),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // No answer is not a refusal: the request may have reached Yuki before the connection failed
        const unanswered = message.startsWith('Network error')
          ? {
              status: 'unknown' as const,
              message:
                'Yuki did not answer, so it is unknown whether the invoice was booked. ' +
                'Check in Yuki whether it exists before sending it again.',
            }
          : {};
        // A refusal by Yuki itself (a fault or an HTTP error) is where a missing API client would show
        const refused = /^(SOAP Fault|HTTP \d)/.test(message);
        const hint = refused && usedApiClient === false ? { hint: NO_API_CLIENT_HINT } : {};
        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({ success: false, ...unanswered, error: message, ...hint }, null, 2),
            },
          ],
          isError: true,
        };
      }
    },
  );
}

// ── XML document builders ─────────────────────────────────────────────────────

/** Build the xmlDoc string for ProcessSalesInvoices, in Yuki's documented element order. */
function buildSalesInvoiceXml(args: {
  reference?: string;
  subject: string;
  date: string;
  dueDate: string;
  contact: z.infer<typeof ContactSchema>;
  lines: Array<{
    description: string;
    quantity?: number;
    salesPrice: number;
    vatPercentage?: number;
    vatIncluded?: boolean;
    vatType?: string;
    glAccountCode?: string;
    productDescription?: string;
    productReference?: string;
  }>;
  paymentMethod?: string;
  currency?: string;
  process?: boolean;
  emailToCustomer?: boolean;
  remarks?: string;
}): string {
  const x = escapeXml;
  const { contact } = args;

  const linesXml = args.lines
    .map((line) => {
      const vat = resolveSalesVat(line.vatType, line.vatPercentage);
      return `
      <InvoiceLine>
        <Description>${x(line.description)}</Description>
        <ProductQuantity>${line.quantity ?? 1}</ProductQuantity>
        <Product>
          <Description>${x(line.productDescription ?? line.description)}</Description>
          ${line.productReference ? `<Reference>${x(line.productReference)}</Reference>` : ''}
          <Category xsi:nil="true" />
          <SalesPrice>${line.salesPrice}</SalesPrice>
          <VATPercentage>${vat.percentage}</VATPercentage>
          <VATIncluded>${line.vatIncluded ?? false}</VATIncluded>
          <VATType>${vat.code}</VATType>
          ${line.glAccountCode ? `<GLAccountCode>${x(line.glAccountCode)}</GLAccountCode>` : ''}
        </Product>
      </InvoiceLine>`;
    })
    .join('');

  return `<SalesInvoices xmlns="urn:xmlns:http://www.theyukicompany.com:salesinvoices"
               xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <SalesInvoice>
    ${args.reference ? `<Reference>${x(args.reference)}</Reference>` : ''}
    <Subject>${x(args.subject)}</Subject>
    <PaymentMethod>${x(args.paymentMethod ?? 'ElectronicTransfer')}</PaymentMethod>
    <Process>${args.process ?? true}</Process>
    <EmailToCustomer>${args.emailToCustomer ?? false}</EmailToCustomer>
    <Date>${x(args.date)}</Date>
    <DueDate>${x(args.dueDate)}</DueDate>
    <Currency>${x(args.currency ?? 'EUR')}</Currency>
    ${args.remarks ? `<Remarks>${x(args.remarks)}</Remarks>` : ''}
    <Contact>
      ${contact.contactCode ? `<ContactCode>${x(contact.contactCode)}</ContactCode>` : ''}
      <FullName>${x(contact.fullName)}</FullName>
      ${contact.firstName ? `<FirstName>${x(contact.firstName)}</FirstName>` : ''}
      ${contact.lastName ? `<LastName>${x(contact.lastName)}</LastName>` : ''}
      ${contact.countryCode ? `<CountryCode>${x(contact.countryCode)}</CountryCode>` : ''}
      ${contact.city ? `<City>${x(contact.city)}</City>` : ''}
      ${contact.zipcode ? `<Zipcode>${x(contact.zipcode)}</Zipcode>` : ''}
      ${contact.addressLine1 ? `<AddressLine_1>${x(contact.addressLine1)}</AddressLine_1>` : ''}
      ${contact.addressLine2 ? `<AddressLine_2>${x(contact.addressLine2)}</AddressLine_2>` : ''}
      ${contact.emailAddress ? `<EmailAddress>${x(contact.emailAddress)}</EmailAddress>` : ''}
      ${contact.cocNumber ? `<CoCNumber>${x(contact.cocNumber)}</CoCNumber>` : ''}
      ${contact.vatNumber ? `<VATNumber>${x(contact.vatNumber)}</VATNumber>` : ''}
      ${contact.contactType ? `<ContactType>${x(contact.contactType)}</ContactType>` : ''}
    </Contact>
    <InvoiceLines>${linesXml}
    </InvoiceLines>
  </SalesInvoice>
</SalesInvoices>`;
}

/**
 * Build the xmlDoc string for ProcessPurchaseInvoices.
 *
 * Element order follows PurchaseInvoices.xsd, which Yuki validates as a sequence before it processes
 * anything. Amounts and percentages are written with two decimals and dates as plain calendar dates,
 * because the schema restricts both.
 *
 * Source: http://www.yukiworks.nl/schemas/PurchaseInvoices.xsd
 */
function buildPurchaseInvoiceXml(args: {
  reference: string;
  date: string;
  dueDate?: string;
  invoiceAmount: number;
  invoiceVatAmount: number;
  contact: z.infer<typeof PurchaseContactSchema>;
  lines: Array<{
    description?: string;
    glAccountCode?: string;
    lineAmount: number;
    lineVatType: number;
    lineVatPercentage?: number;
    lineVatDescription?: string;
    vatDeductibilityPercentage?: number;
  }>;
  paymentMethod?: string;
  currency?: string;
  process?: boolean;
  documentFileName: string;
  documentBase64: string;
  remarks?: string;
}): string {
  const x = escapeXml;
  const { contact } = args;

  const reference = args.reference.trim();
  if (!reference) throw new Error('reference is required: the invoice number of the supplier');

  const documentFileName = args.documentFileName.trim();
  if ([...documentFileName].length < 5) {
    throw new Error("documentFileName must be the file name with its extension, e.g. 'invoice-2024-0042.pdf'");
  }

  if (contact.countryCode && !/^[A-Za-z]{2}$/.test(contact.countryCode)) {
    throw new Error(`contact.countryCode must be a two-letter ISO 3166-1 code, got "${contact.countryCode}"`);
  }

  const linesXml = args.lines
    .map(
      (line, index) => `
      <InvoiceLine>
        ${line.description ? `<Description>${x(line.description)}</Description>` : ''}
        ${line.glAccountCode ? `<GLAccountCode>${x(line.glAccountCode)}</GLAccountCode>` : ''}
        <LineAmount>${formatDecimal(`lines[${index}].lineAmount`, line.lineAmount)}</LineAmount>
        ${line.lineVatPercentage !== undefined ? `<LineVATPercentage>${formatDecimal(`lines[${index}].lineVatPercentage`, line.lineVatPercentage)}</LineVATPercentage>` : ''}
        <LineVATType>${line.lineVatType}</LineVATType>
        ${line.lineVatDescription ? `<LineVATDescription>${x(line.lineVatDescription)}</LineVATDescription>` : ''}
        ${line.vatDeductibilityPercentage !== undefined ? `<VATDeductibilityPercentage>${line.vatDeductibilityPercentage}</VATDeductibilityPercentage>` : ''}
      </InvoiceLine>`,
    )
    .join('');

  return `<PurchaseInvoices xmlns="urn:xmlns:http://www.theyukicompany.com:purchaseinvoices"
                  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <PurchaseInvoice>
    <Process>${args.process ?? true}</Process>
    <Reference>${x(reference)}</Reference>
    <Date>${formatDate('date', args.date)}</Date>
    ${args.dueDate ? `<DueDate>${formatDate('dueDate', args.dueDate)}</DueDate>` : ''}
    <InvoiceAmount>${formatDecimal('invoiceAmount', args.invoiceAmount)}</InvoiceAmount>
    <InvoiceVATAmount>${formatDecimal('invoiceVatAmount', args.invoiceVatAmount)}</InvoiceVATAmount>
    <Currency>${x(args.currency ?? 'EUR')}</Currency>
    <PaymentMethod>${x(args.paymentMethod ?? 'ElectronicTransfer')}</PaymentMethod>
    ${args.remarks ? `<Remarks>${x(args.remarks)}</Remarks>` : ''}
    <DocumentFileName>${x(documentFileName)}</DocumentFileName>
    <DocumentBase64>${cleanBase64('documentBase64', args.documentBase64)}</DocumentBase64>
    <Contact>
      ${contact.contactCode ? `<ContactCode>${x(contact.contactCode)}</ContactCode>` : ''}
      <FullName>${x(contact.fullName)}</FullName>
      ${contact.firstName ? `<FirstName>${x(contact.firstName)}</FirstName>` : ''}
      ${contact.lastName ? `<LastName>${x(contact.lastName)}</LastName>` : ''}
      ${contact.countryCode ? `<CountryCode>${x(contact.countryCode)}</CountryCode>` : ''}
      ${contact.city ? `<City>${x(contact.city)}</City>` : ''}
      ${contact.zipcode ? `<Zipcode>${x(contact.zipcode)}</Zipcode>` : ''}
      ${contact.addressLine1 ? `<AddressLine_1>${x(contact.addressLine1)}</AddressLine_1>` : ''}
      ${contact.addressLine2 ? `<AddressLine_2>${x(contact.addressLine2)}</AddressLine_2>` : ''}
      ${contact.emailAddress ? `<EmailAddress>${x(contact.emailAddress)}</EmailAddress>` : ''}
      ${contact.cocNumber ? `<CoCNumber>${x(contact.cocNumber)}</CoCNumber>` : ''}
      ${contact.vatNumber ? `<VATNumber>${x(contact.vatNumber)}</VATNumber>` : ''}
      ${contact.contactType ? `<ContactType>${x(contact.contactType)}</ContactType>` : ''}
      ${contact.bankAccount ? `<BankAccount>${x(contact.bankAccount)}</BankAccount>` : ''}
      ${contact.bic ? `<BIC>${x(contact.bic)}</BIC>` : ''}
      ${contact.phone ? `<PhoneHome>${x(contact.phone)}</PhoneHome>` : ''}
    </Contact>
    <InvoiceLines>${linesXml}
    </InvoiceLines>
  </PurchaseInvoice>
</PurchaseInvoices>`;
}

/**
 * Write a number for a decimal element that Yuki's schema limits to two fraction digits and twelve
 * digits in all. A value with more decimals is refused instead of rounded: the caller should decide
 * what an amount is, not this function. Floating-point noise such as 19.990000000000002 is accepted.
 */
function formatDecimal(name: string, value: number): string {
  const hundredths = Math.round(value * 100);
  // Compare against the amount itself, with a tolerance that grows with it: the gap between two
  // neighbouring floating-point numbers does, and an absolute tolerance would refuse large amounts.
  const noise = Math.max(1e-9, Math.abs(value) * 1e-14);
  if (!Number.isFinite(value) || Math.abs(value - hundredths / 100) > noise) {
    throw new Error(`${name} takes at most two decimals, got ${value}`);
  }
  if (Math.abs(hundredths) >= 1e12) {
    throw new Error(`${name} is too large: Yuki takes at most ten digits before the decimal point`);
  }
  return (hundredths / 100).toFixed(2);
}

/** Check that a value is a real calendar date in YYYY-MM-DD form, which is what the schema's xs:date takes. */
function formatDate(name: string, value: string): string {
  const date = value.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : undefined;
  const valid = parsed && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  // xs:date has no year 0000
  if (!valid || date.startsWith('0000')) {
    throw new Error(`${name} must be a calendar date in YYYY-MM-DD format, got "${value}"`);
  }
  return date;
}

/**
 * Strip whitespace from base64 content and check that it is canonical base64, as xs:base64Binary
 * demands: decoding and encoding it again must give the same text.
 */
function cleanBase64(name: string, value: string): string {
  const data = value.replace(/\s+/g, '');
  if (data === '' || Buffer.from(data, 'base64').toString('base64') !== data) {
    throw new Error(`${name} must be the content of the file as a base64 string, without a data: prefix`);
  }
  return data;
}
