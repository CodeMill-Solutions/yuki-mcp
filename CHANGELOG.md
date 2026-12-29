# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- **`upload_document_from_path` no longer reads an arbitrary path without checks.**
  Set `YUKI_UPLOAD_DIR` to confine uploads to one directory: the requested path
  is resolved with `realpath` (symlinks followed) and must stay inside the real
  path of that directory, and the name must end in `.pdf`. In every mode the
  file must be a regular file no larger than `YUKI_UPLOAD_MAX_BYTES` (default
  25 MiB) and must start with `%PDF`. Missing, unreadable and out-of-directory
  paths share one error that does not say whether the path exists. When
  `YUKI_UPLOAD_DIR` is unset, any readable path is still accepted, including a
  PDF whose file name has no `.pdf` extension, and startup logs a warning on
  stderr.

## [2.0.2] - 2026-12-09

### Fixed

- **A long-running server kept using a session that Yuki had let expire.**
  Sessions are cached for the lifetime of the process, and once Yuki answered
  `SOAP Fault: Session has expired` every tool kept failing with it until the
  server was restarted or `reload_keys` evicted the session. `YukiClient.callSoap`
  now opens a new session with the same API key, host and (for a Purchase
  session) API client, and makes the call once more. This holds for every tool
  and for code that uses `YukiClient` as a library. `Invalid session ID`, which
  Yuki answers for a session it no longer knows, is handled the same way when
  the session is one this client opened. A second refusal is returned to the
  caller, other faults are returned as before, and a session whose key
  `reload_keys` changed or removed is not renewed with the old key. Reported
  by @petermnt in #11, with the first version of the fix and of the tests.

### Added

- **`npm test`**: builds and runs the tests in `test/`, which exercise the
  session handling against a simulated Yuki. No request leaves the machine. CI
  runs them on every pull request.

## [2.0.1] - 2026-12-04

### Security

- **`zod` raised from `^3.25.76` to `^4.6.7`**, which resolves
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
  (memory use when validating oversized collections), reported in issue #4.
  `npm audit` reports no advisories for this release.

### Changed

- The tools take the same input as in 2.0.0, with one exception: a whole
  number outside the safe integer range (beyond ±9007199254740991) is now
  refused where it was passed on to Yuki.
- The input schemas that the server lists differ in two details: an object
  no longer carries `additionalProperties: false`, and a whole number now
  carries that range as `minimum` and `maximum`. An argument the tool does not
  know is ignored, as before.
- The text of a validation error is zod 4's. A wrong type read
  `Expected string, received number` and now reads
  `Invalid input: expected string, received number`. A missing argument read
  `Required` and now reads `Invalid input: expected string, received undefined`.

### Notes

- Checked offline: all 31 tools were given the same 4,814 inputs under zod 3
  and zod 4. Accepted values and the values the tools receive (defaults,
  trimmed text) are the same, apart from the 14 out-of-range numbers above.
  Not repeated: a run against Yuki. The code of the tools did not change.

## [2.0.0] - 2026-12-04

`upsert_contact` and `process_purchase_invoice` now send the documents that
Yuki's schemas describe, and report what Yuki answers instead of always
`success: true`. `upsert_contact` was tried against Yuki and works;
`process_purchase_invoice` could not be tried, see the notes at the end. Both
tools change their input, so read "Changed" before upgrading an agent that
calls them.

The tools now return codes and other identifiers exactly as Yuki holds them.
Up to 1.8.0 a value that looked like a number was returned as a number, so
the GL account `09000` came back as `9000`. Fixing that changes the JSON type
of a number of fields from number to string: they are listed under "Changed".

The tools that return a list now return it the same way for no rows, one row
and several rows: `count` and the rows under one name. Six of them returned
`count: 1` with Yuki's whole answer as the only row, six others passed Yuki's
answer on as `result`, and `get_start_balances` did not work at all. A caller
that reads the old place of the rows finds the new one under "Changed".

### Fixed

- **Codes and numbers that identify something keep their leading zeros.**
  Yuki sends every value as text, and the server returned whatever looked
  like a number as a number. The GL account `09000` came back from
  `get_gl_accounts` as `9000` and the account `01000` from
  `get_gl_account_scheme` as `1000`; a contact code `00123` became `123`, a
  phone number `0612345678` became `612345678` and a CoC number `01234567`
  became `1234567`. Yuki does not know the shortened value: `get_transactions`
  finds no bookings for account `9000`, and a contact written back with code
  `123` is not the contact with code `00123`. In Yuki's Dutch demo
  administration 134 of the 463 GL accounts start with a zero. These values
  now come back as the string Yuki sent.
- **Other values that only looked like a number are no longer changed.**
  `+31612345678` lost its plus sign, `1E5` became `100000`, `0x1A` became
  `26`, an invoice reference `2024.0040` became `2024.004`, a project called
  `2024.10` became `2024.1`, and a contact whose name is `true` got a boolean
  for a name. All of them now come back as sent.
- **`get_start_balances` works.** It called `GetStartBalanceByGLAccount`.
  Yuki's method is `GetStartBalanceByGlAccount`, with a lower-case l, so Yuki
  answered every call with "Server did not recognize the value of HTTP Header
  SOAPAction". The tool now returns `count` and `balances`, each balance with
  `accountID` (the GL account code), `startBalance` and `accountDescription`.
- **`get_start_balances` asks for the year you name.** The year went to Yuki
  as `yearID`; the method calls it `bookyear` and ignores any other name, so
  every year would have returned the same balances.
- **`dateOutstanding` reaches Yuki.** `get_sales_invoices` and
  `get_purchase_invoices` sent it as `DateOutstanding`; Yuki's name is
  `dateOutstanding` and it ignored the other one, so the date did not filter.
  `includeBankTransactions` is now sent with a date as well.
- **`get_transaction_details` names the administration.** It sent `adminID`
  where Yuki expects `administrationID`.
- **`count` is the number of rows, and the rows are the list.**
  `get_gl_accounts`, `get_gl_accounts_fiscal`, `get_gl_account_scheme`,
  `get_sales_invoices`, `get_purchase_invoices` and `get_transactions` looked
  for the rows under element names that Yuki does not use. They found none and
  returned Yuki's whole answer as a single row: `count: 1`, with the real rows
  one or two levels deeper. They now return the rows themselves.
- **No rows is `count: 0` and an empty list.** `search_relations`,
  `get_gl_accounts`, `get_gl_accounts_fiscal`, `get_sales_invoices`,
  `get_purchase_invoices` and `get_transactions` returned `count: 1` and a row
  such as `{ "Contacts": "" }` when Yuki had nothing. A search without a match
  looked like one relation, and so did `get_transactions` for an account
  without bookings and `get_gl_accounts` for a date before the first booking.
- **`get_missing_invoices` no longer counts an empty answer as an item.**
  With nothing outstanding it reported `totalItems: 1` and
  `typesSeen: { "(empty)": 1 }`. It now reports `0` and `{}`.
- **One row is a list of one.** `get_transactions` returned a single booking
  as an object and several bookings as a list. `get_document_folders` did the
  same with a single folder.
- **A single value is no longer a list of one.** The name of the contact on an
  outstanding item, on a booking and in an invoice result (`Contact`) came
  back as `["Fictieve klant USA"]`, and so did `creditorName` in
  `get_missing_invoices`. The folder of a document in `search_documents` and
  `get_document` (`Folder`) was a list holding the one folder. The parser took
  every `<Contact>` and `<Folder>` for a row of a list, because the rows of
  `search_relations` are called `<Contact>` too.
- **The `ContactID` of an outstanding item is given once.** Yuki sends that
  element twice in every item, with the same value, so it came back as a list
  of two. Two different values would stay a list. This holds for `get_sales_invoices`, `get_purchase_invoices` and
  `get_transaction_details`, and for `creditorId` in `get_missing_invoices`.
- **`upsert_contact` sends Yuki's contact document.** The request is now a
  single `Contact` in the namespace `…:contact`, with the elements of
  `Contact.xsd` in schema order. Before, it sent a `Contacts` list in another
  namespace with the field names of an invoice contact, which Yuki's schema
  does not know.
- **`upsert_contact` reports Yuki's real result.** Yuki confirms a saved
  contact with a sentence that names its ID. The tool returns that ID as
  `contactId` and reports `status: "unknown"` for an answer it does not
  recognise, in which case the contact should be looked up before it is sent
  again. A contact that Yuki refuses comes back as an error: an unknown
  `contactId`, for example, is answered with "TRMContacts are not found", and
  nothing is saved.
- **`process_purchase_invoice` passes Yuki's schema validation.** The
  elements of the supplier and of each invoice line are written in the order
  of `PurchaseInvoices.xsd`. `paymentMethod` takes the nine values of that
  schema and defaults to `ElectronicTransfer`; the old default `Transfer`
  does not exist in it. The original document is sent, as the schema
  requires. Amounts and percentages are written with two decimals and dates
  are checked, because the schema restricts both.
- **`process_purchase_invoice` sends `addressLine2` and `phone` of the
  supplier.** Both were accepted and silently dropped.
- **`process_purchase_invoice` reports Yuki's real result.** Like
  `process_sales_invoice`, it reads Yuki's own counters: the response carries
  a `status` of `succeeded`, `failed`, `skipped` or `unknown`. On the last
  two, check in Yuki before sending the invoice again.
- **A request that Yuki does not answer counts as `unknown`** in both tools,
  not as a plain failure: after a timeout the contact or invoice may exist.
- **The VAT types in the description of `lineVatType` were wrong.** The
  description said "1=None, 2=21% NL, 3=9% NL, 4=0% NL, 5=EU" and the tool
  defaulted to 2. In a Dutch administration type 2 is the low rate of sales
  invoices and type 11 is input tax. The description now lists the types a
  standard Dutch administration has for purchases, and points to
  Settings > VAT rates.

### Added

- **Client-ID and Secret for the Purchase web service.** Yuki's Purchase web
  service needs an API client next to the API key. Set `YUKI_CLIENT_ID` and
  `YUKI_CLIENT_SECRET`, or `clientId` and `clientSecret` on an entry in the
  keys file, and `process_purchase_invoice` opens its session with
  `AuthenticateClient`. Both are optional, are never tool arguments and are
  never returned by a tool. Without them the tool tries the ordinary session
  and adds a `hint` when Yuki refuses the request or gives no verdict. Half
  a pair is reported as a warning, at startup and by `reload_keys`, and is
  not used; the rest of the keys file loads as usual. `reload_keys` treats a
  changed client like a changed key.
- `upsert_contact`: `contactId` to update exactly one known contact, a
  separate postal address (`mailAddressLine1`, `mailAddressLine2`,
  `mailZipcode`, `mailCity`) and, for a person, work details
  (`workAddressLine1`, `workAddressLine2`, `workZipcode`, `workCity`,
  `workCountryCode`, `workPhone`, `workMobile`, `workEmailAddress`).
- `process_purchase_invoice`: `lineVatDescription` on invoice lines, which
  Yuki uses together with the VAT type and percentage to find the VAT code.

### Changed

- **A field that holds a code, a registration number, a reference, a name, a
  description, a phone number, an address line or a bank account is always a
  string,** also when its value has digits only. That is the fix for the
  leading zeros, and it changes the JSON type of these fields from number to
  string:
  - GL account codes, which have digits only and so always change: `@_Code`
    in `get_gl_accounts` and `get_gl_accounts_fiscal`, `code` in
    `get_gl_account_scheme`, `GLAccountCode` in `get_transactions`,
    `glAccountCode` in `get_gl_transactions_detailed`, and the `@_ID` of a
    cost category in `get_cost_categories`.
  - `CoCNumber` and `IncomeTaxNumber`, wherever a contact is returned.
  - When their value looks like a number, such as a reference `20240042` or
    a postal code `1000`: `Code`, `ContactCode`, `contactCode`,
    `projectCode`, the `@_Code` of a project in `get_transactions`,
    `Reference`, `documentReference`, `VATNumber`, `Postcode`,
    `MailPostcode`, `contactZipcode`, `PhoneHome`, `PhoneWork`, `MobileHome`,
    `MobileWork`, `IBAN`, `BIC`, the name fields (`Name`, `FirstName`,
    `LastName`, `fullName`, `Contact`, `ContactName`, `FileName`), `Subject`,
    the description fields, the address lines, and the names of a project,
    a company, an archive folder and its tab (`project`, `company`,
    `Folder`, `Tab`, `documentFolder`, `documentFolderTab`) and `Tags`. The
    same goes for `reference`, `description` and `creditorName` in
    `get_missing_invoices`, and for `Reference`, `Subject` and `Contact` in
    the `result` of `process_sales_invoice` and `process_purchase_invoice`.

  The server knows such a field by its name: the name ends in `Code`,
  `Number`, `Reference`, `Name`, `Subject` or `Account`, or contains
  `Description`, `Phone`, `Mobile` or `AddressLine`. `accountID` (the GL
  account of an opening balance), `Contact`, `Project`, `Company`, `Folder`,
  `Tab`, `FolderTab`, `DocumentFolder`, `DocumentFolderTab`, `Tag`, `Tags`,
  `IBAN`, `BIC` and the base64 content of a document are text as well.

- **In every other field a whole number is a number, and a number with a
  fraction only where the field holds an amount, a balance, a percentage or
  a rate.** Amounts, percentages, counts, file sizes and Yuki's own numeric
  IDs (`HID`, `hID`, `contactHID`, `periodId` and the IDs of folders, tabs
  and document types) are numbers as before, and `true` and `false` are
  booleans as before. A value with a leading zero, a plus sign, an exponent,
  a hexadecimal prefix or more than 15 digits is now the string Yuki sent.
  So is a number with a fraction in any other field, where `2024.10` may be
  a label and would lose its last zero as a number. The server knows an
  amount, balance, percentage or rate by the name of the field: it contains
  `Amount`, `Balance`, `Percentage`, `Revenue` or `Budget`, or ends in
  `Rate`. That covers every field that Yuki's WSDLs type as a decimal, and
  every field with a fraction in the answers of the demo administration.
- **Code that calls `YukiClient.callSoap` from this package gets the same
  values.** Data that was stored with an earlier version holds the shortened
  codes: a GL account saved as `9000` is `09000` in Yuki and in this version,
  so a table keyed on the code gets a second row for it until the old one is
  removed. A test on how a code starts sees `08000` where it saw `8000`.
- **The rows of twelve tools are in another place.** Every tool that returns
  a list now returns `count` and the rows under one name.

  | Tool                                        | The rows were                                                                                          | The rows are        |
  | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------- |
  | `get_gl_accounts`, `get_gl_accounts_fiscal` | `accounts[0].GLAccountBalance.GLAccount[i]`                                                            | `accounts[i]`       |
  | `get_gl_account_scheme`                     | `accounts[0].GlAccount[i]`                                                                             | `accounts[i]`       |
  | `get_sales_invoices`                        | `invoices[0].OutstandingDebtorItems.Item[i]`                                                           | `invoices[i]`       |
  | `get_purchase_invoices`                     | `invoices[0].OutstandingCreditorItems.Item[i]`                                                         | `invoices[i]`       |
  | `get_transactions`                          | `transactions[0].GLAccountTransactions.GLAccountTransaction[i]`, or without `[i]` for a single booking | `transactions[i]`   |
  | `get_transaction_details`                   | `result.OutstandingItems.Item[i]`                                                                      | `items[i]`          |
  | `get_document`                              | `result.Documents.Document[0]`                                                                         | `documents[0]`      |
  | `get_document_folders`                      | `result.DocumentFolders.DocumentFolder[i]`, or without `[i]` for a single folder                       | `folders[i]`        |
  | `get_cost_categories`                       | `result.CostCategories.CostCategory[i]`                                                                | `costCategories[i]` |
  | `get_workflow`                              | `result.Workflow.Document[i]`                                                                          | `documents[i]`      |
  | `get_outstanding_questions`                 | inside `result.OutstandingQuestions`                                                                   | `questions[i]`      |

  `count` was `1` in the first six tools and absent in the last six. It is now
  the number of rows. The fields of a row are the same as before. Where Yuki
  had nothing, the last six returned an empty string in the place of Yuki's
  element (`result.Workflow` was `""`); they now return `count: 0` and an
  empty list.

- **`get_workflow` and `get_outstanding_questions` pass on an answer they do
  not know.** Their rows were not seen in a real answer, see "Notes". They
  take the one kind of element inside Yuki's `<Workflow>` and
  `<OutstandingQuestions>` as the rows. An answer of another form comes back
  as `result` with a `note`, without `count`.
- **Fields that were a list and are now the value itself.** Drop the `[0]`:
  - `Contact` on a row of `get_sales_invoices`, `get_purchase_invoices`,
    `get_transactions` and `get_transaction_details`, and on the invoice in
    the `result` of `process_sales_invoice` and `process_purchase_invoice`;
  - `creditorName` and `creditorId` in `get_missing_invoices`;
  - `ContactID` on a row of `get_sales_invoices`, `get_purchase_invoices` and
    `get_transaction_details`;
  - `Folder` on a document of `search_documents` and `get_document`:
    `Folder[0]["#text"]` is now `Folder["#text"]`.
- **An answer without the element a tool expects is an error.** A tool that
  returns `count` and a list reports "Unexpected answer from Yuki" and names
  the elements it found, where it used to return the answer as one row. An
  answer that is only text is quoted in that error.
- **The tool descriptions state the form of the result**, and no longer
  promise fields that Yuki does not send: `get_gl_accounts` returns the
  accounts that were booked on and not the whole chart,
  `get_period_table` returns one record for the year.
- **For code that calls `YukiClient.callSoap`:** a row tag is a list only when
  the element has child elements. So `Contact` on an outstanding item or a
  booking and `Folder` on a document are the value itself, where they were a
  list of one. A response without a
  result element (`<…Response />`) gives an empty string, where it gave the
  whole body of the answer. Nothing else changes in what `callSoap` returns:
  the new place of the rows and the single `ContactID` are the work of the
  tools.
- **`upsert_contact`: `contactType` is required and is `Person` or
  `Company`.** Yuki's contact schema knows no other types, so `Debtor`,
  `Creditor` and `Both` are gone, as they are from the invoice tools since
  1.8.0. There is no default: the type is always sent and is part of how
  Yuki matches an existing contact.
- **`upsert_contact`: `bankAccount`, `bic` and `website` are removed.**
  Yuki's contact schema has no element for them. A bank account can still be
  given with the supplier on a purchase invoice.
- **`upsert_contact`: `countryCode` no longer defaults to `NL`.** A default
  would overwrite the country of an existing contact on every update. Fields
  that are left out keep their value in Yuki.
- **`upsert_contact`: address and phone number go to the elements Yuki shows
  for a contact,** for a company and a person alike (`AddressLine_1`,
  `PostCode`, `City`, `Country`, `PhoneHome`, `MobileHome`). The e-mail
  address goes to `EmailWork` for a company and to `EmailHome` for a person.
  Yuki's schema documentation says a company takes its address and phone
  number in the `Work…` elements, but Yuki then stores them without ever
  returning them, so the tool offers those for a person only.
- **`upsert_contact` only writes with the key of the administration it is
  given.** A contact is saved in the domain of the API key that is used, and
  Yuki cannot check that against an administration. With a keys file and a
  server-wide `YUKI_API_KEY`, the read tools serve an `administrationId`
  without an entry in the keys file with the server-wide key, and say so in a
  warning. A write could then put the contact in another domain, so
  `upsert_contact` refuses instead. The default administration
  (`YUKI_DOMAIN_ID`) may still use the server-wide key.
- **`process_purchase_invoice`: `reference`, `documentFileName` and
  `documentBase64` are required.** Yuki's schema calls all three mandatory.
- **`process_purchase_invoice`: the supplier's `countryCode` no longer
  defaults to `NL`.** For a supplier that Yuki finds by its contact code,
  Yuki overwrites the address with what is sent, so the default could turn a
  foreign supplier Dutch. Give the country for a supplier Yuki has to create.
  `process_sales_invoice` keeps its default for now.
- **`process_purchase_invoice`: `lineVatType` is required and has no
  default.** See "Fixed".
- **`process_purchase_invoice`: `vatDeductibilityPercentage` no longer
  defaults to 100** and takes a whole percentage. Left out, Yuki applies the
  default of the GL account; the old default overruled it on every line.
- The tool descriptions state Yuki's matching rules: which contact
  `upsert_contact` updates, and how a purchase invoice finds its supplier.
- **Dependencies raised to versions without known `npm audit` advisories**
  (was 14 packages with an advisory, now 1):
  - `@modelcontextprotocol/sdk` `^1.29.0` → `^1.32.2`
  - `axios` `^1.16.1` → `^1.21.1`
  - `fast-xml-parser` `^5.8.0` → `^5.12.1`

  The one left is `zod`: its advisory (memory use when validating oversized
  collections) is only fixed in zod 4, a major upgrade that is not part of
  this release. The server validates what a local MCP client sends over
  stdio.

### Notes

- **The returned values were compared with 1.8.0 on a demo administration,
  read-only.** In the 41 answers that Yuki gave there (28 read methods and
  one fault), 532 of the 5,440 values differ from 1.8.0: all of them a GL
  account code or a CoC number that is now a string, and 139 of them had
  lost a leading zero. Amounts, percentages, IDs and booleans are unchanged.
  With the built server `get_gl_accounts` returns `09000`, and
  `get_transactions` finds the bookings of that account; for `9000`, as
  1.8.0 returned it, Yuki finds none. Not seen from Yuki: an answer of
  `get_workflow` or `get_outstanding_questions` with items in it, because
  the demo has none; a project, a tag or a contact with an income tax
  number; and a Belgian administration. For those the same rules apply, but
  no real answer was checked.
- **The list forms were checked for no, one and several rows.** Every read
  tool was run on answers of the demo administration cut down to one row and
  extended to three, and on Yuki's own empty answers where the demo gives
  one: a search without a match, an account without bookings, a date before
  the first booking, an empty folder, an unknown reference and an unknown
  document ID. Not seen: `get_outstanding_questions` with a question in it
  (the name of its rows is unknown), `get_workflow` with a document in it (its
  form is known from a program that reads it, not from the demo), an
  administration key without
  administrations, and a response without a result element. Yuki sends an
  empty result element for an empty list (`<GetTransactionDetailsResult />`);
  a response without one is read as no rows as well.
- **`upsert_contact` was tried on a demo administration, for a company.**
  Creating a contact, updating it by `contactId` and passing a `contactId`
  that does not exist behave as described above. A person, and matching an
  existing contact on `contactCode` or on its name, follow Yuki's schema and
  documentation but were not run. The tool is no longer marked as a known
  limitation in its description.
- **`process_purchase_invoice` is not verified against Yuki.** That needs a
  Client-ID and Secret, which Yuki issues on request. Verified offline: the
  document validates against `PurchaseInvoices.xsd` and the SOAP envelope is
  well-formed. Verified against Yuki: `AuthenticateClient` is reachable with
  the parameters this server sends, and Yuki refuses an unknown client with
  "Invalid client secret supplied". Not verified: a session with a real
  client, and an invoice. The tool stays listed under "Known limitations" in
  the README and says so in its description.

## [1.8.0] - 2026-11-27

The write tools reach Yuki for the first time, servers with several
administrations read the right one, and the documentation follows the rename
of Yuki to Nmbrs Accounting. Read the notes at the end before upgrading an
agent that is allowed to write. Thanks to
[@EnoxCode](https://github.com/EnoxCode) for the sales invoice fix
([#3](https://github.com/CodeMill-Solutions/yuki-mcp/pull/3)) and to
[@jvlieshout](https://github.com/jvlieshout) for tracking down the
administration bug
([#2](https://github.com/CodeMill-Solutions/yuki-mcp/issues/2)).

### Fixed

- **Write tools no longer embed an XML declaration inside the SOAP body.** It
  made the envelope invalid XML. This affected `process_sales_invoice`,
  `process_purchase_invoice`, `process_journal` and `upsert_contact`.
- **`process_sales_invoice` follows Yuki's documented XML layout:** element
  order, a `Description` and nil `Category` on each product, and a numeric
  `VATType`.
- **All four named VAT types of `process_sales_invoice` are mapped.**
  `NL_Normal`, `NL_Reduced`, `NL_Zero` and `NL_None` become Yuki's VAT types
  1, 2, 4 and 0. `vatPercentage` now defaults to the Dutch rate that goes
  with the type (21, 9, 0 and 0) instead of always 21, because Yuki cancels
  an invoice whose type and percentage do not form an existing VAT code.
  Other VAT types, such as reverse charge, can be passed as their numeric
  Yuki code together with an explicit `vatPercentage`. An unknown `vatType`
  is rejected before a request is spent on it.
- **`ContactType` is sent only when the caller sets it**, as `Person` or
  `Company`. When a contact is matched by its contact code, Yuki overwrites
  the existing contact with the values in the XML, so a default could turn a
  person into a company. The values `Debtor`, `Creditor` and `Both` are gone
  from `contactType` of both invoice tools: Yuki's schemas never accepted
  them.
- **`process_sales_invoice` reports Yuki's real result.** Yuki answers HTTP 200
  for rejected invoices, so `success` now comes from Yuki's own counters. The
  response carries a `status` of `succeeded`, `failed`, `skipped` or
  `unknown`; on the last two, check in Yuki before sending the invoice again.
- **`process_journal` follows Yuki's journal schema.** Within an entry the
  contact now comes before the date, and `contactName` and `contactCode` are
  both sent when given. Every entry carries the mandatory `Description`,
  which defaults to the subject. Before, only entries with a description and
  without a contact produced a valid document.
- **`list_documents`, `search_documents` and `download_document` no longer
  silently read the default administration.** These Archive methods act on
  the administration their API key belongs to, yet the tools always
  authenticated with the server-wide key, so a search for a document in
  another administration came back empty without an error. They now take an
  optional `administrationId` and open the session with the key of that
  administration; the result names the administration it came from. With a
  keys file loaded and neither `administrationId` nor `YUKI_DOMAIN_ID`, the
  tools return an error instead of guessing.
- **`get_administrations` and `get_administration_id` take an optional
  `administrationId`** to choose whose API key to use, so administrations
  spread over several keys can be looked up through the server. Without it
  they use `YUKI_API_KEY` as before, and the key of `YUKI_DOMAIN_ID` when no
  server-wide key is set. That last setup used to fail with "No API key
  configured".
- **`search_relations` works without a `domainId`.** The Contact web service
  takes Yuki's own domain ID, a different GUID from the administration ID.
  The tool sent `YUKI_DOMAIN_ID`, which holds the administration ID, and Yuki
  answered "Invalid domain ID". It now reads the domain from the session,
  once per session, unless a `domainId` is passed; it takes an optional
  `administrationId` to choose the API key, and its result names the domain
  it searched. `upsert_contact` resolves its domain the same way.
- **An empty folder or a search without matches now returns `count: 0`.**
  `list_documents` and `search_documents` reported one document: the empty
  result wrapper itself.

### Added

- `process=false` now works: `reference` is optional and must be omitted, and
  Yuki assigns the number and leaves the invoice under "To be sent".
- `productDescription` on invoice lines, so several lines can share one product.

### Changed

- **Documentation and package metadata now name Nmbrs Accounting.** Since
  1 September 2026 Yuki in the Netherlands continues as Nmbrs Accounting; in
  Belgium the product is still called Yuki. The README explains the rename
  and lists the product name and API host per region. The npm description
  now reads "MCP server for the Nmbrs Accounting (formerly Yuki) SOAP API"
  and the keywords `nmbrs` and `nmbrs-accounting` were added. The package
  name, the tool names, the `YUKI_*` variables and the API hosts are
  unchanged, so there is nothing to migrate.
- README and `.env.example` now point to Settings → Web services for the API
  key (was "Settings → API"), with a link to the support article.
- README lists CodeMill's other accounting MCP servers.
- Server version string in `src/index.ts` bumped to `1.8.0`.

### Notes

- **Two write tools start writing with this release.** In every version up
  to 1.7.1 the four write tools sent an XML declaration inside the SOAP body,
  and Yuki answers such a request with HTTP 400 before processing it. From
  this release `process_sales_invoice` and `process_journal` therefore write
  to the administration for the first time. `npx -y` picks up the new version
  at the next start, so review which tools your agents may call.
- **`upsert_contact` and `process_purchase_invoice` still do not work.** The
  first does not follow the document format of `UpdateContact`. The second
  does not pass Yuki's schema validation and needs a Client-ID and Secret
  for the Purchase web service. Both say so in their tool description; see
  "Known limitations" in the README.

## [1.7.1] - 2026-09-15

Hardening of the `reload_keys` tool. No new features.

### Security

- **`reload_keys` no longer accepts a `path` argument.** The tool always
  re-reads the keys file from the location configured for the server
  (`YUKI_API_KEYS_FILE` → `~/.yuki/api-keys.json` → `./api-keys.json`), the
  same resolution as at startup. Which file holds the keys is the operator's
  decision; the model can only trigger a reload. Previously any MCP client
  could point the tool at an arbitrary local file, which the server would
  read and — if it parsed as JSON — load as the active key map. A `path`
  argument sent by an older client is ignored; the `source` field in the
  response shows which file was read.
- **Generic error for an unparsable keys file.** A file that is not valid
  JSON is now reported as `API keys file at … is not valid JSON`. The
  previous message was V8's own `SyntaxError`, which quotes up to 20
  characters of the offending text. A file that parses but is not a JSON
  object (an array, string, number or `null`) is rejected as well, instead of
  being iterated as if it were a map.

### Changed

- Startup warning for an unreadable keys file now reads
  `could not load API keys file: <reason>` instead of printing
  `at (none)` followed by an `Error:` prefix and the path a second time.
- Server version string in `src/index.ts` bumped to `1.7.1`.
- Releases are now published through npm trusted publishing (GitHub Actions
  OIDC) with provenance attestations, instead of a long-lived npm token in
  CI. No change to the package itself.

### Notes

The server runs locally over stdio under the user's own account, so the
reported behaviour never crossed a privilege boundary: the same account could
read the file directly, and `upload_document_from_path` reads local files by
design. We treat this release as hardening rather than a vulnerability fix and
have not requested a CVE.

## [1.7.0] - 2026-09-03

Regions per administration, plus fixes and improvements prompted by feedback
from a user running the server against a Belgian administration via Claude
Desktop.

### Added

- **Per-administration region in the keys file.** A keys-file value may now
  be an object instead of a bare API key —
  `{ "<administrationId>": { "apiKey": "…", "region": "be" } }`, or
  `"baseUrl": "https://…/ws/"` for a custom host — so one server instance can
  serve Dutch and Belgian administrations side by side. Plain string entries
  keep using the server-wide `YUKI_REGION` / `YUKI_BASE_URL`, so existing
  files work unchanged. Sessions are bound to the host that issued them and
  data calls are routed by their session ID, so no tool signatures change.
  `reload_keys` treats a changed region like a changed key and
  re-authenticates. An unknown region in the file is reported instead of
  silently falling back to the default host, and the startup log counts the
  entries with an override.
- **`bin` entry (`yuki-mcp`)** plus a `#!/usr/bin/env node` shebang on the
  entry point, so MCP hosts can start the server with
  `npx -y @codemill-solutions/yuki-mcp` — the standard MCP install pattern —
  instead of a `node` command pointing at `dist/index.js`. Previously `npx`
  failed with `could not determine executable to run`, which hosts surface as
  a bare "Server disconnected". README quick start updated accordingly, with
  a note about desktop hosts not inheriting the shell `PATH`.
- **`get_missing_invoices` diagnostics** — the response now includes
  `totalItems` and `typesSeen` (a count per `<Type>` label in the raw
  OutstandingCreditorItems result), each item carries its `type`, and an
  optional `types` parameter overrides which labels are treated as unmatched
  bank payments. An unrecognised label is now visible instead of a silent
  `count: 0`.
- Startup log line reports the resolved API host, so a wrong `YUKI_REGION`
  is visible in the MCP host's logs.

### Fixed

- **`get_missing_invoices` returned `count: 0` on Belgian administrations.**
  The tool only matched the Dutch `<Type>` label `Afschriftregel`; Belgian
  administrations report `Banktransactie` and `Creditcardbetaling` for the
  same bank-side items. All three labels are now accepted (case-insensitive).
  `DEFAULT_MISSING_INVOICE_TYPES`, `readItemType()` and
  `isMissingInvoiceType()` are exported from `tools/accounting-info.ts` for
  testability.

### Changed

- **Region-neutral fault hint.** The hint appended to
  `Domain has no active database` faults read "If this administration is not
  Dutch…" even when the call had gone to the Belgian host. It now says
  "belongs to a different region", lists the other known regions, and points
  at the per-administration `region` option in the keys file.
- `@anthropic-ai/sdk` moved from `dependencies` to `devDependencies`. It is
  only used by `scripts/test-agent.ts` (`npm run agent`), which is not part
  of the published package, so installs are lighter.
- Server version string in `src/index.ts` bumped from `1.6.0` to `1.7.0`
  so the `McpServer` handshake reports the published package version.

## [1.6.0] - 2026-08-26

First release with an external contribution — thanks
[@jorisvanherp](https://github.com/jorisvanherp)
([#1](https://github.com/CodeMill-Solutions/yuki-mcp/pull/1)).

### Added

- **Configurable API region.** Yuki serves each region from its own API
  host, and an administration only exists on the host for its own region —
  so Belgian administrations previously authenticated fine against the
  hardcoded Dutch host but failed on every data call with
  `SOAP Fault: Domain has no active database`. Two new optional env vars,
  both defaulting to the previous behaviour:
  - `YUKI_REGION` — `nl` (default) or `be`; selects a known regional host.
  - `YUKI_BASE_URL` — full API base URL; overrides `YUKI_REGION` entirely,
    as an escape hatch for hosts not listed.
- **Region hint on "no active database" faults.** The fault message now
  names the host that was called and the regions that could be tried
  instead, since Yuki returns the same opaque message for an unscoped API
  key and for a valid key pointed at the wrong regional host.
- **`resolveBaseUrl()` export** in `yuki-client.ts` with an injectable
  env, so URL resolution is unit-testable. Normalises `YUKI_REGION`
  (case/whitespace), appends a missing trailing slash to `YUKI_BASE_URL`,
  and fails fast at startup on an unknown region.
- README section **API region** documenting the fault and both variables;
  `YUKI_REGION` added to `.env.example` and the quick-start config block.

### Changed

- Server version string in `src/index.ts` bumped from `1.5.1` to `1.6.0`
  so the `McpServer` handshake reports the published package version.

### Notes

The region applies per server instance: a keys file mixing Dutch and
Belgian administrations still needs two instances. Per-administration
region in the keys file, plus a region-neutral wording of the fault hint,
are planned for a next release.

## [1.5.1] - 2026-05-25

### Added

- `license`, `author`, `keywords`, and `engines.node` (`>=20`) fields in
  `package.json` for better npm discoverability and to make the published
  package's runtime requirements explicit (consistent with the README's
  "Node.js 20+" prerequisite).
- README section **About CodeMill Solutions** introducing the maintainer
  and linking to the company website, LinkedIn, and GitHub organisation.
- Top-level **License** section in the README pointing at `LICENSE`.

### Changed

- Dependency housekeeping — bumped to the latest non-breaking versions
  and resolved all transitive `npm audit` advisories (was 6, now 0):
  - `@modelcontextprotocol/sdk` `^1.10.1` → `^1.29.0`
  - `axios` `^1.7.9` → `^1.16.1`
  - `dotenv` `^16.4.7` → `^16.6.1`
  - `fast-xml-parser` `^5.5.8` → `^5.8.0`
  - `zod` `^3.24.1` → `^3.25.76`
  - `@types/node` `^22.10.10` → `^22.19.19`
  - `prettier` `^3.8.1` → `^3.8.3`
  - `tsx` `^4.19.2` → `^4.22.3`
  - `typescript` `^5.7.3` → `^5.9.3`
- Server version string in `src/index.ts` bumped from `1.5.0` to `1.5.1`
  so the `McpServer` handshake reports the published package version.

## [1.5.0] - 2026-05-18

### Added

- **`reload_keys` tool** — re-read the `administrationId → apiKey` map from
  disk without restarting the MCP server. Sessions for keys that **changed**
  or were **removed** are evicted from the session cache automatically;
  sessions for unchanged keys stay warm. Returns a diff of `added`,
  `updated`, and `removed` IDs plus the resolved file path.
- **`loadApiKeysFile()` / `resolveApiKeysFilePath()` exports** in
  `yuki-client.ts` so the same file-resolution logic (env override →
  `~/.yuki/api-keys.json` → `./api-keys.json`) is used by both startup and
  the runtime reload tool.
- **`YukiClient.reloadApiKeys(next)` method** — mutates the in-memory key
  map in place (preserving the `Map` reference), invalidates only the
  sessions for changed/removed keys, and returns an `ApiKeyReloadDiff`.

### Changed

- `index.ts` now uses the shared `loadApiKeysFile()` helper at startup
  instead of reading and parsing the keys file inline. Pure refactor —
  behaviour and log output are unchanged.
- Tool count in the startup log line bumped from 30 → 31.

### Notes

Intended companion flow: after an external `create_api_key` operation (for
example from a sibling MCP server that drives the Yuki Integraties UI) has
written a new key to `~/.yuki/api-keys.json`, call `reload_keys` to make
that key immediately usable for SOAP tools — no MCP restart required.

## [1.4.0] - 2026-05-11

### Added

- `get_missing_invoices` tool to retrieve bank payments without a matching
  purchase invoice.

## [1.3.0] - 2026-03-31

### Added

- Multi-administration support via per-admin API key mapping.
- Keys-file loading at startup (`~/.yuki/api-keys.json` by default,
  overridable via `YUKI_API_KEYS_FILE`).
- Per-key session caching in `YukiClient` so that switching admins inside a
  single process does not re-authenticate against unchanged keys.

## [1.2.0] - 2026-03-27

### Added

- Tools: `get_gl_accounts_fiscal`, `get_net_revenue`, `list_documents`,
  `search_documents`, `get_document`, `download_document`,
  `get_cost_categories`, `get_administration_id`.

## [1.1.0] - 2026-03-23

### Added

- Backoffice tools: `get_workflow`, `get_outstanding_questions`.

## [1.0.0] - initial release

Initial public release of `@codemill-solutions/yuki-mcp`: an MCP server
wrapping the Yuki accounting SOAP API.
