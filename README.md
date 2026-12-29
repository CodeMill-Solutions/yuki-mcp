# yuki-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that connects AI agents to [Nmbrs Accounting](https://www.nmbrs.com/nl/accounting) — the accounting software formerly known as Yuki — via its SOAP API.

> **Yuki is now Nmbrs Accounting.** Since 1 September 2026, Yuki in the Netherlands [continues as Nmbrs Accounting](https://www.nmbrs.com/nl/accounting/nmbrs-accounting-en). In Belgium the product is still called [Yuki](https://www.yukisoftware.com/be-nl/). Nothing changed for the API: the web services and API hosts are the same, so this server works with both and keeps its package name, tool names and `YUKI_*` settings. The rest of this README says "Yuki" for short.

Built with Node.js, TypeScript, and [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk).

---

## Installation

The quickest way is to let your MCP host run the package directly through `npx` — nothing to install or build. Add it to your MCP host configuration (e.g. `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "yuki": {
      "command": "npx",
      "args": ["-y", "@codemill-solutions/yuki-mcp"],
      "env": {
        "YUKI_API_KEY": "your-api-key-here",
        "YUKI_DOMAIN_ID": "your-administration-guid-here",
        "YUKI_REGION": "nl"
      }
    }
  }
}
```

> **Belgian administrations must set `YUKI_REGION=be`.** See [API region](#api-region).

Prefer a pinned local install? Install the package and point your host at its entry point instead:

```bash
npm install @codemill-solutions/yuki-mcp
```

```json
{
  "mcpServers": {
    "yuki": {
      "command": "node",
      "args": ["/absolute/path/to/node_modules/@codemill-solutions/yuki-mcp/dist/index.js"],
      "env": {
        "YUKI_API_KEY": "your-api-key-here",
        "YUKI_DOMAIN_ID": "your-administration-guid-here",
        "YUKI_REGION": "nl"
      }
    }
  }
}
```

> Desktop MCP hosts such as Claude Desktop do not inherit your shell's `PATH`. If the server only reports **"Server disconnected"**, use absolute paths for the command (`which npx` / `which node`, e.g. `/opt/homebrew/bin/npx` on Apple Silicon Macs) — see [Troubleshooting](#troubleshooting).

---

## Prerequisites

- Node.js 20+
- An account on Nmbrs Accounting (or Yuki in Belgium) with web service access enabled
- Your web service API key: Settings → Web services (see [where to find the API key and administration ID](https://support.yuki.nl/en/support/solutions/articles/80000786451))

---

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Edit `.env`:

```env
YUKI_API_KEY=your-api-key-here
YUKI_DOMAIN_ID=your-administration-guid-here  # optional at startup
YUKI_REGION=nl                                # nl (default) or be
# YUKI_UPLOAD_DIR=/absolute/path/to/upload-pdfs
# YUKI_UPLOAD_MAX_BYTES=26214400
```

`YUKI_DOMAIN_ID` can be left empty — the server starts without it. Call `get_administrations` to discover the correct GUID, then pass it via the `administrationId` parameter on individual tools.

Despite its name, `YUKI_DOMAIN_ID` holds the **administration** ID: the `ID` that `get_administrations` returns, not its `DomainID`. Yuki's domain ID is a different GUID, and the server looks it up by itself where it is needed.

### 3. Build

```bash
npm run build
```

### 4. Connect to an MCP host

Add to your MCP host configuration (e.g. `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "yuki": {
      "command": "node",
      "args": ["/absolute/path/to/yuki-mcp/dist/index.js"],
      "env": {
        "YUKI_API_KEY": "your-api-key-here",
        "YUKI_DOMAIN_ID": "your-administration-guid-here"
      }
    }
  }
}
```

---

## API region

Yuki runs a separate API host per region, and an administration only exists on the host
for its own region. A key for a Belgian administration authenticates successfully against
the Dutch host but then fails on **every** data call with:

```
SOAP Fault: Domain has no active database
```

The 2026 rename in the Netherlands changed the product name, not the API hosts:

| Region | Product name | API host |
| --- | --- | --- |
| `nl` | Nmbrs Accounting (formerly Yuki) | `api.yukiworks.nl` |
| `be` | Yuki | `api.yukiworks.be` |

Set the region to match your administration:

| Variable | Values | Default | Purpose |
| --- | --- | --- | --- |
| `YUKI_REGION` | `nl`, `be` | `nl` | Selects a known regional API host |
| `YUKI_BASE_URL` | full URL | — | Overrides `YUKI_REGION` entirely; use for hosts not listed above |

```env
YUKI_REGION=be
```

`YUKI_BASE_URL` takes precedence when both are set, so a new or private host can be reached
without waiting on a release:

```env
YUKI_BASE_URL=https://api.yukiworks.be/ws/
```

Defaults are unchanged — omitting both keeps the previous `api.yukiworks.nl` behaviour.

### Per administration

`YUKI_REGION` / `YUKI_BASE_URL` set the server-wide default. When one server serves administrations in more than one region, pin the exceptions in the [keys file](#keys-file-format):

```json
{
  "<dutch-administration-id>": "api-key-nl",
  "<belgian-administration-id>": { "apiKey": "api-key-be", "region": "be" }
}
```

When a call still lands on the wrong host, the `Domain has no active database` fault names the host that was called and the regions to try.

---

## Multi-administration support

If you manage **multiple Yuki administrations** (each with its own API key), you can supply a JSON file that maps every `administrationId` to its corresponding API key. The server then authenticates per administration automatically — no single shared key required. Administrations in different regions can share one server: give an entry its own `region`.

### Keys file format

Each value is either the API key itself, or an object with the key plus optional overrides:

```json
{
  "a1b2c3d4-0000-0000-0000-000000000001": "api-key-for-admin-1",
  "a1b2c3d4-0000-0000-0000-000000000002": { "apiKey": "api-key-for-admin-2", "region": "be" },
  "a1b2c3d4-0000-0000-0000-000000000003": { "apiKey": "api-key-for-admin-3", "baseUrl": "https://api.yukiworks.be/ws/" },
  "a1b2c3d4-0000-0000-0000-000000000004": { "apiKey": "api-key-for-admin-4", "clientId": "client-id", "clientSecret": "client-secret" }
}
```

| Field | Required | Purpose |
|-------|----------|---------|
| `apiKey` | yes | The administration's API key |
| `region` | no | `nl` or `be` — the API host for this administration. Defaults to the server-wide `YUKI_REGION` |
| `baseUrl` | no | Full API URL for this administration; takes precedence over `region` |
| `clientId` | no | Client-ID for the Purchase web service, for this administration. Takes precedence over `YUKI_CLIENT_ID`. See [Client-ID and Secret for purchase invoices](#client-id-and-secret-for-purchase-invoices) |
| `clientSecret` | no | The Secret that belongs to `clientId`. Set both or neither |

Plain string entries keep using the server-wide region, so existing files work unchanged. An unknown `region` is reported as an error (at startup or from `reload_keys`) rather than silently falling back to the default host. A `clientId` without `clientSecret`, or the other way round, is reported as a warning instead, at startup and by `reload_keys`: that entry gets no client of its own, so the server-wide pair from `YUKI_CLIENT_ID` and `YUKI_CLIENT_SECRET` applies to it when that is set, and the rest of the file loads as usual. Each session is bound to the host that issued it, so tools need no extra parameters; `reload_keys` treats a changed region or client like a changed key and re-authenticates.

### Path resolution (first match wins)

| Priority | Path |
|----------|------|
| 1 | `YUKI_API_KEYS_FILE` environment variable (explicit path) |
| 2 | `~/.yuki/api-keys.json` (default user-level location) |
| 3 | `./api-keys.json` (local fallback for development) |

### Environment variable

```env
YUKI_API_KEYS_FILE=/path/to/your/api-keys.json
```

When a keys file is present, `YUKI_API_KEY` becomes optional — the file keys are used for all administration-specific tool calls, and `YUKI_API_KEY` (if set) serves as the fallback for tools that don't target a specific administration (e.g. `get_administrations`). Those tools take an optional `administrationId` to use the key of that administration instead; without a server-wide key they use the key of `YUKI_DOMAIN_ID`.

`list_documents`, `search_documents` and `download_document` read the administration their API key belongs to. With a keys file they therefore need an `administrationId` (or `YUKI_DOMAIN_ID`), and their result names the administration it came from.

`upsert_contact` saves a contact in the domain its API key belongs to, and Yuki cannot check that against an administration. So it is stricter than the read tools: an `administrationId` without an entry in the keys file is refused, instead of being served with the server-wide `YUKI_API_KEY`. Only the default administration (`YUKI_DOMAIN_ID`) may use the server-wide key.

If neither `YUKI_API_KEY` nor a keys file is found at startup, the server logs a warning but continues running — tools will return an error when called.

### Reloading keys at runtime

When a new key is generated externally — for example by a sibling MCP server that drives the Yuki Integraties UI to create a fresh API key for a new administration — the new entry only lands in `~/.yuki/api-keys.json`. By default the MCP server reads that file once at startup, so a freshly added key would require a server restart before it can be used for SOAP calls.

The **`reload_keys`** tool (see [Available tools](#available-tools-31) below) avoids this: it re-reads the keys file from disk and replaces the in-memory map in place. Sessions for entries whose key, region or client **changed** or that were **removed** are evicted from the session cache automatically; sessions for unchanged entries stay warm so subsequent calls do not pay the re-authentication cost.

Typical flow for a sibling tool that has just minted a new key:

```
1. (external) write the new key to ~/.yuki/api-keys.json
2. yuki-mcp.reload_keys()        → { added: [<adminId>], updated: [], removed: [], total: N }
3. yuki-mcp.get_administrations  → now works for the new admin without restart
```

`reload_keys` takes no arguments: it always reads the file resolved by the rules above. Which file holds the keys is the operator's decision — the environment variable or a default location — and an MCP client can trigger a reload but cannot choose the file. Versions up to 1.7.0 accepted an optional `path` argument; it is ignored since 1.7.1 (see the [changelog](CHANGELOG.md)). A file that does not parse is reported as `API keys file at … is not valid JSON`, without quoting its contents.

---

## Client-ID and Secret for purchase invoices

Yuki's Purchase web service asks for more than the API key. It needs an **API client** as well: a Client-ID and a Secret that Yuki issues on request (see Yuki's [Purchase web service](https://support.yuki.nl/en/support/solutions/articles/80001054653) article). Only `process_purchase_invoice` uses that web service. Every other tool works with the API key alone, and a server without these settings behaves exactly as before.

The same article sets a condition on the domain: before purchase invoices are submitted, a user with the Management role has to select the Minimal, Small, Medium, Large or Unlimited bundle in the Store of the domain. Linking a purchase invoice to a project takes the Medium, Large or Unlimited bundle.

| Variable | Purpose |
| --- | --- |
| `YUKI_CLIENT_ID` | Client-ID of the API client |
| `YUKI_CLIENT_SECRET` | The Secret that belongs to it |

```env
YUKI_CLIENT_ID=your-client-id
YUKI_CLIENT_SECRET=your-client-secret
```

Set both or neither: one without the other is reported at startup and not used. With a [keys file](#keys-file-format), an entry can carry its own pair as `clientId` and `clientSecret`; that pair takes precedence over the environment for that administration. Half a pair in an entry is reported as a warning, and that administration then uses the pair from the environment, or no client when there is none.

With a client configured, `process_purchase_invoice` opens its session with `AuthenticateClient(clientID, clientSecret, accessKey)` instead of `Authenticate(accessKey)`. Without one it tries the ordinary session, and adds a `hint` to its result when Yuki refuses the request or answers without a verdict.

Like the API keys, the Client-ID and Secret are server configuration. No tool takes them as an argument and no tool returns them, so an MCP client can neither supply nor read them.

---

## Local PDF uploads

`upload_document_from_path` reads a PDF from disk and sends it to the Yuki archive. Restrict that read with:

| Variable | Default | Purpose |
| --- | --- | --- |
| `YUKI_UPLOAD_DIR` | unset | Directory the tool may read from. The requested path is resolved with `realpath` (symlinks followed) and must stay inside the real path of this directory. |
| `YUKI_UPLOAD_MAX_BYTES` | `26214400` (25 MiB) | Maximum file size, checked before the file is read. |

When `YUKI_UPLOAD_DIR` is unset, the tool can still read any path the server process can access, including a PDF whose file name has no `.pdf` extension. Startup then logs a warning on stderr.

In every mode the file must be a regular file (not a directory, device, or FIFO), no larger than `YUKI_UPLOAD_MAX_BYTES`, and start with the `%PDF` header. When `YUKI_UPLOAD_DIR` is set, the name must also have a `.pdf` extension (case-insensitive). A missing, unreadable, or out-of-directory path is reported as `The requested file could not be read`, without saying whether the path exists. On Windows, UNC paths are rejected before the filesystem is touched.

```env
YUKI_UPLOAD_DIR=/var/lib/yuki-mcp/uploads
YUKI_UPLOAD_MAX_BYTES=26214400
```

---

## Available tools (31)

### Administrations

| Tool | Description |
|------|-------------|
| `get_administrations` | List all administrations (companies) for this API key. **Run this first** to find the correct `administrationId`. With a keys file, pass `administrationId` to list what the key of that administration can see. |
| `get_administration_id` | Look up an administration's GUID by its exact name. Useful when you know the name but not the GUID. Takes the same optional `administrationId` to choose the API key. |
| `reload_keys` | Re-read the `administrationId → apiKey` JSON file (including per-administration `region` and client overrides) from its configured location without restarting the server. Takes no arguments. Returns a diff of added/updated/removed IDs, with warnings for entries that were loaded in part, and invalidates affected sessions. Use after an external `create_api_key` flow. |

### Relations

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `search_relations` | `searchValue`, `searchOption?`, `active?`, `pageNumber?`, `administrationId?` | Search customers and suppliers by name, code, VAT number, email, etc. Returns up to 100 results per page. |
| `upsert_contact` | `contactType`, `fullName`, `contactId?`, `contactCode?`, address, phone, e-mail, … | Create or update a contact (`Person` or `Company`). Yuki updates the contact with `contactId`, else the one with `contactCode`, else the one of the same type and name; when nothing matches it creates one. On an update, fields left out keep their value. Returns the `contactId`. |

### Sales invoices

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_sales_invoices` | `dateOutstanding?`, `sortOrder?`, `includeBankTransactions?` | Retrieve outstanding (unpaid) sales invoices. |
| `process_sales_invoice` | `reference?`, `subject`, `date`, `dueDate`, `contact`, `lines`, `process?` | Create and book a new sales invoice, or use `process=false` without a `reference` to leave it under "To be sent". Optionally email a booked invoice to the customer. Returns a `status` of `succeeded`, `failed`, `skipped` or `unknown`. |

### Purchase invoices

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_missing_invoices` | `types?` | Retrieve bank payments that still need a matching purchase invoice — equivalent to "Postbus → Ontbrekende facturen" in the Yuki web interface. Works for Dutch and Belgian administrations; the response includes `typesSeen`, and an unexpected `<Type>` label can be passed via `types`. |
| `get_purchase_invoices` | `dateOutstanding?`, `sortOrder?`, `includeBankTransactions?` | Retrieve outstanding (unpaid) purchase invoices. |
| `process_purchase_invoice` | `reference`, `date`, `invoiceAmount`, `invoiceVatAmount`, `contact`, `lines`, `documentFileName`, `documentBase64` | Book an incoming purchase invoice together with its original document, which Yuki requires. Needs a [Client-ID and Secret](#client-id-and-secret-for-purchase-invoices). Returns a `status` of `succeeded`, `failed`, `skipped` or `unknown`. **Not verified against Yuki yet** — see [Known limitations](#known-limitations). |

### Transactions & bank

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_transactions` | `glAccountCode`, `startDate`, `endDate` | Retrieve journal entries for a GL account (e.g. a bank account) in a date range. Use `get_gl_accounts` to find the right code. |
| `get_transaction_details` | `reference` | Check if an outstanding item with this reference still exists and retrieve its open amount. |
| `process_journal` | `subject`, `entries[]` | Post a general journal entry (memoriaal). All entry amounts must sum to exactly 0, and so must the entries of each date. Used for bank reconciliation, corrections, and custom bookings. |

### Accounting

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_gl_accounts` | `date?` | Retrieve the balance of GL accounts on a given date (commercial view). Use this to find account codes before calling `get_transactions`. Yuki sends the accounts that were booked on, not the whole chart: `get_gl_account_scheme` lists them all. |
| `get_gl_accounts_fiscal` | `date?` | Same as `get_gl_accounts` but including fiscal corrections. Use for balance sheets and P&L views that must match Yuki's fiscal reports. |
| `get_net_revenue` | `startDate`, `endDate`, `fiscal?` | Retrieve net revenue (netto-omzet) for a date range. Set `fiscal=true` to include fiscal corrections. |

### Accounting info

Richer read-only views from the `AccountingInfo.asmx` service — not available through the standard `Accounting.asmx`.

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_gl_account_scheme` | — | Retrieve the complete GL account scheme (rekeningschema): all codes with type, subtype, description, and active/inactive status. Use to validate GL codes or build account pickers. |
| `get_period_table` | `yearId` | Retrieve the period record of a fiscal year: the first and the last day of the year. |
| `get_gl_transactions_detailed` | `startDate`, `endDate`, `glAccountCode?`, `financialMode?` | Detailed transaction listing with document type, archive folder, fiscal period ID, project code, and mutation user. More complete than `get_transactions`. Leave `glAccountCode` empty for all accounts. |
| `get_transaction_document` | `transactionId` | Download the source PDF for a booked transaction as base64. Use the `id` or `hID` from `get_gl_transactions_detailed`. |
| `get_start_balances` | `yearId`, `financialMode?` | Retrieve opening balances (beginbalansen) per GL account for a fiscal year. |

### Documents

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `upload_document` | `fileName`, `dataBase64`, `folder?`, `amount?` | Upload a PDF to the Yuki archive by passing its content as a base64 string. Use `get_document_folders` first to find the right folder ID. |
| `upload_document_from_path` | `filePath`, `fileName?`, `folder?`, `amount?` | Upload a PDF from a local file path. Reads and encodes the file internally — preferred over `upload_document` when the file is available on disk. Requires a regular file within `YUKI_UPLOAD_MAX_BYTES`; when `YUKI_UPLOAD_DIR` is set, the name must end in `.pdf` and the resolved path must stay inside that directory. |
| `get_document_folders` | — | List all archive folders available in the administration. |
| `list_documents` | `folderId`, `administrationId?` | List documents in a specific archive folder. Returns document IDs, file names, dates, and amounts. |
| `search_documents` | `searchText`, `administrationId?` | Full-text search across all archived documents (file names, amounts, OCR content). |
| `get_document` | `documentId` | Retrieve metadata for a single archived document by its ID (name, folder, tab, date, amount). |
| `download_document` | `documentId`, `administrationId?` | Download an archived document as a base64-encoded string. |
| `get_cost_categories` | — | List available GL cost categories for use as the `costCategory` parameter in upload tools. |

### Backoffice

| Tool | Key parameters | Description |
|------|----------------|-------------|
| `get_workflow` | `administrationId?` | Retrieve backoffice workflow items — documents that could not be processed automatically and are awaiting review by the accountant. |
| `get_outstanding_questions` | `administrationId?` | Retrieve outstanding questions raised by the accountant that require a response before the related documents can be processed. |

---

## Lists in tool results

A tool that returns a list returns `count` and the rows under one name. `count` is the number of rows in the list. One row is a list of one. No rows is `count: 0` and an empty list.

| Tool | The rows |
| --- | --- |
| `get_administrations` | `administrations` |
| `search_relations` | `relations` |
| `get_sales_invoices`, `get_purchase_invoices` | `invoices` |
| `get_transaction_details` | `items` |
| `get_missing_invoices` | `missingInvoices`: the bank payments among the items Yuki sent. `totalItems` counts all items |
| `get_transactions`, `get_gl_transactions_detailed` | `transactions` |
| `get_gl_accounts`, `get_gl_accounts_fiscal`, `get_gl_account_scheme` | `accounts` |
| `get_start_balances` | `balances` |
| `get_period_table` | `periods`: Yuki answers with one record for the year |
| `list_documents`, `search_documents`, `get_document` | `documents` |
| `get_document_folders` | `folders` |
| `get_cost_categories` | `costCategories` |
| `get_workflow` | `documents` |
| `get_outstanding_questions` | `questions` |

A row holds the fields Yuki sent, under Yuki's own names. A field with one value is that value and not a list: the name of the contact on an outstanding item or a booking (`Contact`), the folder of a document (`Folder`), and the `ContactID` of an outstanding item, which Yuki sends twice with the same value.

When Yuki's answer lacks the element a tool expects, the tool fails with "Unexpected answer from Yuki" and the names of the elements it found. It does not return the answer as one row.

`get_workflow` and `get_outstanding_questions` are the exception. The demo administration that these forms were checked on has no workflow documents and no outstanding questions, so their rows were not seen in a real answer. Both tools take the one kind of element inside Yuki's answer as the rows. An answer of another form is passed on as `result`, with a `note` and without `count`.

Up to version 1.8.0 six tools returned `count: 1` with Yuki's whole answer as the only row, and six others passed Yuki's answer on as `result`. The [changelog](CHANGELOG.md) lists where their rows were and where they are now.

---

## Values in tool results

The read tools pass on what Yuki returns, under Yuki's own field names. Yuki sends every value as text. The server turns a value into a JSON number or boolean only where that loses nothing:

- **Always a string:** a code (a GL account `"09000"`, a contact or project code, a postal code), a registration number (CoC, VAT), a reference, a name, a subject, a description, a phone number, an address line and a bank account. Pass such a value back to a tool exactly as it came.
- **A number:** an amount, a balance, a percentage and a rate: `-6500.00` comes back as `-6500`. So does a whole number in any field that is not text: a count, a file size or one of Yuki's numeric IDs, such as the folder ID `7`.
- **A boolean:** `true` and `false`. Yuki writes some flags as `True` and `False` (`IsCustomer`, `IsSupplier`, `ProcessedByYuki`); those are strings.
- **Everything else stays the string Yuki sent:** a value with a leading zero, a plus sign, an exponent, a letter or more than 15 digits, and a number with a fraction in a field that is not an amount, a balance, a percentage or a rate.

The server tells the fields apart by their name:

- **Text:** the name ends in `Code`, `Number`, `Reference`, `Name`, `Subject` or `Account`, or contains `Description` (or `descripton`, as `get_gl_account_scheme` spells it), `Phone`, `Mobile` or `AddressLine`. Also text are `accountID`, `Contact`, `Project`, `Company`, `Folder`, `Tab`, `FolderTab`, `DocumentFolder`, `DocumentFolderTab`, `Tag`, `Tags`, `IBAN`, `BIC` and the base64 content of a document. The `@_ID` of a cost category is text too, because it is a GL account code; the numeric IDs of folders, tabs and document types are numbers.
- **Amount, balance, percentage or rate:** the name contains `Amount`, `Balance`, `Percentage`, `Revenue` or `Budget`, or ends in `Rate`.

Up to version 1.8.0 every value that looked like a number was returned as one, which cost the GL account `09000` its zero (see the [changelog](CHANGELOG.md)).

---

## Known limitations

- **`process_purchase_invoice` has not been verified against Yuki.** Its document validates against Yuki's purchase invoice schema, and with a [Client-ID and Secret](#client-id-and-secret-for-purchase-invoices) configured the session is opened the way the Purchase web service asks. No invoice has been sent with it, because that takes a Client-ID and Secret, which Yuki issues on request. Untested in particular: whether Yuki accepts the invoice, and which `lineVatType` it expects for an ordinary purchase. Check the result in Yuki.
- **`upsert_contact` has been run against Yuki for a company only.** Creating a company, updating it by `contactId` and passing a `contactId` that does not exist were tried on a demo administration. A person, and matching an existing contact on `contactCode` or on its name, follow Yuki's schema and documentation but were not run.
- **Yuki's contact web service has no delete, and no bank account or website.** A contact created with `upsert_contact` can only be removed in Yuki itself, and its bank account can only be set with a purchase invoice or in Yuki.
- **`search_relations` does not return everything Yuki stores for a contact.** It returns no mobile number for a company and no work address for a person, so those cannot be read back after `upsert_contact` has set them.

Up to version 1.8.0 `upsert_contact` and `process_purchase_invoice` could not work: the documents they sent did not follow Yuki's schemas (see the [changelog](CHANGELOG.md)).

---

## Testing

### Option 1 — MCP Inspector (tool-level, no LLM)

```bash
npm run inspect
```

Opens a browser UI at `http://localhost:5173` where you can call individual tools and inspect raw responses.

### Option 2 — Agent test harness (with Claude)

Runs a full agentic loop: Claude reasons about the task, calls tools, and returns a final answer — exactly as an AI agent would use this MCP.

Add your Anthropic API key to `.env`:

```env
ANTHROPIC_API_KEY=sk-ant-...
```

Then run a scenario:

```bash
npm run agent                                              # default: get_administrations
npm run agent -- --scenario outstanding-invoices
npm run agent -- --scenario search-relations --arg "Bedrijf BV"
npm run agent -- --scenario gl-accounts
npm run agent -- --scenario bank-transactions --arg "1200"
npm run agent -- --scenario full-workflow
```

Available scenarios: `get-administrations`, `search-relations`, `outstanding-invoices`, `outstanding-payables`, `gl-accounts`, `bank-transactions`, `full-workflow`.

---

## Architecture

```
src/
├── index.ts                  # Entry point — loads env + keys file, warns if uploads are unrestricted, registers tools, starts stdio transport
├── yuki-client.ts            # SOAP client: per-key session cache, envelope builder, axios HTTP, fast-xml-parser,
│                             # typing of the values Yuki returns
├── upload-file.ts            # path, size and PDF checks for upload_document_from_path
└── tools/
    ├── administrations.ts    # get_administrations, get_administration_id
    ├── relations.ts          # search_relations, upsert_contact
    ├── invoices.ts           # get_sales_invoices, get_purchase_invoices,
    │                         # process_sales_invoice, process_purchase_invoice
    ├── transactions.ts       # get_transactions, get_transaction_details, process_journal
    ├── accounting.ts         # get_gl_accounts, get_gl_accounts_fiscal, get_net_revenue
    ├── accounting-info.ts    # get_gl_account_scheme, get_period_table,
    │                         # get_gl_transactions_detailed, get_transaction_document,
    │                         # get_start_balances, get_missing_invoices
    ├── documents.ts          # upload_document, upload_document_from_path,
    │                         # get_document_folders, list_documents, search_documents,
    │                         # get_document, download_document, get_cost_categories
    ├── backoffice.ts         # get_workflow, get_outstanding_questions
    ├── rows.ts               # shared helper: the rows of a list in Yuki's answer, for no, one and several rows
    └── session-scope.ts      # shared helper: opens a session with the API key of the right administration

scripts/
└── test-agent.ts             # Agent test harness (Claude + MCP client loop)

test/
├── session-renewal.test.mjs  # npm test: session expiry and renewal against a simulated Yuki
└── upload-document-from-path.test.mjs  # path restriction, size, type and PDF checks for local uploads
```

### Auth flow

Yuki uses a two-step authentication pattern:

1. `Authenticate(accessKey)` → returns a temporary `sessionID`
2. All subsequent calls include that `sessionID`

`YukiClient.getSessionID(adminId?)` handles this transparently. When called with an `administrationId`, it resolves the matching API key from the loaded keys map. Session IDs are cached per API key for the lifetime of the process — `Authenticate` is only called once per key, not once per tool call.

Yuki lets a session expire after a while. When a call comes back with `Session has expired` or `Invalid session ID`, `YukiClient.callSoap` opens a new session with the same API key (and API client, for a Purchase session) and makes the call once more, so a long-running server keeps working without a restart. Yuki refuses such a call before it does anything, so this is safe for the tools that write as well. A second refusal is reported as the error it is.

The Contact service is the exception to "pass the administration ID": it takes Yuki's domain ID, a different GUID. `search_relations` and `upsert_contact` read it from the session with `GetCurrentDomain`, once per session, unless the caller passes a `domainId`.

The Purchase service is the exception to "the API key is enough". `process_purchase_invoice` asks `YukiClient.getClientSessionID(adminId?)` for a session opened with `AuthenticateClient(clientID, clientSecret, accessKey)`, and falls back to the ordinary session when no [Client-ID and Secret](#client-id-and-secret-for-purchase-invoices) are configured. Those sessions are cached per API key too, apart from the ordinary ones, so the other services never see them.

> **Note:** Parameter casing differs across Yuki's services — `sessionId` (lowercase d) on `Sales.asmx` and `Purchase.asmx`; `sessionID` (uppercase D) on `Accounting.asmx`, `AccountingInfo.asmx`, `Contact.asmx`, and `Archive.asmx`. This is handled per-tool.

### XML documents

Write tools (`process_sales_invoice`, `process_purchase_invoice`, `process_journal`, `upsert_contact`) pass structured data to Yuki as an XML string inside the `xmlDoc` SOAP parameter. The `XmlValue` wrapper ensures this XML is embedded raw (not entity-encoded) in the SOAP envelope. All user-supplied values are XML-escaped via `escapeXml()`.

Two rules hold for every such document. It carries no XML declaration of its own, because Yuki answers HTTP 400 to a declaration inside the SOAP body. And its elements follow the order of Yuki's published schema (`http://www.yukiworks.nl/schemas/SalesInvoices.xsd`, `PurchaseInvoices.xsd`, `Journal.xsd`, `Contact.xsd`), because Yuki validates the document as a sequence before processing it.

---

## Rate limits

Yuki enforces **1,000 API requests per day** (upgradeable to 5,000–10,000). Each tool call is 1 request. Session IDs are cached so `Authenticate` is only called once per API key per server process, not once per tool call. A session that expires costs two extra requests: the new `Authenticate` and the repeated call.

Design agent workflows to fetch broad lists once and reference them from the agent's context window rather than re-fetching on every step.

---

## Troubleshooting

| Error | Likely cause |
|-------|-------------|
| **Server disconnected** with no further output | The MCP host could not start the server. Desktop hosts don't inherit your shell's `PATH`, so use absolute paths (`which npx` / `which node`). With package versions up to 1.6.0, `npx` also fails with `could not determine executable to run` because the package had no `bin` entry — upgrade, or run `node` against `dist/index.js` |
| `get_missing_invoices` returns `count: 0` while Yuki shows missing invoices | Your administration reports a `<Type>` label the tool doesn't recognise — check `typesSeen` in the response and pass the bank-side labels via the `types` parameter |
| `SOAP Fault: Authentication failed` | `YUKI_API_KEY` is incorrect or API access is not enabled in Yuki Settings |
| `No API key found for administration …` | The `administrationId` passed to the tool is not in the loaded keys file — check `YUKI_API_KEYS_FILE` |
| `API keys file at … is not valid JSON` | The keys file exists but does not parse — look for a trailing comma or stray character. The file must be a single JSON object mapping `administrationId` → key |
| `SOAP Fault: Invalid domain ID` | `domainId` was given an administration ID. Leave it out and the server uses the domain of the session, or pass the `DomainID` that `get_administrations` returns |
| `SOAP Fault: Administration not found` | Wrong `administrationId` — run `get_administrations` to get the correct GUID |
| `administrationId is required when a keys file is loaded` | `list_documents`, `search_documents` and `download_document` read the administration their API key belongs to — pass `administrationId` or set `YUKI_DOMAIN_ID` |
| `process_sales_invoice` or `process_purchase_invoice` returns `status: "skipped"` or `"unknown"` | Yuki did not confirm the invoice. Check in Yuki whether it exists before sending it again: a retry can book it twice |
| `process_purchase_invoice` fails with a `hint` about a Client-ID and Secret | Yuki refused the request or gave no verdict, and no API client is configured. The Purchase web service needs one next to the API key — see [Client-ID and Secret for purchase invoices](#client-id-and-secret-for-purchase-invoices) |
| `SOAP Fault: Invalid client secret supplied` | Yuki does not know the combination of `YUKI_CLIENT_ID` and `YUKI_CLIENT_SECRET` (or `clientId` and `clientSecret` in the keys file) — compare both with what Yuki sent you |
| `… sets YUKI_CLIENT_ID without YUKI_CLIENT_SECRET` | Only half of the API client is configured. Set both variables, or both keys-file fields, or neither |
| `upsert_contact` returns `status: "unknown"` | Yuki did not answer, or its answer could not be read. Look the contact up with `search_relations` before sending it again: a second attempt can create a duplicate |
| `Administration … has no entry in the keys file` from `upsert_contact` | A contact is saved in the domain of the API key that is used, so `upsert_contact` does not fall back to the server-wide key for an administration you name. Check the ID, or add the administration to the keys file and call `reload_keys` |
| `SOAP Fault: TRMContacts are not found …` | The `contactId` passed to `upsert_contact` does not exist in the domain. Nothing was saved. Look the ID up with `search_relations` (it is the `@_ID` of a contact), or leave `contactId` out to match on code or name |
| `Journal entries do not balance` | Amounts in `process_journal` don't sum to 0 — check debit/credit signs |
| `HTTP 500 from api.yukiworks.nl` | Usually a wrong XML namespace or malformed `xmlDoc` — check the WSDL at `https://api.yukiworks.nl/ws/{Service}.asmx?wsdl` |
| `The requested file does not appear to be a PDF` | The file at `filePath` does not start with the `%PDF` magic bytes — check you're pointing at a valid PDF |
| `The requested file is not a PDF` | `YUKI_UPLOAD_DIR` is set and `filePath` does not have a `.pdf` extension |
| `YUKI_UPLOAD_DIR is not a readable directory` | `YUKI_UPLOAD_DIR` is set but does not resolve to a directory |
| `The requested file could not be read` | `filePath` passed to `upload_document_from_path` is missing, unreadable, or outside `YUKI_UPLOAD_DIR` |
| `The requested path is not a regular file` | `filePath` names a directory, device, FIFO or other non-file |
| `The requested file exceeds the maximum upload size` | The file is larger than `YUKI_UPLOAD_MAX_BYTES` (default 25 MiB) |
| `Network error` | No connectivity to `api.yukiworks.nl` — requests time out after 30 seconds |

---

## About CodeMill Solutions

[CodeMill Solutions](https://codemill.dev/en/) is a Dutch software company based in the Netherlands. We build smart, scalable, and customized solutions that help organizations grow, optimize processes, and realize their digital ambitions.

Our services include:

- **Custom applications** — portals, dashboards, business software, and fully tailored platforms that truly add value.
- **API integrations** — connecting your application with other systems and external platforms via smart API connections.
- **Mobile apps** — iOS and Android apps as a logical extension of your web application(s).

`yuki-mcp` is one of our open-source MCP servers for accounting software, making Nmbrs Accounting (Yuki) accessible to AI agents through the Model Context Protocol. The others:

- [wefact-mcp](https://github.com/CodeMill-Solutions/wefact-mcp) — Nmbrs Invoicing (formerly WeFact)
- [e-boekhouden-mcp](https://github.com/CodeMill-Solutions/e-boekhouden-mcp) — e-Boekhouden
- [twinfield-mcp](https://github.com/CodeMill-Solutions/twinfield-mcp) — Twinfield

📧 [info@codemill.dev](mailto:info@codemill.dev)
🌐 [codemill.dev](https://codemill.dev/en/)
💼 [LinkedIn](https://www.linkedin.com/company/codemill-solutions/)
🐙 [GitHub](https://github.com/CodeMill-Solutions)

---

## License

MIT — see [LICENSE](./LICENSE).
