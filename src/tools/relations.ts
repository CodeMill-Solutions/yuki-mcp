import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { YukiClient, XmlValue, escapeXml } from '../yuki-client.js';
import { rowsOf } from './rows.js';
import { openScopedSession, sessionScope } from './session-scope.js';

/** Description of the optional `domainId` on the relation tools. */
const DOMAIN_ID_DESCRIPTION =
  'Yuki domain ID: the DomainID that get_administrations returns, not the administration ID. ' +
  'Omit it to use the domain of the session, which is right unless one API key spans several domains.';

/** Description of the optional `administrationId` on the relation tools. */
const ADMINISTRATION_ID_DESCRIPTION =
  'Administration ID (GUID) whose API key to use. Defaults to YUKI_DOMAIN_ID env var.';

/**
 * Explain Yuki's "Invalid domain ID" when the caller supplied the ID. The usual cause is an
 * administration ID in the `domainId` field: the two are different GUIDs.
 */
function withDomainHint(message: string, domainId: string | undefined): string {
  if (!domainId || !/invalid domain id/i.test(message)) return message;
  return (
    `${message} (domainId must be Yuki's DomainID as get_administrations returns it, not an administration ID. ` +
    'Omit domainId to use the domain of the session.)'
  );
}

/**
 * Explain the fault Yuki raises for a contactId it does not know. Its text, "TRMContacts are not
 * found <id>", says little to a caller.
 */
function withContactHint(message: string, contactId: string | undefined): string {
  if (!contactId || !/contacts? (is|are) not found/i.test(message)) return message;
  return (
    `${message} (no contact with this contactId exists in the domain, and nothing was saved. ` +
    'Look the ID up with search_relations, or leave contactId out to match on contactCode or name.)'
  );
}

/**
 * Register tools for working with Yuki relations (contacts).
 *
 * Relations are debitors (customers) and creditors (suppliers) in Yuki.
 * The Contact service takes Yuki's domainID, which is a different GUID from the administrationID
 * that the other services take. The tools read it from the session (GetCurrentDomain) unless the
 * caller passes one.
 *
 * Yuki service: Contact.asmx
 * Method:       SearchContacts(sessionID, domainID, searchOption, searchValue,
 *                              sortOrder, modifiedAfter, active, pageNumber)
 * Max results:  100 per page — use pageNumber for pagination.
 */
export function registerRelationTools(server: McpServer, client: YukiClient): void {
  /**
   * search_relations
   *
   * Search for contacts / relations (debitors and creditors) in Yuki.
   * Returns up to 100 matches per page with ID, name, code, type, and address.
   *
   * Use this to look up a relation ID before linking invoices, or to find
   * contact details for a customer or supplier.
   *
   * Rate cost: 1 request per page.
   */
  server.registerTool(
    'search_relations',
    {
      description:
        'Search for Yuki relations (customers/suppliers) by name, code, VAT number, or other fields. ' +
        'Returns count and relations: up to 100 contacts per page with IDs, codes, names, and contact details. ' +
        'No match gives count 0 and an empty list. ' +
        'Omit searchValue (or pass an empty string) to retrieve all contacts.',
      inputSchema: {
        searchValue: z
          .string()
          .optional()
          .default('')
          .describe(
            'The value to search for (e.g. company name, relation code). ' +
              'Omit or pass an empty string to retrieve all contacts (subject to Yuki API support).',
          ),
        searchOption: z
          .enum([
            'All',
            'Name',
            'City',
            'Postcode',
            'Tag',
            'Email',
            'Website',
            'Phone',
            'Code',
            'CoCNumber',
            'VATNumber',
            'BankAccount',
            'ID',
            'ContactType',
            'HID',
          ])
          .optional()
          .default('All')
          .describe("Which field to search in. Defaults to 'All' (full-text search)."),
        active: z
          .enum(['Both', 'Active', 'Inactive'])
          .optional()
          .default('Active')
          .describe("Filter by active status. Defaults to 'Active'."),
        pageNumber: z
          .number()
          .int()
          .positive()
          .optional()
          .default(1)
          .describe('Page number for pagination (100 results per page).'),
        domainId: z.string().optional().describe(DOMAIN_ID_DESCRIPTION),
        administrationId: z.string().optional().describe(ADMINISTRATION_ID_DESCRIPTION),
      },
    },
    async ({ searchValue, searchOption, active, pageNumber, domainId, administrationId }) => {
      try {
        const session = await openScopedSession(client, administrationId);
        const { sessionID } = session;
        // Contact.asmx takes Yuki's domain ID, which is not the administration ID
        const domain = domainId ?? (await client.getDomainID(sessionID));

        const result = await client.callSoap({
          service: 'Contact.asmx',
          method: 'SearchContacts',
          params: {
            sessionID,
            domainID: domain,
            searchOption: searchOption ?? 'All',
            searchValue,
            sortOrder: 'Name',
            // modifiedAfter is optional — omit to get all
            active: active ?? 'Active',
            pageNumber: pageNumber ?? 1,
          },
        });

        const relations = rowsOf(result, 'Contact', 'Contacts');

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: true,
                  ...sessionScope(session),
                  domainId: domain,
                  count: relations.length,
                  page: pageNumber ?? 1,
                  relations,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err) {
        const message = withDomainHint(err instanceof Error ? err.message : String(err), domainId);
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
 * Register the upsert_contact write tool.
 * Call this from registerRelationTools — same server/client instance.
 */
export function registerContactWriteTools(server: McpServer, client: YukiClient): void {
  /**
   * upsert_contact
   *
   * Create a new contact or update an existing one in Yuki. Yuki decides which of the two happens
   * (see the tool description); the tool cannot ask for one or the other.
   *
   * Use this before process_sales_invoice or process_purchase_invoice when:
   *   - A new customer or supplier needs to be registered
   *   - Contact details (address, VAT number) need to be updated
   *   - You want to ensure a contact exists before linking invoices to it
   *
   * Note: Contact.asmx uses sessionID / domainID (uppercase D).
   * Rate cost: 1 request.
   */
  server.registerTool(
    'upsert_contact',
    {
      description:
        'Create or update a contact (customer or supplier) in Yuki. Yuki picks the contact to update in this order: ' +
        'the contact with contactId; else the most recent contact with contactCode; else the contact of the same ' +
        'contactType whose name equals fullName, ignoring spaces, commas, dots, quotes and hyphens, with the ' +
        'e-mail address as tie-breaker. When nothing matches, a new contact is created. A name spelled ' +
        'differently therefore creates a duplicate: pass contactId or contactCode to update a known contact. ' +
        'On an update, arguments that are left out keep their value in Yuki. ' +
        'A contact cannot be deleted through the API. ' +
        "Returns success, the contactId and Yuki's response. When Yuki refuses the contact, for example " +
        "because the contactId does not exist, the call fails with Yuki's error and nothing is saved. " +
        'When Yuki does not answer, or its answer cannot be read, the status is unknown: look the contact up ' +
        'with search_relations before sending it again.',
      inputSchema: {
        contactType: z
          .enum(['Person', 'Company'])
          .describe(
            'Person or Company. Yuki knows no other types: whether a contact is a customer or a supplier follows ' +
              'from its invoices. Always sent, and part of the match on name, so pass the type the contact has.',
          ),
        fullName: z.string().min(1).describe('Full name of the company or person'),
        contactId: z
          .string()
          .optional()
          .describe(
            'Yuki ID (GUID) of an existing contact, as search_relations returns it in "@_ID". ' +
              'Updates exactly that contact. When no contact has this ID the call fails and nothing is saved.',
          ),
        contactCode: z
          .string()
          .optional()
          .describe(
            'Contact code (max 40 characters). Yuki updates the most recent contact that has this code. ' +
              'On a new contact, or one found by contactId or name, it becomes the code.',
          ),
        firstName: z.string().optional().describe('First name of a person'),
        middleName: z.string().optional().describe('Middle name of a person'),
        lastName: z.string().optional().describe('Last name of a person'),
        addressLine1: z
          .string()
          .optional()
          .describe('Street and number: the business address of a company, the home address of a person'),
        addressLine2: z.string().optional().describe('Second address line'),
        zipcode: z.string().optional().describe('Postal code'),
        city: z.string().optional(),
        countryCode: z
          .string()
          .optional()
          .describe("ISO 3166 country code of the contact, e.g. 'NL'. Not sent when omitted."),
        mailAddressLine1: z.string().optional().describe('Postal address, when it differs: street or PO box'),
        mailAddressLine2: z.string().optional().describe('Postal address: second line'),
        mailZipcode: z.string().optional().describe('Postal address: postal code'),
        mailCity: z.string().optional().describe('Postal address: city'),
        phone: z.string().optional().describe('Phone number: the main number of a company, private for a person'),
        mobile: z
          .string()
          .optional()
          .describe(
            'Mobile number: private for a person. Yuki stores it for a company as well, ' +
              'but search_relations does not return it there.',
          ),
        emailAddress: z
          .string()
          .optional()
          .describe(
            'E-mail address: the general address of a company, the private one of a person. ' +
              'Yuki uses it as tie-breaker when several contacts match on name.',
          ),
        workAddressLine1: z.string().optional().describe('Person only: work address, street and number'),
        workAddressLine2: z.string().optional().describe('Person only: work address, second line'),
        workZipcode: z.string().optional().describe('Person only: work address, postal code (max 20 characters)'),
        workCity: z.string().optional().describe('Person only: work address, city'),
        workCountryCode: z.string().optional().describe('Person only: work address, ISO 3166 country code'),
        workPhone: z.string().optional().describe('Person only: work phone number'),
        workMobile: z.string().optional().describe('Person only: work mobile number'),
        workEmailAddress: z.string().optional().describe('Person only: work e-mail address'),
        vatNumber: z
          .string()
          .optional()
          .describe(
            "VAT / BTW number (e.g. 'NL123456789B01'). Yuki may store it in another notation: " +
              'BE0123456749 comes back as BE0123.456.749.',
          ),
        cocNumber: z.string().optional().describe('KvK / Chamber of Commerce number'),
        domainId: z.string().optional().describe(DOMAIN_ID_DESCRIPTION),
        administrationId: z.string().optional().describe(ADMINISTRATION_ID_DESCRIPTION),
      },
    },
    async ({ domainId, administrationId, ...contact }) => {
      try {
        // Build the document first: invalid input should fail before a request is spent on it
        const xmlDoc = buildContactXml(contact);

        // A contact is saved in the domain of the API key that opens the session, and Yuki has no way
        // to object: UpdateContact takes no administration. For a read, falling back to the server-wide
        // key costs a warning. For a write it could put the contact in someone else's books, so an
        // administration that the caller names must have its own key. The default administration is
        // the operator's own pairing with the server-wide key and stays allowed.
        if (
          administrationId &&
          administrationId !== client.defaultDomainId &&
          client.apiKeyCount > 0 &&
          !client.hasKeyFor(administrationId)
        ) {
          throw new Error(
            `Administration ${administrationId} has no entry in the keys file. A contact is saved in the domain ` +
              'of the API key that is used, so the server-wide key cannot stand in for it and nothing was sent. ' +
              'Check the ID, add the administration to the keys file and call reload_keys, or leave ' +
              'administrationId out to use the default administration.',
          );
        }

        const session = await openScopedSession(client, administrationId);
        const { sessionID } = session;
        // Contact.asmx takes Yuki's domain ID, which is not the administration ID
        const domain = domainId ?? (await client.getDomainID(sessionID));

        // Contact.asmx uses sessionID / domainID (uppercase D)
        const result = await client.callSoap({
          service: 'Contact.asmx',
          method: 'UpdateContact',
          params: {
            sessionID,
            domainID: domain,
            xmlDoc: new XmlValue(xmlDoc),
          },
        });

        // A contact that Yuki refuses arrives as a SOAP fault, which callSoap has thrown by now. What is
        // left should be Yuki's confirmation, and it is read rather than assumed.
        const outcome = readContactOutcome(result);
        const ok = outcome.status === 'succeeded';

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                {
                  success: ok,
                  ...outcome,
                  ...sessionScope(session),
                  domainId: domain,
                  fullName: contact.fullName,
                  contactCode: contact.contactCode,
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
        const raw = err instanceof Error ? err.message : String(err);
        const message = withContactHint(withDomainHint(raw, domainId), contact.contactId);
        // No answer is not a refusal: the request may have reached Yuki before the connection failed
        const unanswered = raw.startsWith('Network error')
          ? {
              status: 'unknown' as const,
              message:
                'Yuki did not answer, so it is unknown whether the contact was saved. ' +
                'Look it up with search_relations before sending it again.',
            }
          : {};
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify({ success: false, ...unanswered, error: message }, null, 2) },
          ],
          isError: true,
        };
      }
    },
  );
}

// ── XML document builder ──────────────────────────────────────────────────────

/**
 * The children of <Contact> in the order of Yuki's Contact.xsd, each with the maximum length the
 * schema enforces or documents. Yuki validates the document as a sequence, so this is also the order
 * in which the elements are written.
 *
 * Source: http://www.yukiworks.nl/schemas/Contact.xsd
 */
const CONTACT_ELEMENTS = [
  ['ID', undefined],
  ['Type', undefined],
  ['Code', 40],
  ['FirstName', undefined],
  ['MiddleName', undefined],
  ['LastName', undefined],
  ['FullName', undefined],
  ['AddressLine_1', 100],
  ['AddressLine_2', 100],
  ['PostCode', 40],
  ['City', 60],
  ['MailAddressLine_1', 100],
  ['MailAddressLine_2', 100],
  ['MailPostCode', 40],
  ['MailCity', 60],
  ['Country', 3],
  ['WorkAddressLine_1', 100],
  ['WorkAddressLine_2', 100],
  ['WorkPostCode', 20],
  ['WorkCity', 60],
  ['WorkCountry', 3],
  ['PhoneHome', 40],
  ['PhoneWork', 40],
  ['MobileHome', 40],
  ['MobileWork', 40],
  ['EmailHome', 256],
  ['EmailWork', 256],
  ['VATNumber', 40],
  ['CoCNumber', 40],
] as const satisfies ReadonlyArray<readonly [string, number | undefined]>;

type ContactElement = (typeof CONTACT_ELEMENTS)[number][0];

/** The arguments of upsert_contact that describe the contact itself. */
interface ContactArgs {
  contactType: 'Person' | 'Company';
  fullName: string;
  contactId?: string;
  contactCode?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  addressLine1?: string;
  addressLine2?: string;
  zipcode?: string;
  city?: string;
  countryCode?: string;
  mailAddressLine1?: string;
  mailAddressLine2?: string;
  mailZipcode?: string;
  mailCity?: string;
  phone?: string;
  mobile?: string;
  emailAddress?: string;
  workAddressLine1?: string;
  workAddressLine2?: string;
  workZipcode?: string;
  workCity?: string;
  workCountryCode?: string;
  workPhone?: string;
  workMobile?: string;
  workEmailAddress?: string;
  vatNumber?: string;
  cocNumber?: string;
}

/** Arguments that only exist for a person: Yuki's schema has no second set of them for a company. */
const PERSON_WORK_ARGS = [
  'workAddressLine1',
  'workAddressLine2',
  'workZipcode',
  'workCity',
  'workCountryCode',
  'workPhone',
  'workMobile',
  'workEmailAddress',
] as const satisfies ReadonlyArray<keyof ContactArgs>;

/**
 * Build the xmlDoc string for UpdateContact: a single <Contact> in Yuki's contact namespace.
 *
 * Yuki's schema has a home and a work variant of the address, the phone numbers and the e-mail
 * address. The tool's plain arguments (addressLine1, zipcode, city, countryCode, phone, mobile) go
 * to the home variant for a person and for a company alike: that is the address and the phone number
 * Yuki shows for a contact. The e-mail address is the exception. Yuki keeps the e-mail address of a
 * company in EmailWork and that of a person in EmailHome, and matches an existing contact on it
 * accordingly.
 *
 * The schema's own documentation says that a company takes its address and phone number in the Work
 * elements. A live test showed that Yuki stores those for a company without ever returning them:
 * SearchContacts lists a company's address under AddressLine_1 and its phone number under PhoneHome,
 * and those are the elements that fill them. So the Work elements are offered for a person only, the
 * one kind of contact for which SearchContacts returns a work phone number and work e-mail address.
 */
function buildContactXml(args: ContactArgs): string {
  const company = args.contactType === 'Company';

  if (!args.fullName.trim()) throw new Error('fullName is required: the name of the company or person');

  if (company) {
    const given = PERSON_WORK_ARGS.filter((name) => args[name]?.trim());
    if (given.length > 0) {
      throw new Error(
        `${given.join(', ')} ${given.length === 1 ? 'holds' : 'hold'} the work details of a person. ` +
          'A company has one address, phone number and e-mail address: pass them as addressLine1, addressLine2, ' +
          'zipcode, city, countryCode, phone, mobile and emailAddress.',
      );
    }
  }

  // Per schema element: the tool argument it comes from and its value
  const values: Partial<Record<ContactElement, [argument: string, value: string | undefined]>> = {
    ID: ['contactId', args.contactId],
    Type: ['contactType', company ? '2' : '0'],
    Code: ['contactCode', args.contactCode],
    FirstName: ['firstName', args.firstName],
    MiddleName: ['middleName', args.middleName],
    LastName: ['lastName', args.lastName],
    FullName: ['fullName', args.fullName],
    AddressLine_1: ['addressLine1', args.addressLine1],
    AddressLine_2: ['addressLine2', args.addressLine2],
    PostCode: ['zipcode', args.zipcode],
    City: ['city', args.city],
    MailAddressLine_1: ['mailAddressLine1', args.mailAddressLine1],
    MailAddressLine_2: ['mailAddressLine2', args.mailAddressLine2],
    MailPostCode: ['mailZipcode', args.mailZipcode],
    MailCity: ['mailCity', args.mailCity],
    Country: ['countryCode', args.countryCode],
    PhoneHome: ['phone', args.phone],
    MobileHome: ['mobile', args.mobile],
    VATNumber: ['vatNumber', args.vatNumber],
    CoCNumber: ['cocNumber', args.cocNumber],
    ...(company
      ? { EmailWork: ['emailAddress', args.emailAddress] }
      : {
          WorkAddressLine_1: ['workAddressLine1', args.workAddressLine1],
          WorkAddressLine_2: ['workAddressLine2', args.workAddressLine2],
          WorkPostCode: ['workZipcode', args.workZipcode],
          WorkCity: ['workCity', args.workCity],
          WorkCountry: ['workCountryCode', args.workCountryCode],
          PhoneWork: ['workPhone', args.workPhone],
          MobileWork: ['workMobile', args.workMobile],
          EmailHome: ['emailAddress', args.emailAddress],
          EmailWork: ['workEmailAddress', args.workEmailAddress],
        }),
  };

  const children: string[] = [];
  for (const [element, maxLength] of CONTACT_ELEMENTS) {
    const [argument, raw] = values[element] ?? [];
    const value = raw?.trim();
    if (!argument || !value) continue;
    if (maxLength !== undefined && value.length > maxLength) {
      throw new Error(`${argument} is ${value.length} characters long. Yuki allows ${maxLength} for ${element}.`);
    }
    children.push(`  <${element}>${escapeXml(value)}</${element}>`);
  }

  return `<Contact xmlns="urn:xmlns:http://www.theyukicompany.com:contact"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
${children.join('\n')}
</Contact>`;
}

// ── Reading Yuki's answer ─────────────────────────────────────────────────────

/** What Yuki did with a submitted contact, according to its own response. */
type ContactOutcome = {
  status: 'succeeded' | 'unknown';
  /** ID of the contact Yuki created or updated, when its message names one. */
  contactId?: string;
  message?: string;
};

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Read Yuki's verdict from an UpdateContact response. Yuki does not document it; this is what it
 * answers in practice:
 *
 *   <ContactResponse xmlns="urn:xmlns:http://www.theyukicompany.com:contactResponse">
 *     <TimeStamp xmlns="">2026-11-28</TimeStamp>
 *     <Succeeded xmlns="">Succesfully updated Contact 5f293b1d-…</Succeeded>
 *   </ContactResponse>
 *
 * Succeeded is a sentence, not a boolean, and it says "updated" for a new contact as well; the
 * spelling is Yuki's. A contact that Yuki refuses never gets this far: Yuki answers it with a SOAP
 * fault, for instance "TRMContacts are not found <id>" for an unknown ID. So there are two outcomes
 * here: the confirmation, or something unrecognised. The latter is reported as unknown rather than
 * as a success or a failure, because the caller then has to look before sending the contact again.
 */
function readContactOutcome(result: unknown): ContactOutcome {
  const response = findProperty(result, 'ContactResponse');

  // Only Yuki's own sentence counts. A Succeeded that reads "false", "0" or anything else is not it.
  const succeeded = textOf(findProperty(response, 'Succeeded'));
  if (succeeded && /^succes/i.test(succeeded)) {
    const contactId = GUID.exec(succeeded)?.[0];
    return { status: 'succeeded', ...(contactId ? { contactId } : {}), message: succeeded };
  }

  return {
    status: 'unknown',
    message:
      "Yuki's response could not be interpreted, so it is unknown whether the contact was saved. " +
      'Look it up with search_relations before sending it again: a second attempt can create a duplicate.',
  };
}

/** The text of a parsed element; fast-xml-parser wraps it in { "#text": … } when the element has attributes. */
function textOf(value: unknown): string | undefined {
  const text = value !== null && typeof value === 'object' ? (value as Record<string, unknown>)['#text'] : value;
  if (typeof text === 'string') return text.trim() || undefined;
  if (typeof text === 'number' || typeof text === 'boolean') return String(text);
  return undefined;
}

/** Breadth-first search for a property by name, so one near the root wins over anything nested deeper. */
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
