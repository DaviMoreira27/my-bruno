const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

jest.mock('electron', () => {
  const mockUserData = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'bruno-attention-'));
  return {
    ipcMain: { handle: jest.fn(), on: jest.fn(), emit: jest.fn() },
    app: { getPath: () => mockUserData, getVersion: () => '1.0.0', on: jest.fn() },
    dialog: {},
    BrowserWindow: { getAllWindows: () => [] }
  };
});

jest.mock('../../src/services/request-logs', () => ({
  requestLogs: new Proxy({}, { get: () => async () => false })
}));

const { app, ipcMain } = require('electron');
const registerNetworkIpc = require('../../src/ipc/network');
const { registerAttentionModeIpc } = require('../../src/ipc/attention-mode');
const CollectionSecurityStore = require('../../src/store/collection-security');
const { persistOauth2Credentials, getStoredOauth2Credentials } = require('../../src/utils/oauth2');

const NOT_CONFIRMED = /was not confirmed/;

describe('requests under attention mode', () => {
  let server;
  let baseUrl;
  let handlers;
  let received;
  let questions;
  let events;
  // Decides, per question, whether the user types the word
  let decide;
  let collection;

  const mainWindow = {
    isDestroyed: () => false,
    webContents: {
      on: jest.fn(),
      send: (channel, payload) => {
        events.push([channel, payload]);
        if (channel !== 'main:attention-confirm') return;
        questions.push(payload);
        const confirmation = decide(payload);
        if (confirmation === 'wait') return;
        setImmediate(() => handlers.get('renderer:attention-response')({}, { id: payload.id, confirmation }));
      }
    }
  };

  const createItem = (name, request = {}) => ({
    uid: `uid-${name}`,
    name,
    type: 'http-request',
    pathname: path.join(collection.pathname, `${name}.bru`),
    request: {
      method: 'POST',
      url: `${baseUrl}/${name}`,
      headers: [],
      params: [],
      body: { mode: 'json', json: '{"n": 1}' },
      auth: { mode: 'none' },
      script: {},
      vars: {},
      assertions: [],
      tests: '',
      ...request
    }
  });
  const send = (item) => {
    collection.items = [...collection.items.filter(({ uid }) => uid !== item.uid), item];
    return handlers.get('send-http-request')({}, item, collection, undefined, {}, 'workspace');
  };
  const receivedUrls = () => received.map(({ url }) => url);

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      received.push({ url: req.url, headers: req.headers });
      res.setHeader('content-type', 'application/json');
      res.end('{"access_token":"new-token"}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    registerAttentionModeIpc(mainWindow);
    registerNetworkIpc(mainWindow);
    handlers = new Map(ipcMain.handle.mock.calls);
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(app.getPath(), { recursive: true, force: true });
  });

  beforeEach(() => {
    received = [];
    questions = [];
    events = [];
    decide = () => 'confirmar';

    const pathname = fs.mkdtempSync(path.join(app.getPath(), 'collection-'));
    fs.writeFileSync(path.join(pathname, 'bruno.json'), '{}');
    collection = {
      uid: path.basename(pathname),
      name: 'api',
      pathname,
      items: [],
      root: {},
      brunoConfig: { proxy: { disabled: true } },
      environments: [{ uid: 'env-prod', name: 'production', variables: [] }],
      activeEnvironmentUid: null,
      runtimeVariables: {},
      globalEnvironmentVariables: {}
    };
    new CollectionSecurityStore().setSecurityConfigForCollection(pathname, { attentionMode: true });
  });

  it('sends what was confirmed', async () => {
    const item = createItem('order', {
      headers: [{ name: 'x-trace', value: 'abc', enabled: true }],
      auth: { mode: 'bearer', bearer: { token: 'secret' } }
    });
    const response = await send(item);

    expect(response.status).toBe(200);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ method: 'POST', url: `${baseUrl}/order`, body: '{"n": 1}' });
    expect(questions[0].headers).toEqual(expect.arrayContaining([
      { name: 'x-trace', value: 'abc' },
      { name: 'Authorization', value: 'Bearer secret' }
    ]));
    expect(receivedUrls()).toEqual(['/order']);
  });

  it('sends nothing when refused', async () => {
    decide = () => null;
    const response = await send(createItem('order'));

    expect(response.error).toMatch(NOT_CONFIRMED);
    expect(received).toEqual([]);
  });

  it('asks because of the active environment while the collection switch is off', async () => {
    new CollectionSecurityStore().setSecurityConfigForCollection(collection.pathname, { attentionMode: false });
    fs.mkdirSync(path.join(collection.pathname, 'environments'));
    fs.writeFileSync(
      path.join(collection.pathname, 'environments', 'production.bru'),
      'vars {\n  ~__bruno_attention_mode: true\n}\n'
    );

    await send(createItem('order'));
    expect(questions).toHaveLength(0);

    collection.activeEnvironmentUid = 'env-prod';
    await send(createItem('order'));
    expect(questions).toEqual([expect.objectContaining({ environmentName: 'production' })]);
  });

  it('ends as cancelled, and takes the question back, when cancelled while waiting', async () => {
    decide = () => 'wait';
    const promise = send(createItem('order'));
    while (!questions.length) await new Promise(setImmediate);

    const { cancelTokenUid } = events.find(([, payload]) => payload?.type === 'request-queued')[1];
    await handlers.get('cancel-http-request')({}, cancelTokenUid);

    await expect(promise).resolves.toMatchObject({ isCancel: true });
    expect(events).toContainEqual(['main:attention-confirm-withdrawn', { id: questions[0].id }]);
    expect(received).toEqual([]);
  });

  it('notes the credentials that are only computed while sending', async () => {
    decide = () => null;
    await send(createItem('order', { auth: { mode: 'digest', digest: { username: 'u', password: 'p' } } }));

    expect(questions[0].authNote).toBe('Digest');
  });

  it.each(['safe', 'developer'])('asks for bru.sendRequest in %s mode', async (jsSandboxMode) => {
    collection.securityConfig = { jsSandboxMode };
    decide = ({ kind }) => (kind === 'script' ? null : 'confirmar');
    await send(createItem('order', {
      script: {
        req: `await bru.sendRequest({ url: '${baseUrl}/scripted', params: { q: 1 }, data: 'x', method: 'POST' }, (err) => bru.setVar('e', err.message));`
      }
    }));

    expect(questions[0]).toMatchObject({ kind: 'script', method: 'POST', url: `${baseUrl}/scripted?q=1`, body: 'x' });
    expect(receivedUrls()).toEqual(['/order']);
  });

  it('asks for axios used by a script in safe mode', async () => {
    decide = ({ kind }) => (kind === 'script' ? null : 'confirmar');
    await send(createItem('order', {
      script: { req: `await require('axios').post('${baseUrl}/scripted', { n: 1 }).catch(() => {});` }
    }));

    expect(questions.map(({ url }) => url)).toEqual([`${baseUrl}/scripted`, `${baseUrl}/order`]);
    expect(receivedUrls()).toEqual(['/order']);
  });

  it('asks for a request run with bru.runRequest', async () => {
    collection.items = [createItem('nested')];
    decide = ({ url }) => (url.endsWith('/nested') ? null : 'confirmar');
    await send(createItem('order', { script: { req: `await bru.runRequest('nested');` } }));

    expect(questions.map(({ url }) => url)).toEqual([`${baseUrl}/nested`, `${baseUrl}/order`]);
    expect(receivedUrls()).toEqual(['/order']);
  });

  describe('OAuth2', () => {
    const oauth2 = {
      grantType: 'client_credentials',
      clientId: 'id',
      clientSecret: 'secret',
      scope: '',
      credentialsPlacement: 'body',
      credentialsId: 'credentials',
      tokenPlacement: 'header',
      tokenHeaderPrefix: 'Bearer',
      autoFetchToken: true,
      autoRefreshToken: true
    };
    const itemWithOauth2 = () =>
      createItem('order', { auth: { mode: 'oauth2', oauth2: { ...oauth2, accessTokenUrl: `${baseUrl}/token` } } });

    it('asks for the token call and then for the request', async () => {
      await send(itemWithOauth2());

      expect(questions.map(({ kind, url }) => [kind, url])).toEqual([
        ['oauth2', `${baseUrl}/token`],
        ['http', `${baseUrl}/order`]
      ]);
      expect(questions[0].body).toContain('grant_type=client_credentials');
      expect(received[1].headers.authorization).toBe('Bearer new-token');
    });

    it('keeps the stored token and stops the request when a refresh is refused', async () => {
      const key = { collectionUid: collection.uid, url: `${baseUrl}/token`, credentialsId: 'credentials' };
      persistOauth2Credentials({ ...key, credentials: { access_token: 'old', refresh_token: 'r', expires_in: -10 } });
      decide = () => null;

      const response = await send(itemWithOauth2());

      expect(response.error).toMatch(NOT_CONFIRMED);
      expect(questions).toHaveLength(1);
      expect(received).toEqual([]);
      expect(getStoredOauth2Credentials(key)).toMatchObject({ refresh_token: 'r' });
    });
  });

  it('skips only the refused request in a collection run', async () => {
    collection.items = [createItem('a'), createItem('b'), createItem('c')];
    decide = ({ url }) => (url.endsWith('/b') ? null : 'confirmar');

    await handlers.get('renderer:run-collection-folder')({}, null, collection, undefined, {}, true, 0, {}, [], 'workspace');

    expect(questions).toHaveLength(3);
    expect(receivedUrls()).toEqual(['/a', '/c']);
    const skipped = events.filter(([, payload]) => payload?.type === 'runner-request-skipped');
    expect(skipped.map(([, { itemUid }]) => itemUid)).toEqual(['uid-b']);
  });

  it('asks for the GraphQL introspection query', async () => {
    decide = () => null;
    const item = createItem('graph', { body: { mode: 'graphql', graphql: {} } });
    collection.items = [item];

    await expect(handlers.get('fetch-gql-schema')({}, `${baseUrl}/graph`, undefined, item.request, collection))
      .rejects.toThrow(NOT_CONFIRMED);
    expect(questions[0].body).toContain('__schema');
    expect(received).toEqual([]);
  });
});
