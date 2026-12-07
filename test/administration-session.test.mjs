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

function setup(t, respond) {
  const calls = [];
  t.mock.method(axios, 'post', async (url, body, config) => {
    const method = config.headers.SOAPAction.split('/').pop().replace('"', '');
    const session = body.match(/<sessionID>([^<]*)<\/sessionID>/)?.[1];
    calls.push({ method, session, url });
    const answer = respond({ method, session, url, body });
    if (answer.fault) {
      const data = envelope(`<Fault><faultstring>${answer.fault}</faultstring></Fault>`);
      if (answer.status === 500)
        throw new AxiosError('HTTP 500', undefined, undefined, undefined, { data, status: 500 });
      return { data };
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
    assert.equal(await client.getSessionID(), 'default-session');
    assert.deepEqual(
      calls.map((c) => c.method),
      ['Authenticate', 'Authenticate', method, 'Authenticate', method, method],
    );
    assert.ok(calls.slice(1).every((c) => c.url === be + 'Accounting.asmx'));
  });
}

test('repeated expiry stops after one retry and leaves the next lookup able to authenticate', async (t) => {
  let authentications = 0;
  const { calls, handlers } = setup(t, ({ method }) =>
    method === 'Authenticate' ? { value: `session-${++authentications}` } : { fault: 'Session has expired' },
  );
  assert.equal((await handlers.get_administrations({})).isError, true);
  assert.deepEqual(
    calls.map((c) => c.method),
    ['Authenticate', 'Administrations', 'Authenticate', 'Administrations'],
  );
  await handlers.get_administrations({});
  assert.equal(calls[4].method, 'Authenticate');
});

test('other SOAP faults propagate without discarding the cached session', async (t) => {
  const { client, calls, handlers } = setup(t, ({ method }) =>
    method === 'Authenticate' ? { value: 'valid-session' } : { fault: 'Permission denied', status: 500 },
  );
  const result = await handlers.get_administrations({});
  assert.equal(JSON.parse(result.content[0].text).error, 'SOAP Fault: Permission denied');
  assert.equal(await client.getSessionID(), 'valid-session');
  assert.equal(calls.length, 2);
});
