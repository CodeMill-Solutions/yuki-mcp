import axios from 'axios';
import { XMLParser } from 'fast-xml-parser';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

// Yuki runs region-specific API hosts. An administration only exists on the
// host for its own region, so calls to the wrong region authenticate fine but
// then fail on every data call with "Domain has no active database".
const YUKI_REGION_HOSTS: Record<string, string> = {
  nl: 'https://api.yukiworks.nl/ws/',
  be: 'https://api.yukiworks.be/ws/',
};
const DEFAULT_YUKI_REGION = 'nl';
const SUPPORTED_REGIONS = Object.keys(YUKI_REGION_HOSTS).join(', ');

/** Ensure a base URL ends with a slash so `${baseUrl}${service}` composes. */
function normalizeBaseUrl(url: string): string {
  const trimmed = url.trim();
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

/** Look up the API host for a region code; case- and whitespace-insensitive. */
function regionHost(region: string): string | undefined {
  return YUKI_REGION_HOSTS[region.trim().toLowerCase()];
}

/**
 * Append a hint when a fault looks like the caller is talking to the wrong
 * regional host. Yuki returns the same opaque message for a genuinely
 * unscoped API key and for a valid key pointed at the wrong region, which is
 * otherwise very hard to diagnose.
 */
function regionHint(fault: string | null, url: string): string {
  if (!fault || !/no active database/i.test(fault)) return '';
  const alternatives = Object.entries(YUKI_REGION_HOSTS)
    .filter(([, host]) => !url.startsWith(host))
    .map(([region]) => region);
  if (alternatives.length === 0) return '';
  return (
    ` (called ${url}. If this administration belongs to a different region, set YUKI_REGION` +
    ` to one of: ${alternatives.join(', ')} — or "region" for this administration in the keys file —` +
    ' or point YUKI_BASE_URL at the right host.)'
  );
}

/**
 * Resolve the server-wide Yuki API base URL.
 *
 * `YUKI_BASE_URL` (a full URL) takes precedence, so unlisted or future hosts
 * can be reached without a code change. Otherwise `YUKI_REGION` selects a
 * known regional host. Defaults to the Dutch host for backwards compatibility.
 * Keys-file entries can override the host per administration (see
 * `loadApiKeysFile`).
 */
export function resolveBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['YUKI_BASE_URL']?.trim();
  if (explicit) return normalizeBaseUrl(explicit);

  const region = (env['YUKI_REGION']?.trim() || DEFAULT_YUKI_REGION).toLowerCase();
  const host = regionHost(region);
  if (!host) {
    throw new Error(
      `Unknown YUKI_REGION "${region}". Supported regions: ${SUPPORTED_REGIONS}. ` +
        'Alternatively set YUKI_BASE_URL to a full API URL.',
    );
  }
  return host;
}

export const YUKI_BASE_URL = resolveBaseUrl();
const YUKI_NAMESPACE = 'http://www.theyukicompany.com/';

// Tags whose elements are the rows of a list. One row comes back as a list of one, so that a list
// has the same form whether it holds one row or several.
//
// This holds for an element with child elements only. The same name is also used for a single
// value: <Contact> is a row of SearchContacts and the name of the contact on an outstanding item,
// <Folder ID="2">Verkoop</Folder> is the folder of a document. Such an element, with text and no
// child elements, is given as the value it is (see `isArray` in the parser options).
const ALWAYS_ARRAY_TAGS = new Set([
  // Administrations
  'Administration',
  // Invoices
  'SalesInvoice',
  'PurchaseInvoice',
  'InvoiceLine',
  'Line',
  // Relations / contacts
  'Contact',
  'Relation',
  // Transactions (Accounting.asmx)
  'Transaction',
  'BankTransaction',
  'Row',
  // Transactions (AccountingInfo.asmx)
  'TransactionInfo',
  // GL accounts
  'GLAccount',
  'Account',
  // Debtor / creditor outstanding items (Accounting.asmx)
  'DebtorItem',
  'CreditorItem',
  'Item',
  // Fiscal periods (AccountingInfo.asmx)
  'Period',
  'AdministrationPeriod',
  // Opening balances (AccountingInfo.asmx)
  'StartBalance',
  'AccountStartBalance',
  // Archive documents
  'Document',
  'SearchResult',
  'CostCategory',
  'Folder',
]);

// ── Value typing ──────────────────────────────────────────────────────────────
//
// Yuki sends every value as text. Which of them become a JSON number or boolean is decided here,
// in one place, and not by the XML parser's own guess. That guess read the GL account code 09000
// as 9000, the phone number 0612345678 as 612345678, +31612345678 as 31612345678 and 1E5 as 100000,
// and Yuki does not find an account, a contact or an invoice by the changed value.
//
// The rules, in this order:
//   1. A field that holds a code, a registration number, a reference, a name, a description, a
//      phone number, an address line or a bank account is text, whatever its value looks like.
//   2. `true` and `false` are booleans, and a whole number without zeros in front is a number: a
//      count, a file size, one of Yuki's numeric IDs.
//   3. A number with a fraction is a number only in a field that holds a quantity: an amount, a
//      balance, a percentage or a rate. Anywhere else `2024.10` may just as well be a label, and as
//      a number it would lose its last zero.
//   Everything else stays the string Yuki sent.

/**
 * A field whose lower-case name ends like this holds text: `GLAccountCode`, `Postcode`, `CoCNumber`,
 * `FileName`, `BankAccount`.
 */
const TEXT_FIELD_ENDINGS = ['code', 'number', 'reference', 'name', 'subject', 'account'];

/**
 * A field whose lower-case name contains one of these holds text: `accountDescription`, `PhoneHome`,
 * `MailAddressLine_1`. `descripton` is how GetGLAccountScheme spells its description.
 */
const TEXT_FIELD_PARTS = ['description', 'descripton', 'phone', 'mobile', 'addressline'];

/** Text fields that the two lists above do not catch, by their lower-case name. */
const TEXT_FIELD_NAMES = new Set([
  'accountid', // GetStartBalanceByGlAccount: the GL account code
  'contact', // the name of the contact on an outstanding item or a transaction
  // names and labels whose field name does not say so
  'project',
  'company',
  'folder',
  'tab',
  'foldertab',
  'documentfolder',
  'documentfoldertab',
  'tag',
  'tags',
  'iban',
  'bic',
  'filedata', // GetTransactionDocument: base64
  'documentbinarydataresult', // DocumentBinaryData: base64
]);

function isTextField(name: string): boolean {
  const field = name.toLowerCase();
  return (
    TEXT_FIELD_NAMES.has(field) ||
    TEXT_FIELD_ENDINGS.some((ending) => field.endsWith(ending)) ||
    TEXT_FIELD_PARTS.some((part) => field.includes(part))
  );
}

/**
 * A field whose lower-case name contains one of these, or ends in `rate`, holds a quantity:
 * `OpenAmount`, `startBalance`, `deductableVATPercentage`, `NetRevenueResult`, `budgetSales`,
 * `currencyRate`. Together they cover every name that Yuki's WSDLs type as a decimal.
 */
const QUANTITY_FIELD_PARTS = ['amount', 'balance', 'percentage', 'revenue', 'budget'];

function isQuantityField(name: string): boolean {
  const field = name.toLowerCase();
  return field.endsWith('rate') || QUANTITY_FIELD_PARTS.some((part) => field.includes(part));
}

/** A whole number: an optional minus sign, no zeros in front, at most 15 digits. `42`, `-7`, `0`. */
const WHOLE_NUMBER = /^-?(?:0|[1-9]\d{0,14})$/;

/** A number with a fraction, the way Yuki writes amounts and rates: `-6500.00`, `0.75`, `1.000000`. */
const FRACTION_NUMBER = /^-?(?:0|[1-9]\d{0,14})\.\d{1,20}$/;

/** A double holds 15 significant decimal digits exactly. */
const MAX_SIGNIFICANT_DIGITS = 15;

/**
 * Type one value from a Yuki response: the text of the element or attribute called `field`.
 *
 * Returns the text itself unless it is `true`, `false`, a whole number, or a number with a fraction
 * in a quantity field, so that no digit, sign or zero is lost on the way. `09000`, `+31612345678`,
 * `1E5`, `0x1A` and a run of more than 15 digits are never numbers.
 */
export function parseYukiValue(field: string, text: string): string | number | boolean {
  if (isTextField(field)) return text;

  // Only the text of a CDATA section arrives with spaces around it; the parser trims the rest
  const value = text.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (WHOLE_NUMBER.test(value)) return toNumber(value);

  if (FRACTION_NUMBER.test(value) && isQuantityField(field)) {
    // The digits that carry the value: no sign, no point, no zeros in front or at the end
    const significant = value.replace(/0+$/, '').replace(/[-.]/g, '').replace(/^0+/, '');
    if (significant.length <= MAX_SIGNIFICANT_DIGITS) return toNumber(value);
  }
  return text;
}

function toNumber(value: string): number {
  const number = Number(value);
  return number === 0 ? 0 : number; // "-0.00" is 0, not -0
}

/** Local name of the element a parser path ends in: `soap:Envelope.soap:Body.R.CostCategory` gives `CostCategory`. */
function elementOfPath(path: unknown): string {
  if (typeof path !== 'string') return '';
  const last = path.slice(path.lastIndexOf('.') + 1);
  return last.slice(last.indexOf(':') + 1);
}

/**
 * Wraps a raw XML string so it is embedded directly into the SOAP body
 * without being HTML-entity-encoded.
 *
 * Use this for the `xmlDoc` parameter of ProcessSalesInvoices,
 * ProcessPurchaseInvoices, ProcessJournal, UpdateContact, etc.
 *
 * @example
 *   params: { sessionId: sid, xmlDoc: new XmlValue('<Root>...</Root>') }
 */
export class XmlValue {
  constructor(readonly xml: string) {}
}

export type SoapParamValue = string | number | boolean | XmlValue | undefined;

/**
 * Yuki refused the session a call carried: it expired ("Session has expired"), or Yuki no longer
 * knows it ("Invalid session ID"). The request itself was not carried out.
 */
class SessionRejectedError extends Error {}

/** The error for a SOAP fault; a refused session gets its own class so `callSoap` can renew it. */
function soapFault(fault: string | null, url: string): Error {
  const message = `SOAP Fault: ${fault ?? 'Unknown SOAP fault'}${regionHint(fault, url)}`;
  return fault && /^(session has expired|invalid session id)\.?$/i.test(fault.trim())
    ? new SessionRejectedError(message)
    : new Error(message);
}

/** What a session was opened with: enough to open it again when Yuki lets it expire. */
interface SessionOrigin {
  apiKey: string;
  baseUrl: string;
  /** Set for a session opened with `AuthenticateClient`. */
  client?: ClientCredentials;
}

/** The name under which a call carries its session: `sessionID` or, on Sales and Purchase, `sessionId`. */
function sessionParamOf(params: Record<string, SoapParamValue>): 'sessionID' | 'sessionId' | undefined {
  if (typeof params['sessionID'] === 'string') return 'sessionID';
  if (typeof params['sessionId'] === 'string') return 'sessionId';
  return undefined;
}

export interface SoapCallOptions {
  /** Filename of the ASMX service, e.g. "Accounting.asmx" */
  service: string;
  /** SOAP method name, e.g. "GLAccountTransactions" */
  method: string;
  /** Key-value pairs serialised as child XML elements inside the method element */
  params: Record<string, SoapParamValue>;
  /**
   * API base URL to call. Only `Authenticate` needs it (there is no session
   * yet); every other call is routed by the host of the session ID it carries.
   */
  baseUrl?: string;
}

// ── API key file loading ────────────────────────────────────────────────────
//
// Resolve which JSON file holds the administrationId → apiKey map, with the
// same precedence the server uses at startup:
//   1. YUKI_API_KEYS_FILE environment variable (explicit path)
//   2. ~/.yuki/api-keys.json  (default user-level location)
//   3. ./api-keys.json  (local fallback for development)
//
// Exported so both the entry point (index.ts) and the runtime reload tool
// can share the exact same resolution logic.

/**
 * An API client: the Client-ID and Secret that Yuki issues on request, to be used next to an API
 * key. The Purchase web service only accepts a session that was opened with one
 * (`AuthenticateClient`); every other service works with the API key alone.
 */
export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Credentials for one administration from the keys file: its API key and the
 * API base URL to call for it. A keys-file value is either a bare API key
 * (string, server-wide region) or an object with an optional `region` or
 * `baseUrl` override, and optionally the API client for the Purchase web service:
 *
 *   {
 *     "<administrationId>": "<apiKey>",
 *     "<administrationId>": { "apiKey": "<apiKey>", "region": "be" },
 *     "<administrationId>": { "apiKey": "<apiKey>", "baseUrl": "https://…/ws/" },
 *     "<administrationId>": { "apiKey": "<apiKey>", "clientId": "<id>", "clientSecret": "<secret>" }
 *   }
 */
export interface AdministrationCredentials {
  apiKey: string;
  /** Resolved API base URL for this administration (per-entry override or the server default). */
  baseUrl: string;
  /** API client of this entry. Absent when the entry has none: the server-wide one then applies. */
  client?: ClientCredentials;
}

export interface LoadedApiKeys {
  /** Absolute path that was read from. */
  path: string;
  /** Map of administrationId → credentials. Empty if the file did not exist. */
  map: Map<string, AdministrationCredentials>;
  /** True when the resolved file existed and was parsed. */
  found: boolean;
  /**
   * Problems that did not stop the load. An entry with half an API client (a `clientId` without
   * `clientSecret`, or the other way round) is loaded without the client and reported here.
   */
  warnings: string[];
}

/** One value in the keys file, before validation. */
type RawKeyEntry =
  string | { apiKey?: unknown; region?: unknown; baseUrl?: unknown; clientId?: unknown; clientSecret?: unknown } | null;

/**
 * Read a Client-ID and Secret that belong together. Both empty means "not configured"; only one of
 * the two is a mistake and is reported, because a half-configured client would otherwise show up
 * much later as a rejected purchase invoice.
 */
function readClientCredentials(
  clientId: unknown,
  clientSecret: unknown,
  names: { id: string; secret: string; source: string },
): ClientCredentials | undefined {
  const id = typeof clientId === 'string' ? clientId.trim() : '';
  const secret = typeof clientSecret === 'string' ? clientSecret.trim() : '';
  if (!id && !secret) return undefined;
  if (!id || !secret) {
    const [present, missing] = id ? [names.id, names.secret] : [names.secret, names.id];
    throw new Error(
      `${names.source} sets ${present} without ${missing}. Yuki's API client consists of both: set both or neither.`,
    );
  }
  return { clientId: id, clientSecret: secret };
}

/**
 * The server-wide API client from `YUKI_CLIENT_ID` and `YUKI_CLIENT_SECRET`, or undefined when
 * neither is set. Like the keys file, this is operator configuration: the client credentials are
 * never taken from an MCP client.
 */
export function resolveClientCredentials(env: NodeJS.ProcessEnv = process.env): ClientCredentials | undefined {
  return readClientCredentials(env['YUKI_CLIENT_ID'], env['YUKI_CLIENT_SECRET'], {
    id: 'YUKI_CLIENT_ID',
    secret: 'YUKI_CLIENT_SECRET',
    source: 'The environment',
  });
}

/** Whether two optional API clients are the same one. */
function sameClient(a: ClientCredentials | undefined, b: ClientCredentials | undefined): boolean {
  return a?.clientId === b?.clientId && a?.clientSecret === b?.clientSecret;
}

/**
 * Locate the keys file. The location is operator-controlled only —
 * `YUKI_API_KEYS_FILE`, then the default locations — and is never taken from
 * an MCP client: a tool must not let the model choose which file is read.
 */
export function resolveApiKeysFilePath(): string {
  if (process.env['YUKI_API_KEYS_FILE']) return process.env['YUKI_API_KEYS_FILE'];
  const userPath = join(homedir(), '.yuki', 'api-keys.json');
  if (existsSync(userPath)) return userPath;
  return 'api-keys.json';
}

export function loadApiKeysFile(defaultBaseUrl: string = YUKI_BASE_URL): LoadedApiKeys {
  const path = resolveApiKeysFilePath();
  const map = new Map<string, AdministrationCredentials>();
  const warnings: string[] = [];
  if (!existsSync(path)) {
    return { path, map, found: false, warnings };
  }
  const text = readFileSync(path, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Deliberately generic: V8's SyntaxError message quotes a snippet of the
    // offending text, and `reload_keys` returns this message to the MCP client.
    throw new Error(`API keys file at ${path} is not valid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`API keys file at ${path} must contain a JSON object mapping administrationId → apiKey`);
  }
  const raw = parsed as Record<string, RawKeyEntry>;
  for (const [adminId, entry] of Object.entries(raw)) {
    if (!adminId) continue;
    const credentials = parseKeyEntry(entry, defaultBaseUrl, `administration ${adminId} in ${path}`, warnings);
    if (credentials) map.set(adminId, credentials);
  }
  return { path, map, found: true, warnings };
}

/**
 * Validate one keys-file value. Entries without an API key are skipped (as
 * before); an unknown region throws so a typo is reported instead of silently
 * falling back to the default host.
 *
 * Half an API client does not throw. The client only matters for purchase
 * invoices, and a throw would cost every administration in the file its key:
 * the entry is loaded without the client and the problem is added to `warnings`.
 */
function parseKeyEntry(
  entry: RawKeyEntry,
  defaultBaseUrl: string,
  source: string,
  warnings: string[],
): AdministrationCredentials | null {
  if (typeof entry === 'string') {
    return entry ? { apiKey: entry, baseUrl: defaultBaseUrl } : null;
  }
  if (!entry || typeof entry !== 'object') return null;

  const apiKey = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : '';
  if (!apiKey) return null;

  let client: ClientCredentials | undefined;
  try {
    client = readClientCredentials(entry.clientId, entry.clientSecret, {
      id: '"clientId"',
      secret: '"clientSecret"',
      source: `The entry for ${source}`,
    });
  } catch (err) {
    warnings.push(
      `${err instanceof Error ? err.message : String(err)} The entry gets no API client of its own: ` +
        'the server-wide one applies when YUKI_CLIENT_ID and YUKI_CLIENT_SECRET are set.',
    );
  }
  const credentials = (baseUrl: string): AdministrationCredentials => ({ apiKey, baseUrl, ...(client && { client }) });

  if (typeof entry.baseUrl === 'string' && entry.baseUrl.trim()) {
    return credentials(normalizeBaseUrl(entry.baseUrl));
  }
  if (typeof entry.region === 'string' && entry.region.trim()) {
    const host = regionHost(entry.region);
    if (!host) {
      throw new Error(
        `Unknown region "${entry.region.trim()}" for ${source}. Supported regions: ${SUPPORTED_REGIONS}. ` +
          'Alternatively set "baseUrl" to a full API URL.',
      );
    }
    return credentials(host);
  }
  return credentials(defaultBaseUrl);
}

/**
 * Diff returned by `YukiClient.reloadApiKeys` so callers can report what changed
 * — useful for the `reload_keys` MCP tool and for log-stderr lines.
 */
export interface ApiKeyReloadDiff {
  /** Keys that did not exist before this reload. */
  added: string[];
  /** Keys that existed before but changed API key, host or API client (session invalidated). */
  updated: string[];
  /** Keys that existed before but are no longer in the file (session invalidated). */
  removed: string[];
  /** Final size of the map after reload. */
  total: number;
}

export class YukiClient {
  private readonly apiKey: string;
  private readonly domainId: string;
  private readonly baseUrl: string;
  /** Server-wide API client (YUKI_CLIENT_ID / YUKI_CLIENT_SECRET); a keys-file entry may bring its own. */
  private readonly client: ClientCredentials | undefined;
  private readonly parser: XMLParser;

  /**
   * Map from administrationId → credentials (API key + API base URL).
   * Populated from the JSON keys file at startup and mutated in place by
   * `reloadApiKeys()` so that all tools automatically see the latest set
   * without rebuilding the client.
   */
  private readonly apiKeyMap: Map<string, AdministrationCredentials>;

  /**
   * Session cache keyed by apiKey. Each distinct API key authenticates once and
   * reuses the same session ID for subsequent calls.
   */
  private readonly sessionCache = new Map<string, string>();

  /**
   * Sessions opened with an API client (`AuthenticateClient`): per API key, like `sessionCache`,
   * and within a key per Client-ID. They are kept apart from the ordinary sessions: only the
   * Purchase web service uses them, so configuring a client changes nothing for the other services.
   */
  private readonly clientSessionCache = new Map<string, Map<string, string>>();

  /**
   * API key, API base URL and API client per live session ID. A session is only
   * valid on the host that issued it, so data calls are routed by the session ID
   * they carry. That is what lets one server instance serve administrations in
   * different regions without every tool having to pass the administration along.
   * The key and the client are what `renewSession` opens a new session with.
   */
  private readonly sessionOrigins = new Map<string, SessionOrigin>();

  /**
   * The session that replaced a session Yuki refused, per refused session ID. A tool that makes
   * several calls keeps passing the ID it started with; `callSoap` follows this to the live one.
   * Holds the promise, so calls that find the same session refused share one new session.
   */
  private readonly sessionRenewals = new Map<string, Promise<string>>();

  /**
   * Yuki domain ID per live session ID, as reported by GetCurrentDomain. The
   * Contact web service takes this ID, which is a different GUID from the
   * administration ID that every other service takes.
   */
  private readonly sessionDomains = new Map<string, string>();

  constructor(
    apiKey: string,
    domainId: string,
    apiKeyMap?: Map<string, AdministrationCredentials>,
    baseUrl: string = YUKI_BASE_URL,
    client?: ClientCredentials,
  ) {
    this.apiKey = apiKey;
    this.domainId = domainId;
    this.baseUrl = baseUrl;
    this.client = client;
    this.apiKeyMap = apiKeyMap ?? new Map();
    this.parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      // Strip namespace prefixes so we can address tags by their local name
      removeNSPrefix: true,
      // Values are typed by parseYukiValue. The parser's own number parsing stays off: it drops
      // leading zeros and plus signs and reads 1E5 and 0x1A as numbers.
      parseAttributeValue: false,
      parseTagValue: false,
      // The processors get the path of the element as a string (elementOfPath reads it)
      jPath: true,
      tagValueProcessor: (tagName, value) => parseYukiValue(tagName, value),
      attributeValueProcessor: (attrName, value, path) =>
        // <CostCategory ID="40300">: this ID is a GL account code, unlike the numeric IDs of folders and types
        attrName === 'ID' && elementOfPath(path) === 'CostCategory' ? value : parseYukiValue(attrName, value),
      // Force known collection tags to always be arrays
      // A row is a record: an element without child elements is a value, whatever its name
      isArray: (tagName: string, _path: unknown, isLeafNode: boolean) => !isLeafNode && ALWAYS_ARRAY_TAGS.has(tagName),
    });
  }

  /**
   * Return a valid Yuki session ID, authenticating if needed.
   *
   * When `adminId` is provided and exists in the API key map, the corresponding
   * per-administration API key — and its API host — is used for authentication.
   * Otherwise falls back to the default `YUKI_API_KEY` on the server-wide host.
   * This session never carries the API client: see `getClientSessionID` for that.
   *
   * Session IDs are cached per API key for the lifetime of this process. When Yuki
   * lets a session expire, `callSoap` opens a new one and repeats the call, so
   * callers do not handle expiry themselves.
   */
  async getSessionID(adminId?: string): Promise<string> {
    const { apiKey, baseUrl } = this.resolveCredentials(adminId);
    return this.sessionCache.get(apiKey) ?? this.openSession({ apiKey, baseUrl });
  }

  /**
   * Return a session opened with Yuki's API client on top of the API key, or undefined when no
   * Client-ID and Secret are configured for this administration.
   *
   * Yuki's Purchase web service needs such a session, so this is the one to use for Purchase.asmx.
   * Every other service keeps using `getSessionID`. A caller that gets undefined can fall back to
   * the ordinary session and let Yuki decide.
   *
   * The client comes from the administration's keys-file entry (`clientId` / `clientSecret`) and
   * otherwise from `YUKI_CLIENT_ID` / `YUKI_CLIENT_SECRET`. Cached per API key and client, for the
   * lifetime of the process, like the ordinary session.
   */
  async getClientSessionID(adminId?: string): Promise<string | undefined> {
    const { apiKey, baseUrl, client } = this.resolveCredentials(adminId);
    if (!client) return undefined;

    return this.clientSessionCache.get(apiKey)?.get(client.clientId) ?? this.openSession({ apiKey, baseUrl, client });
  }

  /**
   * Authenticate with Yuki and cache the session: with the API client when the origin names one
   * (`AuthenticateClient`), else with the API key alone (`Authenticate`).
   */
  private async openSession(origin: SessionOrigin): Promise<string> {
    const { apiKey, baseUrl, client } = origin;

    // These calls have no session yet, so they are the ones that name their host.
    // AuthenticateClient exists on every service; it is called on the one the session is for.
    // Parameters in the order of the WSDL: clientID, clientSecret, accessKey.
    const result = await this.sendSoap(
      client
        ? {
            service: 'Purchase.asmx',
            method: 'AuthenticateClient',
            params: { clientID: client.clientId, clientSecret: client.clientSecret, accessKey: apiKey },
            baseUrl,
          }
        : { service: 'Accounting.asmx', method: 'Authenticate', params: { accessKey: apiKey }, baseUrl },
    );

    const sessionID = extractString(result);
    if (!sessionID) {
      throw new Error(
        client
          ? 'AuthenticateClient returned an empty session ID. Check the Client-ID, the Secret and the API key.'
          : 'Authenticate returned an empty session ID. Check your API key.',
      );
    }

    if (client) {
      const sessions = this.clientSessionCache.get(apiKey) ?? new Map<string, string>();
      sessions.set(client.clientId, sessionID);
      this.clientSessionCache.set(apiKey, sessions);
    } else {
      this.sessionCache.set(apiKey, sessionID);
    }
    this.sessionOrigins.set(sessionID, origin);
    return sessionID;
  }

  /**
   * Open a new session in place of one that Yuki refused, with the key, host and client the
   * refused one was opened with. Returns undefined when this client did not open that session, or
   * no longer holds it: after `reload_keys` changed or removed its key, the caller gets the fault.
   */
  private renewSession(rejected: string): Promise<string> | undefined {
    const pending = this.sessionRenewals.get(rejected);
    if (pending) return pending;

    const origin = this.sessionOrigins.get(rejected);
    if (!origin) return undefined;

    const { apiKey, client } = origin;
    const domain = this.sessionDomains.get(rejected);
    this.sessionOrigins.delete(rejected);
    this.sessionDomains.delete(rejected);
    if (client) this.clientSessionCache.get(apiKey)?.delete(client.clientId);
    else this.sessionCache.delete(apiKey);

    const renewal = this.openSession(origin).then((sessionID) => {
      // Same API key, so the same Yuki domain: no need to ask again
      if (domain) this.sessionDomains.set(sessionID, domain);
      return sessionID;
    });
    this.sessionRenewals.set(rejected, renewal);
    // A failed attempt is not kept: the next call authenticates again through getSessionID
    renewal.catch(() => this.sessionRenewals.delete(rejected));
    return renewal;
  }

  /** The session to send in place of `sessionID`: itself, or the one that replaced it. */
  private async liveSession(sessionID: string): Promise<string> {
    let live = sessionID;
    for (let renewal = this.sessionRenewals.get(live); renewal; renewal = this.sessionRenewals.get(live)) {
      live = await renewal;
    }
    return live;
  }

  /**
   * The API key, the API host and the optional API client to use for an administration: those of
   * its keys-file entry, else the server-wide ones. Throws when there is no API key at all.
   */
  private resolveCredentials(adminId?: string): { apiKey: string; baseUrl: string; client?: ClientCredentials } {
    const entry = adminId ? this.apiKeyMap.get(adminId) : undefined;
    const apiKey = entry?.apiKey ?? this.apiKey;

    if (!apiKey) {
      throw new Error(
        adminId
          ? `No API key found for administration ${adminId}. ` +
              'Run a full sync from the dashboard or set YUKI_API_KEY.'
          : 'No API key configured. Set YUKI_API_KEY or run a full sync from the dashboard.',
      );
    }

    return { apiKey, baseUrl: entry?.baseUrl ?? this.baseUrl, client: entry?.client ?? this.client };
  }

  /**
   * Clear the cached session(s).
   *
   * When `adminId` is provided, only the sessions for that administration's key
   * are cleared. Without arguments all cached sessions are cleared.
   */
  invalidateSession(adminId?: string): void {
    if (adminId) {
      const apiKey = this.apiKeyMap.get(adminId)?.apiKey ?? this.apiKey;
      if (apiKey) this.evictSession(apiKey);
    } else {
      this.sessionCache.clear();
      this.clientSessionCache.clear();
      this.sessionOrigins.clear();
      this.sessionRenewals.clear();
      this.sessionDomains.clear();
    }
  }

  /** Drop the cached sessions for an API key together with their host and domain bindings. */
  private evictSession(apiKey: string): void {
    const clientSessions = this.clientSessionCache.get(apiKey)?.values() ?? [];
    for (const sessionID of [this.sessionCache.get(apiKey), ...clientSessions]) {
      if (sessionID === undefined) continue;
      this.sessionOrigins.delete(sessionID);
      this.sessionDomains.delete(sessionID);
    }
    this.sessionCache.delete(apiKey);
    this.clientSessionCache.delete(apiKey);
  }

  /**
   * The ID of the Yuki domain a session belongs to, as GetCurrentDomain reports it.
   *
   * Contact.asmx takes this ID in its `domainID` parameter. It is not the
   * administration ID: a domain is the Yuki environment that holds one or more
   * administrations, and the two are different GUIDs. Costs one request per
   * session; the answer is cached with the session.
   */
  async getDomainID(sessionID: string): Promise<string> {
    const cached = this.sessionDomains.get(sessionID);
    if (cached) return cached;

    const result = await this.callSoap({
      service: 'Accounting.asmx',
      method: 'GetCurrentDomain',
      params: { sessionID },
    });

    // <Domains><Domain ID="…"><Name>…</Name></Domain></Domains>
    const domains = (result as Record<string, unknown> | null)?.['Domains'] as Record<string, unknown> | undefined;
    const domain = Array.isArray(domains?.['Domain']) ? (domains['Domain'] as unknown[])[0] : domains?.['Domain'];
    const id = (domain as Record<string, unknown> | undefined)?.['@_ID'];
    if (typeof id !== 'string' || !id) {
      throw new Error('Yuki did not report a domain for this session (GetCurrentDomain)');
    }

    this.sessionDomains.set(sessionID, id);
    return id;
  }

  /**
   * Pick the API base URL for a call: an explicit `baseUrl` on the options,
   * else the host that issued the session ID in the params, else the
   * server-wide default.
   */
  private resolveCallBaseUrl(options: SoapCallOptions): string {
    if (options.baseUrl) return options.baseUrl;
    const sessionParam = sessionParamOf(options.params);
    const sessionID = sessionParam && (options.params[sessionParam] as string);
    return (sessionID && this.sessionOrigins.get(sessionID)?.baseUrl) || this.baseUrl;
  }

  /** The default domain / administration ID from the environment. */
  get defaultDomainId(): string {
    return this.domainId;
  }

  /** The server-wide API base URL; keys-file entries may override it per administration. */
  get defaultBaseUrl(): string {
    return this.baseUrl;
  }

  /** Number of administration-specific API keys loaded from the keys file. */
  get apiKeyCount(): number {
    return this.apiKeyMap.size;
  }

  /** True when a server-wide API key (`YUKI_API_KEY`) is configured. */
  get hasDefaultApiKey(): boolean {
    return this.apiKey !== '';
  }

  /** True when the keys file holds an API key for this administration. */
  hasKeyFor(adminId: string): boolean {
    return this.apiKeyMap.has(adminId);
  }

  /**
   * Replace the in-memory `apiKeyMap` with `next`, in place. Sessions for
   * entries whose API key, host **or API client changed**, or that were
   * **removed**, are evicted from the session cache so the next call
   * re-authenticates against Yuki with the correct credentials on the correct
   * host. Sessions for unchanged entries are kept warm.
   *
   * Designed to be called from the `reload_keys` MCP tool after a fresh
   * `api-keys.json` has been written (e.g. by a `create_api_key` flow in a
   * sibling MCP server). Avoids the need to restart the MCP server.
   *
   * Returns a diff so callers can report what changed.
   */
  reloadApiKeys(next: Map<string, AdministrationCredentials>): ApiKeyReloadDiff {
    const added: string[] = [];
    const updated: string[] = [];
    const removed: string[] = [];

    // Detect updates + removals against the previous state
    for (const [adminId, previous] of this.apiKeyMap) {
      const entry = next.get(adminId);
      if (entry === undefined) {
        removed.push(adminId);
        // Evict the cached session for the removed key
        this.evictSession(previous.apiKey);
      } else if (
        entry.apiKey !== previous.apiKey ||
        entry.baseUrl !== previous.baseUrl ||
        !sameClient(entry.client, previous.client)
      ) {
        updated.push(adminId);
        // Evict the sessions bound to the old key, host or API client
        this.evictSession(previous.apiKey);
      }
    }

    // Detect additions
    for (const adminId of next.keys()) {
      if (!this.apiKeyMap.has(adminId)) added.push(adminId);
    }

    // Apply the new state in place (preserves the Map reference)
    this.apiKeyMap.clear();
    for (const [adminId, entry] of next) {
      this.apiKeyMap.set(adminId, entry);
    }

    return { added, updated, removed, total: this.apiKeyMap.size };
  }

  // ── Core SOAP plumbing ──────────────────────────────────────────────────────

  /** Build a SOAP 1.1 envelope around the given method body. */
  private buildSoapEnvelope(method: string, paramsXml: string): string {
    return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope
  xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xmlns:xsd="http://www.w3.org/2001/XMLSchema">
  <soap:Body>
    <${method} xmlns="${YUKI_NAMESPACE}">
      ${paramsXml}
    </${method}>
  </soap:Body>
</soap:Envelope>`;
  }

  /**
   * Serialise a params object to sibling XML elements, skipping undefined/empty values.
   * - XmlValue instances are embedded as raw XML (no escaping).
   * - All other values are XML-escaped to prevent injection.
   */
  private serializeParams(params: Record<string, SoapParamValue>): string {
    return Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([key, v]) => {
        if (v instanceof XmlValue) {
          return `<${key}>${v.xml}</${key}>`;
        }
        return `<${key}>${escapeXml(String(v))}</${key}>`;
      })
      .join('\n      ');
  }

  /**
   * Execute a SOAP call against a Yuki web service.
   *
   * Returns the parsed inner content of `<{method}Result>`, or the full
   * `<{method}Response>` when no Result wrapper is present.
   *
   * Throws a descriptive Error on SOAP faults or HTTP errors.
   *
   * When Yuki refuses the session the call carries, because it expired, a new session is opened
   * with the same API key and the call is made once more. Yuki refuses such a call before it does
   * anything, so repeating it is safe for the methods that write too. A second refusal is thrown.
   */
  async callSoap(options: SoapCallOptions): Promise<unknown> {
    const sessionParam = sessionParamOf(options.params);
    if (!sessionParam) return this.sendSoap(options);

    const withSession = (sessionID: string): SoapCallOptions => ({
      ...options,
      params: { ...options.params, [sessionParam]: sessionID },
    });

    // The caller may still hold a session that an earlier call found refused and replaced
    const sessionID = await this.liveSession(options.params[sessionParam] as string);
    try {
      return await this.sendSoap(withSession(sessionID));
    } catch (error) {
      if (!(error instanceof SessionRejectedError)) throw error;
      const renewal = this.renewSession(sessionID);
      if (!renewal) throw error;
      return this.sendSoap(withSession(await renewal));
    }
  }

  /** One SOAP request, as `callSoap` describes it, without the renewal of a refused session. */
  private async sendSoap(options: SoapCallOptions): Promise<unknown> {
    const { service, method, params } = options;
    const url = `${this.resolveCallBaseUrl(options)}${service}`;
    const soapBody = this.buildSoapEnvelope(method, this.serializeParams(params));
    const soapAction = `${YUKI_NAMESPACE}${method}`;

    let responseData: string;

    try {
      const response = await axios.post<string>(url, soapBody, {
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: `"${soapAction}"`,
        },
        timeout: 30_000,
        responseType: 'text',
      });
      responseData = response.data;
    } catch (err) {
      if (axios.isAxiosError(err)) {
        if (err.response?.data) {
          const fault = this.extractSoapFault(err.response.data as string);
          if (fault) throw soapFault(fault, url);
          throw new Error(`HTTP ${err.response.status} ${err.response.statusText} from ${url}`);
        }
        throw new Error(`Network error calling Yuki API: ${err.message}`);
      }
      throw err;
    }

    const parsed = this.parser.parse(responseData) as Record<string, unknown>;
    const body = (parsed?.Envelope as Record<string, unknown> | undefined)?.Body as Record<string, unknown> | undefined;

    if (!body) {
      throw new Error('Invalid SOAP response: missing <soap:Body>');
    }

    if (body['Fault']) {
      throw soapFault(this.extractSoapFault(responseData), url);
    }

    // Unwrap <{method}Response><{method}Result> automatically
    const responseKey = `${method}Response`;
    const resultKey = `${method}Result`;
    if (responseKey in body) {
      const methodResponse = body[responseKey];
      if (typeof methodResponse === 'object' && methodResponse !== null) {
        const response = methodResponse as Record<string, unknown>;
        return resultKey in response ? response[resultKey] : response;
      }
      // <{method}Response /> without a result element: the method returned nothing
      return methodResponse ?? '';
    }

    return body;
  }

  /** Parse a SOAP fault string from raw XML, returning null if none found. */
  private extractSoapFault(xml: string): string | null {
    try {
      const parsed = this.parser.parse(xml) as Record<string, unknown>;
      const body = (parsed?.Envelope as Record<string, unknown> | undefined)?.Body as
        Record<string, unknown> | undefined;
      const fault = body?.Fault as Record<string, unknown> | undefined;
      if (!fault) return null;

      // SOAP 1.1 faultstring
      if (typeof fault['faultstring'] === 'string') return fault['faultstring'];
      // SOAP 1.2 Reason/Text
      const text = (fault['Reason'] as Record<string, unknown> | undefined)?.Text;
      if (typeof text === 'string') return text;

      return JSON.stringify(fault);
    } catch {
      return null;
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Escape special XML characters in a plain-text value.
 * Always call this before embedding user-supplied strings inside XML.
 */
export function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Extract a plain string value from a parsed SOAP result (handles wrapping objects). */
function extractString(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  // fast-xml-parser sometimes wraps a text node in { "#text": "..." }
  if (value && typeof value === 'object') {
    const text = (value as Record<string, unknown>)['#text'];
    if (typeof text === 'string') return text.trim() || null;
  }
  return null;
}
