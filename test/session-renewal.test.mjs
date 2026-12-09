// Runs against the build: `npm run build` first, or `npm test`, which does both.
// No request leaves the machine: axios.post is replaced by a simulated Yuki.
import assert from 'node:assert/strict';
import test from 'node:test';
import axios, { AxiosError } from 'axios';
import { YukiClient } from '../dist/yuki-client.js';
import { registerAdministrationTools, registerAdministrationLookupTools } from '../dist/tools/administrations.js';

const be = 'https://be.example/ws/';
const nl = 'https://nl.example/ws/';

function envelope(body) {
  return `<Envelope><Body>${body}</Body></Envelope>`;
}

/**
 * A YukiClient whose requests are answered by `respond({ method, session, url, body })`, which
 * returns `{ value }` for a result or `{ fault, status }` for a SOAP fault (status 500 as Yuki
 * sends it, or 200). `calls` lists the requests in the order they were made.
 */
function setup(t, respond, { client: apiClient } = {}) {
  const calls = [];
  t.mock.method(axios, 'post', async (url, body, config) => {
    const method = config.headers.SOAPAction.split('/').pop().replace('"', '');
    const session = body.match(/<sessionI[dD]>([^<]*)<\/sessionI[dD]>/)?.[1];
    calls.push({ method, session, url });
    const answer = await respond({ method, session, url, body });
    if (answer.fault) {
      const data = envelope(`<Fault><faultstring>${answer.fault}</faultstring></Fault>`);
      if (answer.status === 200) return { data };
      throw new AxiosError('HTTP 500', undefined, undefined, undefined, { data, status: 500 });
    }
    return {
      data: envelope(`<${method}Response><${method}Result>${answer.value}</${method}Result></${method}Response>`),
    };
  });
  const client = new YukiClient(
    'default-key',
    '',
    new Map([['belgian-admin', { apiKey: 'regional-key', baseUrl: be }]]),
    nl,
    apiClient,
  );
  const handlers = {};
  const server = {
    registerTool(name, _schema, handler) {
      handlers[name] = handler;
    },
  };
  registerAdministrationTools(server, client);
  registerAdministrationLookupTools(server, client);
  return { client, calls, handlers };
}

const methodsOf = (calls) => calls.map((c) => c.method);

/** A Yuki that numbers its sessions and refuses the ones in `expired`. */
function yukiWithExpiry(expired, fault = 'Session has expired') {
  let opened = 0;
  return ({ method, session }) => {
    if (method === 'Authenticate' || method === 'AuthenticateClient') return { value: `session-${++opened}` };
    if (expired.has(session)) return { fault };
    return { value: `answer for ${session}` };
  };
}

for (const [tool, method, status] of [
  ['get_administrations', 'Administrations', 500],
  ['get_administration_id', 'AdministrationID', 200],
]) {
  test(`${tool} replaces an expired regional session and reuses the replacement`, async (t) => {
    let authentications = 0;
    const { client, calls, handlers } = setup(t, ({ method, session, url, body }) => {
      if (url.startsWith(nl)) return { value: 'default-session' };
      if (method === 'Authenticate') {
        assert.match(body, /<accessKey>regional-key<\/accessKey>/);
        return { value: `session-${++authentications}` };
      }
      if (method === 'AdministrationID') assert.match(body, /<administrationName>Example<\/administrationName>/);
      if (session === 'session-1') return { fault: 'Session has expired', status };
      assert.equal(session, 'session-2');
      return {
        value:
          method === 'AdministrationID'
            ? 'example-id'
            : '<Administrations><Administration><Name>Example</Name></Administration></Administrations>',
      };
    });
    await client.getSessionID();
    await client.getSessionID('belgian-admin');
    for (let i = 0; i < 2; i++) {
      const response = await handlers[tool]({ administrationId: 'belgian-admin', administrationName: 'Example' });
      const result = JSON.parse(response.content[0].text);
      assert.equal(result.success, true);
      if (method === 'Administrations') assert.equal(result.administrations[0].Name, 'Example');
      else assert.equal(result.administrationId, 'example-id');
    }
    // The session of the other key is left alone, and the new one is opened on the regional host
    assert.equal(await client.getSessionID(), 'default-session');
    assert.deepEqual(methodsOf(calls), ['Authenticate', 'Authenticate', method, 'Authenticate', method, method]);
    assert.ok(calls.slice(1).every((c) => c.url === be + 'Accounting.asmx'));
  });
}

test('any call is repeated with a new session, also one that names it sessionId', async (t) => {
  const { client, calls } = setup(t, yukiWithExpiry(new Set(['session-1'])));
  const sessionId = await client.getSessionID();
  const result = await client.callSoap({
    service: 'Sales.asmx',
    method: 'ProcessSalesInvoices',
    params: { sessionId, administrationId: 'admin' },
  });
  assert.equal(result, 'answer for session-2');
  assert.deepEqual(methodsOf(calls), ['Authenticate', 'ProcessSalesInvoices', 'Authenticate', 'ProcessSalesInvoices']);
  assert.equal(await client.getSessionID(), 'session-2');
});

test('a caller that keeps passing the refused session is sent on to its replacement', async (t) => {
  const { client, calls } = setup(t, yukiWithExpiry(new Set(['session-1'])));
  const sessionID = await client.getSessionID();
  for (let i = 0; i < 3; i++) {
    const result = await client.callSoap({
      service: 'Accounting.asmx',
      method: 'GLAccountBalance',
      params: { sessionID },
    });
    assert.equal(result, 'answer for session-2');
  }
  assert.deepEqual(methodsOf(calls), [
    'Authenticate',
    'GLAccountBalance',
    'Authenticate',
    'GLAccountBalance',
    'GLAccountBalance',
    'GLAccountBalance',
  ]);
  assert.deepEqual(
    calls.filter((c) => c.method === 'GLAccountBalance').map((c) => c.session),
    ['session-1', 'session-2', 'session-2', 'session-2'],
  );
});

test('calls that find the same session refused at the same time share one new session', async (t) => {
  const { client, calls } = setup(t, yukiWithExpiry(new Set(['session-1'])));
  const sessionID = await client.getSessionID();
  const results = await Promise.all(
    [1, 2, 3].map(() =>
      client.callSoap({ service: 'Accounting.asmx', method: 'GLAccountBalance', params: { sessionID } }),
    ),
  );
  assert.deepEqual(results, Array(3).fill('answer for session-2'));
  assert.equal(calls.filter((c) => c.method === 'Authenticate').length, 2);
});

test('a session that Yuki no longer knows is replaced like an expired one', async (t) => {
  const { client, calls } = setup(t, yukiWithExpiry(new Set(['session-1']), 'Invalid session ID'));
  const sessionID = await client.getSessionID();
  const result = await client.callSoap({
    service: 'Accounting.asmx',
    method: 'Administrations',
    params: { sessionID },
  });
  assert.equal(result, 'answer for session-2');
  assert.equal(calls.length, 4);
});

test('a session opened with the API client is replaced with AuthenticateClient', async (t) => {
  const { client, calls } = setup(
    t,
    ({ method, session, body }) => {
      if (method === 'Authenticate') return { value: 'plain-session' };
      if (method === 'AuthenticateClient') {
        assert.match(body, /<clientID>client-id<\/clientID>\s*<clientSecret>secret<\/clientSecret>/);
        return { value: calls.filter((c) => c.method === 'AuthenticateClient').length === 1 ? 'client-1' : 'client-2' };
      }
      return session === 'client-1' ? { fault: 'Session has expired' } : { value: `answer for ${session}` };
    },
    { client: { clientId: 'client-id', clientSecret: 'secret' } },
  );
  const plain = await client.getSessionID();
  const sessionId = await client.getClientSessionID();
  const result = await client.callSoap({
    service: 'Purchase.asmx',
    method: 'ProcessPurchaseInvoices',
    params: { sessionId },
  });
  assert.equal(result, 'answer for client-2');
  assert.deepEqual(methodsOf(calls), [
    'Authenticate',
    'AuthenticateClient',
    'ProcessPurchaseInvoices',
    'AuthenticateClient',
    'ProcessPurchaseInvoices',
  ]);
  // The ordinary session of the same key is a different session and stays
  assert.equal(await client.getSessionID(), plain);
  assert.equal(await client.getClientSessionID(), 'client-2');
});

test('the Yuki domain of a session carries over to its replacement', async (t) => {
  const { client, calls } = setup(t, ({ method, session }) => {
    if (method === 'Authenticate') return { value: `session-${calls.filter((c) => c.method === method).length}` };
    if (method === 'GetCurrentDomain')
      return { value: '<Domains><Domain ID="domain-id"><Name>D</Name></Domain></Domains>' };
    return session === 'session-1' ? { fault: 'Session has expired' } : { value: 'ok' };
  });
  const sessionID = await client.getSessionID();
  assert.equal(await client.getDomainID(sessionID), 'domain-id');
  await client.callSoap({ service: 'Contact.asmx', method: 'SearchContacts', params: { sessionID } });
  assert.equal(await client.getDomainID(await client.getSessionID()), 'domain-id');
  assert.equal(calls.filter((c) => c.method === 'GetCurrentDomain').length, 1);
});

test('repeated expiry stops after one retry and leaves the next call able to authenticate', async (t) => {
  const { client, calls, handlers } = setup(t, yukiWithExpiry(new Set(['session-1', 'session-2'])));
  const first = await handlers.get_administrations({});
  assert.equal(first.isError, true);
  assert.equal(JSON.parse(first.content[0].text).error, 'SOAP Fault: Session has expired');
  assert.deepEqual(methodsOf(calls), ['Authenticate', 'Administrations', 'Authenticate', 'Administrations']);

  // The next call starts from the session that was opened last, and gets one retry of its own
  const sessionID = await client.getSessionID();
  assert.equal(sessionID, 'session-2');
  const second = await client.callSoap({
    service: 'Accounting.asmx',
    method: 'Administrations',
    params: { sessionID },
  });
  assert.equal(second, 'answer for session-3');
  assert.deepEqual(methodsOf(calls).slice(4), ['Administrations', 'Authenticate', 'Administrations']);
});

test('a failed renewal is reported and the next call authenticates again', async (t) => {
  let down = false;
  let opened = 0;
  const { client, calls } = setup(t, ({ method, session }) => {
    if (method === 'Authenticate') return down ? { fault: 'Service unavailable' } : { value: `session-${++opened}` };
    return session === 'session-1' ? { fault: 'Session has expired' } : { value: `answer for ${session}` };
  });
  const sessionID = await client.getSessionID();
  down = true;
  await assert.rejects(
    client.callSoap({ service: 'Accounting.asmx', method: 'Administrations', params: { sessionID } }),
    /SOAP Fault: Service unavailable/,
  );
  down = false;
  const result = await client.callSoap({
    service: 'Accounting.asmx',
    method: 'Administrations',
    params: { sessionID: await client.getSessionID() },
  });
  assert.equal(result, 'answer for session-2');
  assert.deepEqual(methodsOf(calls), [
    'Authenticate',
    'Administrations',
    'Authenticate',
    'Authenticate',
    'Administrations',
  ]);
});

test('other SOAP faults propagate without discarding the cached session', async (t) => {
  const { client, calls, handlers } = setup(t, ({ method }) =>
    method === 'Authenticate' ? { value: 'valid-session' } : { fault: 'Permission denied' },
  );
  const result = await handlers.get_administrations({});
  assert.equal(JSON.parse(result.content[0].text).error, 'SOAP Fault: Permission denied');
  assert.equal(await client.getSessionID(), 'valid-session');
  assert.equal(calls.length, 2);
});

test('a session this client did not open is not replaced', async (t) => {
  const { client, calls } = setup(t, () => ({ fault: 'Invalid session ID' }));
  await assert.rejects(
    client.callSoap({ service: 'Accounting.asmx', method: 'Administrations', params: { sessionID: 'foreign' } }),
    /SOAP Fault: Invalid session ID/,
  );
  assert.deepEqual(methodsOf(calls), ['Administrations']);
});

test('a session whose key was replaced by a keys-file reload is not renewed with the old key', async (t) => {
  const { client, calls } = setup(t, yukiWithExpiry(new Set(['session-1'])));
  const sessionID = await client.getSessionID('belgian-admin');
  client.reloadApiKeys(new Map([['belgian-admin', { apiKey: 'new-key', baseUrl: be }]]));
  await assert.rejects(
    client.callSoap({ service: 'Accounting.asmx', method: 'Administrations', params: { sessionID } }),
    /SOAP Fault: Session has expired/,
  );
  assert.deepEqual(methodsOf(calls), ['Authenticate', 'Administrations']);
});
