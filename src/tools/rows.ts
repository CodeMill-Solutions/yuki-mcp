/**
 * The rows of a list in a parsed Yuki answer, always as a list.
 *
 * Yuki sends a list in one of two forms:
 *   - the services whose answers have no schema (Accounting, Archive, Contact, Backoffice) put the
 *     rows in one wrapper element, <Contacts><Contact>…</Contact></Contacts>, and send the wrapper
 *     empty when there is nothing: <Contacts />;
 *   - AccountingInfo puts the rows directly in the result, <GetGLAccountSchemeResult><GlAccount>…,
 *     and sends the result empty when there is nothing. Leave `wrapper` out for this form.
 *
 * The parser gives '' for an empty element, an object for one row (a list of one for a tag in
 * ALWAYS_ARRAY_TAGS) and a list for several. An answer without a place for the rows is an error
 * and not a list of one, so that a wrong element name shows up instead of counting as a row.
 */
export function rowsOf(result: unknown, rowTag: string, wrapper?: string): unknown[] {
  if (isEmpty(result)) return [];
  if (!isRecord(result)) throw unexpected(`expected <${wrapper ?? rowTag}>`, result);

  let container = result;
  if (wrapper !== undefined) {
    if (!(wrapper in result)) throw unexpected(`no <${wrapper}> element`, result);
    const inner = result[wrapper];
    if (isEmpty(inner)) return [];
    if (!isRecord(inner)) throw unexpected(`<${wrapper}> holds no rows`, inner);
    container = inner;
  }

  const rows = container[rowTag];
  if (rows === undefined) throw unexpected(`no <${rowTag}> rows${wrapper ? ` in <${wrapper}>` : ''}`, container);
  return Array.isArray(rows) ? rows : [rows];
}

/**
 * The rows of an outstanding-items answer (<OutstandingDebtorItems>, <OutstandingCreditorItems> or
 * <OutstandingItems>), each item with its ContactID once.
 *
 * Yuki sends <ContactID> twice in every outstanding item, with the same value, so the parser makes
 * a list of it. An item has one contact: the one ID is put in place of the list.
 */
export function outstandingItems(result: unknown, wrapper: string): unknown[] {
  const items = rowsOf(result, 'Item', wrapper);
  for (const item of items) {
    if (!isRecord(item)) continue;
    const id = item['ContactID'];
    if (Array.isArray(id) && id.length > 0 && id.every((value) => value === id[0])) item['ContactID'] = id[0];
  }
  return items;
}

/**
 * The rows of a list whose row element has not been seen in a real answer: the one kind of element
 * inside the wrapper, whatever its name. Returns undefined when the answer has another form (no
 * such wrapper, or more than one kind of element in it), so that the caller can pass the answer on
 * instead of guessing which elements are the rows.
 */
export function rowsOfOneKind(result: unknown, wrapper: string): unknown[] | undefined {
  if (isEmpty(result)) return [];
  if (!isRecord(result) || !(wrapper in result)) return undefined;

  const inner = result[wrapper];
  if (isEmpty(inner)) return [];
  if (!isRecord(inner)) return undefined;

  const kinds = Object.keys(inner).filter((key) => !key.startsWith('@_') && key !== '#text');
  if (kinds.length === 0) return [];
  if (kinds.length > 1) return undefined;
  const found = inner[kinds[0]];
  const rows = Array.isArray(found) ? found : [found];
  // A row is a record. A lone text or number is something else, such as a message or a counter.
  return rows.every(isRecord) ? rows : undefined;
}

function isEmpty(value: unknown): boolean {
  return value === '' || value === null || value === undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Names the elements that were found, never the data in them. An answer that is only text is
 * quoted: that is a message from Yuki, and the caller should see it.
 */
function unexpected(problem: string, found: unknown): Error {
  let what = `a ${typeof found}`;
  if (isRecord(found)) what = Object.keys(found).join(', ') || 'an empty element';
  else if (typeof found === 'string') what = `the text ${JSON.stringify(found.slice(0, 200))}`;
  return new Error(`Unexpected answer from Yuki: ${problem} (found: ${what}).`);
}
