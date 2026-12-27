const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('../sqlite', () => ({
  getStatements: jest.fn(),
  getFiles: jest.fn(),
  transaction: jest.fn(),
  withSecureDelete: jest.fn((callback) => callback())
}));
jest.mock('../../store/preferences', () => ({ getPreferences: () => ({ response: { maxPreviewSizeMB: 1 } }) }));

const ITEM_PATH = path.join(os.tmpdir(), 'orders', 'get-order.bru');
const ENTRY = { workspaceUid: 'ws-1', collectionUid: 'col-1', itemUid: 'item-1', itemPath: ITEM_PATH, createdAt: 1000 };
const REQUEST = { method: 'POST', url: 'https://example.com/token', headers: { authorization: 'Bearer secret' } };

const responseWithBody = (body, extra = {}) => {
  const dataBuffer = Buffer.from(body);
  return {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    duration: 12,
    size: dataBuffer.length,
    dataBuffer: dataBuffer.toString('base64'),
    ...extra
  };
};

describe('request-logs service', () => {
  let database;
  let filesDir;
  let requestLogs;
  let withSecureDelete;

  const raw = () => database.db._db;
  const open = ({ requestUid = 'req-1', request = REQUEST, views = ['timeline', 'network'], itemType = 'http-request', ...entry } = {}) =>
    requestLogs.open({ requestUid, itemType, request, views, ...ENTRY, ...entry });
  const send = async (options) => {
    open(options);
    await requestLogs.storeRequest(options?.requestUid ?? 'req-1', options?.request ?? REQUEST);
  };
  const timelineUids = (itemUid = 'item-1', collectionUid = 'col-1') =>
    requestLogs.timeline.list({ collectionUid, itemUid, limit: 5000, offset: 0 }).map((row) => row.requestUid);
  const logUids = () => raw().prepare('SELECT request_uid FROM request_logs ORDER BY request_uid').all().map((row) => row.request_uid);
  const spilledFileNames = () => raw().prepare('SELECT file_name FROM files WHERE file_name IS NOT NULL ORDER BY file_name').all().map((row) => row.file_name);
  const fileCount = () => raw().prepare('SELECT COUNT(*) AS count FROM files').get().count;

  beforeEach(() => {
    jest.resetModules();
    const sqlite = require('../sqlite');
    const { createDatabase } = require('@usebruno/sqlite');
    filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bruno-request-logs-'));
    database = createDatabase(':memory:', { filesDir, inlineMaxBytes: 64 });
    sqlite.getStatements.mockReturnValue(database.statements);
    sqlite.getFiles.mockReturnValue(database.files);
    sqlite.transaction.mockImplementation((callback) => database.db._transaction(callback));
    ({ withSecureDelete } = sqlite);
    ({ requestLogs } = require('./index'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.error.mockRestore();
    database.db.close();
    fs.rmSync(filesDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  describe('opening a log', () => {
    it('stores the protocol of the item type', () => {
      open({ itemType: 'graphql-request' });

      expect(raw().prepare('SELECT protocol, request_method, request_url FROM request_logs').get()).toEqual({
        protocol: 'graphql',
        request_method: 'POST',
        request_url: 'https://example.com/token'
      });
    });

    it('opens a log only once and keeps its first request', async () => {
      await send();

      expect(open({ request: { method: 'GET', url: 'https://example.com/other' } })).toBe(false);
      expect((await requestLogs.read('req-1')).request).toEqual({ ...REQUEST, timestamp: ENTRY.createdAt });
    });

    it('lists the log in the views it is opened for', () => {
      open({ views: ['timeline'] });

      expect(requestLogs.timeline.list({ collectionUid: 'col-1', itemUid: 'item-1', limit: 10, offset: 0 })).toHaveLength(1);
      expect(requestLogs.network.list({ methods: ['POST'], limit: 10, offset: 0 })).toHaveLength(0);
    });

    it('records the iteration of a runner log', () => {
      open({ views: ['runner'], iterationIndex: 3 });

      expect(raw().prepare('SELECT iteration_index FROM runner_entries').get().iteration_index).toBe(3);
    });

    it('keeps only the uid, name and colour of each environment', async () => {
      const collectionEnvironment = {
        uid: 'env-1',
        name: 'Staging',
        color: '#f59e0b',
        extends: 'Base',
        variables: [{ name: 'token', value: 'collection-secret', secret: true }],
        inheritedVariables: [{ name: 'host', value: 'staging.example.com' }]
      };
      const globalEnvironment = { uid: 'genv-1', name: 'Shared', variables: [{ name: 'apiKey', value: 'global-secret' }] };

      await send({ collectionEnvironment, globalEnvironment });

      const row = raw().prepare('SELECT collection_environment, global_environment FROM request_logs').get();
      expect(JSON.parse(row.collection_environment)).toEqual({ uid: 'env-1', name: 'Staging', color: '#f59e0b' });
      expect(JSON.parse(row.global_environment)).toEqual({ uid: 'genv-1', name: 'Shared', color: null });
      expect(JSON.stringify(row)).not.toMatch(/secret|staging\.example\.com|Base/);

      const log = await requestLogs.read('req-1');
      expect(log.collectionEnvironment).toEqual({ uid: 'env-1', name: 'Staging', color: '#f59e0b' });
      expect(log.globalEnvironment).toEqual({ uid: 'genv-1', name: 'Shared', color: null });
    });

    it('stores no environment when none is active', async () => {
      await send();

      const log = await requestLogs.read('req-1');
      expect(log.collectionEnvironment).toBeNull();
      expect(log.globalEnvironment).toBeNull();
    });

    it.each([
      [{ itemType: 'folder' }, 'Cannot log a request of type "folder"'],
      [{ views: ['history'] }, 'Cannot list a request log in "history"']
    ])('rejects %p without storing anything', (options, message) => {
      expect(() => open(options)).toThrow(message);
      expect(logUids()).toEqual([]);
    });
  });

  describe('storing and reading a log', () => {
    it('stores each leg and reads the log back', async () => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody('{"token":"abc"}'));
      await requestLogs.storeResults('req-1', { tests: [{ status: 'pass' }] });
      await requestLogs.storeResults('req-1', { assertions: [{ status: 'fail' }] });

      const log = await requestLogs.read('req-1');

      expect(log.request).toEqual({ ...REQUEST, timestamp: ENTRY.createdAt });
      expect(log.response).toMatchObject({ status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, data: { token: 'abc' } });
      expect(log.tests).toEqual([{ status: 'pass' }]);
      expect(log.assertions).toEqual([{ status: 'fail' }]);
    });

    it('reads no request for a log whose request was not stored, and still reads its response', async () => {
      open();
      await requestLogs.storeResponse('req-1', responseWithBody('{"token":"abc"}'));

      const log = await requestLogs.read('req-1');

      expect(log.request).toBeNull();
      expect(log.response).toMatchObject({ status: 200, data: { token: 'abc' } });
    });

    it('reads a request stored without headers as one with an empty header set', async () => {
      const request = { method: 'GET', url: 'https://example.com/ping', headers: {} };
      await send({ request });

      expect((await requestLogs.read('req-1')).request).toEqual({ ...request, timestamp: ENTRY.createdAt });
    });

    it('stores the request headers and body, and the response metadata, headers and body as separate files', async () => {
      const request = { ...REQUEST, headers: { 'content-type': 'application/json' }, data: { a: 1 }, dataBuffer: Buffer.from('{"a":1}') };
      await send({ request });
      await requestLogs.storeResponse('req-1', responseWithBody('{"token":"abc"}'));

      const row = raw().prepare('SELECT * FROM request_logs').get();
      const fileColumns = Object.keys(row).filter((column) => column.endsWith('_file_id'));

      expect(fileColumns).toHaveLength(5);
      fileColumns.forEach((column) => expect(row[column]).toEqual(expect.any(Number)));
      expect(new Set(fileColumns.map((column) => row[column])).size).toBe(5);
    });

    it('rebuilds the request body from its bytes', async () => {
      const request = { ...REQUEST, headers: { 'content-type': 'application/json' }, data: { a: 1 }, dataBuffer: Buffer.from('{"a":1}') };
      await send({ request });

      expect((await requestLogs.read('req-1')).request).toEqual({
        ...request,
        dataBuffer: Buffer.from('{"a":1}').toString('base64'),
        timestamp: ENTRY.createdAt
      });
    });

    it('records the response summary on the row', async () => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody('{}'));

      expect(raw().prepare('SELECT response_status, response_status_text, response_size, round_trip_ms FROM request_logs').get()).toEqual({
        response_status: 200,
        response_status_text: 'OK',
        response_size: 2,
        round_trip_ms: 12
      });
    });

    it('labels a response that only carries an error', async () => {
      await send();
      await requestLogs.storeResponse('req-1', { error: 'connect ECONNREFUSED' });

      expect(raw().prepare('SELECT response_status_text FROM request_logs').get().response_status_text).toBe('Error');
    });

    it('keeps the JSON body unparsed when the request asked for it', async () => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody('{"id":12345678901234567890}'), { disableParsingResponseJson: true });

      expect((await requestLogs.read('req-1')).response.data).toBe('{"id":12345678901234567890}');
    });

    it('rebuilds a body that spilled to disk', async () => {
      const payload = { items: Array.from({ length: 20 }, (_, i) => ({ id: i })) };
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody(JSON.stringify(payload)));

      expect(fs.readdirSync(filesDir).length).toBeGreaterThan(0);
      expect((await requestLogs.read('req-1')).response.data).toEqual(payload);
    });

    it('decodes the body with the charset from the headers', async () => {
      const dataBuffer = Buffer.from('café', 'latin1');
      await send();
      await requestLogs.storeResponse('req-1', { status: 200, headers: { 'content-type': 'text/plain; charset=latin1' }, dataBuffer: dataBuffer.toString('base64') });

      const { response } = await requestLogs.read('req-1');

      expect(response.data).toBe('café');
      expect(response.dataBuffer).toBe(dataBuffer.toString('base64'));
    });

    it('rebuilds an empty body', async () => {
      await send();
      await requestLogs.storeResponse('req-1', { status: 204, statusText: 'No Content', headers: {}, data: '', dataBuffer: '' });

      expect((await requestLogs.read('req-1')).response).toEqual({ status: 204, statusText: 'No Content', headers: {}, data: '', dataBuffer: '' });
    });

    it('holds back a body over the preview size and marks which log holds it', async () => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'text/plain' } }));

      expect((await requestLogs.read('req-1')).response).toMatchObject({
        status: 200,
        data: null,
        dataBuffer: null,
        isBodyHeldBack: true,
        storedRequestUid: 'req-1'
      });
    });

    it('keeps the stored tests when only assertions arrive, and the reverse', async () => {
      await send();

      requestLogs.storeResults('req-1', { assertions: [{ status: 'pass' }] });
      requestLogs.storeResults('req-1', { tests: [{ status: 'fail' }] });

      const log = await requestLogs.read('req-1');
      expect(log.tests).toEqual([{ status: 'fail' }]);
      expect(log.assertions).toEqual([{ status: 'pass' }]);
    });

    it('stores no results for a log that was never opened', () => {
      expect(requestLogs.storeResults('missing', { tests: [{ status: 'pass' }] })).toBe(false);
    });

    it('reports results it cannot store instead of throwing', async () => {
      await send();
      jest.spyOn(database.statements, 'execute').mockImplementation(() => {
        throw new Error('database is locked');
      });

      expect(requestLogs.storeResults('req-1', { tests: [] })).toBe(false);
      expect(console.error).toHaveBeenCalled();
    });

    it('reads the parsed tests and assertions of a log, without reading its files', async () => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody('{}'));
      requestLogs.storeResults('req-1', { tests: [{ status: 'pass' }] });
      const findMany = jest.spyOn(database.files, 'findMany');

      expect(requestLogs.readSummary('req-1')).toEqual({
        requestUid: 'req-1',
        tests: [{ status: 'pass' }],
        assertions: null
      });
      expect(requestLogs.readSummary('missing')).toBeNull();
      expect(findMany).not.toHaveBeenCalled();
    });

    it('returns null for a log that does not exist', async () => {
      expect(await requestLogs.read('missing')).toBeNull();
    });
  });

  describe('saving the response body to a file', () => {
    let destination;

    beforeEach(() => {
      destination = path.join(filesDir, 'saved', 'response.json');
      fs.mkdirSync(path.dirname(destination));
    });

    it.each([
      ['spilled to disk', JSON.stringify({ items: Array.from({ length: 20 }, (_, i) => ({ id: i })) })],
      ['kept inline on the row', '{"ok":true}'],
      ['empty', '']
    ])('writes a body %s', async (_, body) => {
      await send();
      await requestLogs.storeResponse('req-1', responseWithBody(body));

      await requestLogs.saveResponseBody('req-1', destination);

      expect(fs.readFileSync(destination, 'utf8')).toBe(body);
    });

    it.each([['only the request was stored', 'req-1'], ['nothing was stored', 'missing']])('fails when %s', async (_, requestUid) => {
      await send();

      await expect(requestLogs.saveResponseBody(requestUid, destination)).rejects.toThrow('could not be found');
      expect(fs.existsSync(destination)).toBe(false);
    });
  });

  describe('clearing views', () => {
    const storeFullLog = async (options) => {
      await send(options);
      await requestLogs.storeResponse(options?.requestUid ?? 'req-1', responseWithBody('y'.repeat(256)));
    };

    it('sweeps a log and its files once no view lists it', async () => {
      await storeFullLog();

      await requestLogs.timeline.clear('col-1', 'item-1');
      await requestLogs.network.clear();

      expect(logUids()).toEqual([]);
      expect(fileCount()).toBe(0);
      expect(fs.readdirSync(filesDir)).toEqual([]);
      expect(await requestLogs.read('req-1')).toBeNull();
    });

    it('keeps the entries when their logs cannot be swept', async () => {
      await send({ requestUid: 'req-1', views: ['timeline'] });
      const execute = database.statements.execute.bind(database.statements);
      jest.spyOn(database.statements, 'execute').mockImplementation((name, params) => {
        if (name === 'delete_unreferenced_request_logs') throw new Error('database is locked');
        return execute(name, params);
      });

      await expect(requestLogs.timeline.clear('col-1', 'item-1')).rejects.toThrow('database is locked');
      database.statements.execute.mockRestore();

      expect(requestLogs.timeline.list({ collectionUid: 'col-1', itemUid: 'item-1', limit: 10, offset: 0 })).toHaveLength(1);
      expect(logUids()).toEqual(['req-1']);
    });

    it('sweeps under secure delete', async () => {
      await storeFullLog();
      withSecureDelete.mockClear();

      await requestLogs.network.clear();

      expect(withSecureDelete).toHaveBeenCalledTimes(1);
    });

    it('lists and clears network entries across workspaces', async () => {
      await send({ requestUid: 'req-1', views: ['network'] });
      await send({ requestUid: 'req-2', views: ['network'], workspaceUid: 'ws-2', createdAt: 2000 });

      expect(requestLogs.network.list({ methods: ['POST'], limit: 10, offset: 0 }).map((row) => row.requestUid)).toEqual(['req-2', 'req-1']);

      await requestLogs.network.clear();

      expect(logUids()).toEqual([]);
    });

    it('clears the runner entries of one collection only', async () => {
      await send({ requestUid: 'run-1', views: ['runner'] });
      await send({ requestUid: 'run-2', views: ['runner'], collectionUid: 'col-2' });

      await requestLogs.runner.clear('col-1');

      expect(logUids()).toEqual(['run-2']);
    });

    it('removes every view of a deleted workspace', async () => {
      await send({ requestUid: 'req-1', views: ['timeline', 'network', 'runner'] });
      await send({ requestUid: 'req-2', workspaceUid: 'ws-2' });

      await requestLogs.removeWorkspace('ws-1');

      expect(logUids()).toEqual(['req-2']);
    });

    it('keeps the timeline of saved requests when a session is reset, and drops the network and runner views', async () => {
      await storeFullLog({ requestUid: 'saved' });
      await storeFullLog({ requestUid: 'network-only', views: ['network'] });
      await storeFullLog({ requestUid: 'run-1', views: ['runner'] });
      await storeFullLog({ requestUid: 'unsaved', itemUid: 'item-2', itemPath: null });

      await requestLogs.resetSession();

      expect(logUids()).toEqual(['saved']);
      expect(timelineUids()).toEqual(['saved']);
      expect(requestLogs.network.list({ methods: ['POST'], limit: 10, offset: 0 })).toEqual([]);
      expect(fileCount()).toBe(4);
      expect(fs.readdirSync(filesDir).sort()).toEqual(spilledFileNames());
    });

    it('removes the parts already written when a later part fails to write', async () => {
      await send();
      const filesBefore = fileCount();
      const write = database.files.write.bind(database.files);
      jest.spyOn(database.files, 'write')
        .mockImplementationOnce(write)
        .mockImplementationOnce(write)
        .mockRejectedValueOnce(new Error('disk full'));

      expect(await requestLogs.storeResponse('req-1', responseWithBody('{"token":"abc"}'))).toBe(false);
      const row = raw().prepare('SELECT response_metadata_file_id, response_headers_file_id FROM request_logs').get();
      expect(row).toEqual({ response_metadata_file_id: null, response_headers_file_id: null });
      expect(fileCount()).toBe(filesBefore);
    });

    it('removes the written parts when the log cannot be updated', async () => {
      await send();
      const filesBefore = fileCount();
      const execute = database.statements.execute.bind(database.statements);
      jest.spyOn(database.statements, 'execute').mockImplementation((name, params) => {
        if (name === 'update_request_log') throw new Error('database is locked');
        return execute(name, params);
      });

      expect(await requestLogs.storeResponse('req-1', responseWithBody('{"token":"abc"}'))).toBe(false);
      expect(fileCount()).toBe(filesBefore);
    });

    it('keeps no files for a response whose log was swept while it was in flight', async () => {
      await send();
      await requestLogs.timeline.clear('col-1', 'item-1');
      await requestLogs.network.clear();

      expect(await requestLogs.storeResponse('req-1', responseWithBody('z'.repeat(256)))).toBe(false);
      expect(fileCount()).toBe(0);
      expect(fs.readdirSync(filesDir)).toEqual([]);
    });
  });

  describe('keeping the timeline within its limits', () => {
    const until = async (condition) => {
      const deadline = Date.now() + 5000;
      while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
      expect(condition()).toBe(true);
    };

    it('evicts the oldest entry of a request, with its files, when the 101st is sent', async () => {
      await send({ requestUid: 'req-0', views: ['timeline'], createdAt: 0 });
      await requestLogs.storeResponse('req-0', responseWithBody('y'.repeat(256)));
      for (let i = 1; i < 100; i++) open({ requestUid: `req-${i}`, views: ['timeline'], createdAt: i });
      expect(timelineUids()).toHaveLength(100);
      expect(fileCount()).toBe(4);

      open({ requestUid: 'req-100', views: ['timeline'], createdAt: 100 });
      await until(() => fileCount() === 0 && fs.readdirSync(filesDir).length === 0);

      expect(timelineUids()).toHaveLength(100);
      expect(timelineUids()).not.toContain('req-0');
      expect(timelineUids()[0]).toBe('req-100');
      expect(logUids()).not.toContain('req-0');
    });

    it('keeps the log of an evicted entry while the network view lists it', async () => {
      await send({ requestUid: 'req-0', createdAt: 0 });
      for (let i = 1; i <= 100; i++) open({ requestUid: `req-${i}`, views: ['timeline'], createdAt: i });

      expect(timelineUids()).not.toContain('req-0');
      expect(requestLogs.network.list({ methods: ['POST'], limit: 10, offset: 0 }).map((row) => row.requestUid)).toEqual(['req-0']);
      expect((await requestLogs.read('req-0')).request).toMatchObject(REQUEST);
    });

    it('evicts the oldest entries of every request past 2000 in total', () => {
      for (let i = 0; i < 2010; i++) open({ requestUid: `req-${i}`, itemUid: `item-${i % 50}`, views: ['timeline'], createdAt: i });

      expect(raw().prepare('SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM timeline_entries').get()).toEqual({ count: 2000, oldest: 10 });
      expect(logUids()).toHaveLength(2000);
    });

    it('trims on reset what an earlier session left over the limits', async () => {
      const insert = raw().prepare(`
        INSERT INTO timeline_entries (request_log_id, workspace_uid, collection_uid, item_uid, item_path, created_at, updated_at)
        VALUES (?, 'ws-1', 'col-1', 'item-1', ?, ?, ?)`);
      for (let i = 0; i < 105; i++) {
        open({ requestUid: `req-${i}`, views: [], createdAt: i });
        insert.run(raw().prepare('SELECT id FROM request_logs WHERE request_uid = ?').get(`req-${i}`).id, ITEM_PATH, i, i);
      }

      await requestLogs.resetSession();

      expect(timelineUids()).toHaveLength(100);
      expect(timelineUids().at(-1)).toBe('req-5');
      expect(logUids()).toHaveLength(100);
    });
  });

  describe('masking what outlives the session', () => {
    const MB = 1024 * 1024;
    const SECRET = /s3cret/;
    const request = {
      method: 'POST',
      url: 'https://user:s3cret@example.com/token',
      headers: { 'Authorization': 'Bearer s3cret', 'cookie': 'sid=s3cret', 'X-Api-Key': 's3cret', 'X-Acme': 's3cret', 'accept': '*/*' }
    };
    const response = responseWithBody('{"ok":true}', {
      headers: { 'content-type': 'application/json', 'set-cookie': ['a=s3cret', 'b=s3cret'] },
      timeline: [
        { type: 'info', message: 'Using proxy: http://user:s3cret@proxy.local:8080' },
        { type: 'request', message: 'POST https://user:s3cret@example.com/token' },
        { type: 'requestHeader', message: 'Authorization: Bearer s3cret' },
        { type: 'requestHeader', message: 'Proxy-Authorization: Basic s3cret' },
        { type: 'requestHeader', message: 'x-acme: s3cret' },
        { type: 'requestHeader', message: ':path: /token' },
        { type: 'requestHeader', message: 'accept: */*' },
        { type: 'responseHeader', message: 'set-cookie: a=s3cret,b=s3cret' }
      ]
    });
    const storeExchange = async (requestUid = 'req-1') => {
      await send({ requestUid, request, authHeaderName: 'X-Acme' });
      await requestLogs.storeResponse(requestUid, response);
    };

    it('shows the credentials until the session is reset', async () => {
      await storeExchange();

      const log = await requestLogs.read('req-1');

      expect(log.request.headers).toEqual(request.headers);
      expect(log.response.headers).toEqual(response.headers);
      expect(log.response.timeline).toEqual(response.timeline);
    });

    it('masks them in the headers, the url and the network log, and leaves nothing of them in the database', async () => {
      await storeExchange();

      await requestLogs.resetSession();

      const log = await requestLogs.read('req-1');
      expect(log.request.url).toBe('https://<redacted>@example.com/token');
      expect(log.request.headers).toEqual({
        'Authorization': '<redacted>',
        'cookie': '<redacted>',
        'X-Api-Key': '<redacted>',
        'X-Acme': '<redacted>',
        'accept': '*/*'
      });
      expect(log.response).toMatchObject({ status: 200, data: { ok: true }, headers: { 'content-type': 'application/json', 'set-cookie': '<redacted>' } });
      expect(log.response.timeline.map((entry) => entry.message)).toEqual([
        'Using proxy: http://<redacted>@proxy.local:8080',
        'POST https://<redacted>@example.com/token',
        'Authorization: <redacted>',
        'Proxy-Authorization: <redacted>',
        'x-acme: <redacted>',
        ':path: /token',
        'accept: */*',
        'set-cookie: <redacted>'
      ]);
      const storedBytes = [
        ...raw().prepare('SELECT data FROM files WHERE data IS NOT NULL').all().map((row) => Buffer.from(row.data).toString()),
        ...fs.readdirSync(filesDir).map((name) => fs.readFileSync(path.join(filesDir, name), 'utf8'))
      ];
      expect(storedBytes.filter((bytes) => SECRET.test(bytes))).toEqual([]);
      expect(fileCount()).toBe(4);
    });

    it('drops bodies over 1 MB, says so, and keeps the ones at 1 MB', async () => {
      const text = { 'content-type': 'text/plain' };
      await send({ requestUid: 'over', request: { ...REQUEST, headers: text, dataBuffer: Buffer.alloc(MB + 1, 'a') } });
      await requestLogs.storeResponse('over', responseWithBody('b'.repeat(MB + 1), {
        headers: text,
        timeline: [{ type: 'requestData', message: 'a'.repeat(MB + 1) }, { type: 'error', message: 'b'.repeat(MB + 1) }]
      }));
      await send({ requestUid: 'at-limit', request: { ...REQUEST, headers: text }, createdAt: 2000 });
      await requestLogs.storeResponse('at-limit', responseWithBody('c'.repeat(MB), { headers: text }));

      await requestLogs.resetSession();

      const over = await requestLogs.read('over', { maxPreviewSizeMB: 50 });
      expect(over.request).toMatchObject({ data: null, dataBuffer: null, isBodyDropped: true });
      expect(over.response).toMatchObject({ status: 200, size: MB + 1, data: null, dataBuffer: null, isBodyDropped: true });
      expect(over.response.timeline).toEqual([
        { type: 'requestData', message: '<body over 1 MB removed>' },
        { type: 'error', message: '<body over 1 MB removed>' }
      ]);
      const atLimit = await requestLogs.read('at-limit', { maxPreviewSizeMB: 50 });
      expect(atLimit.response.data).toHaveLength(MB);
      expect(atLimit.response).not.toHaveProperty('isBodyDropped');
      expect(raw().prepare('SELECT MAX(size) AS largest FROM files').get().largest).toBe(MB);
    });

    it('sanitizes each log once, and still reports a dropped body after another reset', async () => {
      await send({ request: { ...REQUEST, dataBuffer: Buffer.alloc(MB + 1, 'a') } });
      await requestLogs.resetSession();
      const write = jest.spyOn(database.files, 'write');

      await requestLogs.resetSession();
      expect(write).not.toHaveBeenCalled();

      await requestLogs.storeResponse('req-1', response);
      await requestLogs.resetSession();
      const log = await requestLogs.read('req-1');
      expect(log.request.isBodyDropped).toBe(true);
      expect(log.response.headers['set-cookie']).toBe('<redacted>');
    });

    it('leaves a request sent while the start of a session is still sanitizing unmasked', async () => {
      await storeExchange('earlier');

      const reset = requestLogs.resetSession();
      await send({ requestUid: 'new', request, createdAt: 2000 });
      await reset;

      expect((await requestLogs.read('earlier')).request.headers.Authorization).toBe('<redacted>');
      expect((await requestLogs.read('new')).request.headers.Authorization).toBe('Bearer s3cret');
    });

    it('keeps a response that is stored while its log is being sanitized, and masks it next time', async () => {
      await send({ request });
      const execute = database.statements.execute.bind(database.statements);
      jest.spyOn(database.statements, 'execute').mockImplementation((name, params) => {
        if (name === 'sanitize_request_log') {
          const { id } = execute('get_unsanitized_request_log', { request_uid: 'req-1' }) && raw().prepare('SELECT MIN(id) AS id FROM files').get();
          execute('update_request_log', { request_uid: 'req-1', response_metadata_file_id: id, updated_at: 1 });
        }
        return execute(name, params);
      });

      await requestLogs.resetSession();
      database.statements.execute.mockRestore();

      expect((await requestLogs.read('req-1')).request.headers.Authorization).toBe('Bearer s3cret');
      expect(fileCount()).toBe(1);

      await requestLogs.resetSession();
      expect((await requestLogs.read('req-1')).request.headers.Authorization).toBe('<redacted>');
    });

    it('keeps the log as it was when its masked copy cannot be written, and masks it next time', async () => {
      await storeExchange();
      const filesBefore = fileCount();
      const write = database.files.write.bind(database.files);
      let writes = 0;
      jest.spyOn(database.files, 'write').mockImplementation((...args) => {
        writes += 1;
        return writes === 2 ? Promise.reject(new Error('the disk is full')) : write(...args);
      });

      await requestLogs.resetSession();
      database.files.write.mockRestore();

      expect(writes).toBe(2);
      expect(fileCount()).toBe(filesBefore);
      expect((await requestLogs.read('req-1')).response.headers).toEqual(response.headers);

      await requestLogs.resetSession();
      expect((await requestLogs.read('req-1')).response.headers['set-cookie']).toBe('<redacted>');
    });

    it('leaves no credentials behind when the app dies between masking a log and removing what it replaced', async () => {
      await storeExchange();
      jest.spyOn(database.files, 'remove').mockRejectedValue(new Error('the app was killed'));

      await requestLogs.resetSession();
      database.files.remove.mockRestore();
      // What the next start does first.
      await database.files.collect();

      const log = await requestLogs.read('req-1');
      expect(log.request.headers.Authorization).toBe('<redacted>');
      expect(log.response.data).toEqual({ ok: true });
      expect(fileCount()).toBe(4);
      expect(fs.readdirSync(filesDir).sort()).toEqual(spilledFileNames());
    });

    it('stops at its time limit and finishes on the next start', async () => {
      await storeExchange('req-1');
      await storeExchange('req-2');

      await requestLogs.resetSession({ maxSanitizeMs: -1 });
      expect((await requestLogs.read('req-1')).request.headers.Authorization).toBe('Bearer s3cret');

      await requestLogs.resetSession();
      expect((await requestLogs.read('req-1')).request.headers.Authorization).toBe('<redacted>');
      expect((await requestLogs.read('req-2')).request.headers.Authorization).toBe('<redacted>');
    });
  });

  describe('following requests across sessions', () => {
    const inFolder = (...segments) => path.join(os.tmpdir(), 'orders', ...segments);
    const startSession = () => {
      let requestUids;
      jest.isolateModules(() => (requestUids = require('../../cache/requestUids')));
      requestUids.setRequestUidStore(requestLogs.timeline);
      return requestUids;
    };

    it('gives a request with a stored timeline its uid back after a restart', () => {
      const itemUid = startSession().getRequestUid(ITEM_PATH);
      open({ itemUid });

      const { getRequestUid } = startSession();

      expect(getRequestUid(ITEM_PATH)).toBe(itemUid);
      expect(timelineUids(getRequestUid(ITEM_PATH))).toEqual(['req-1']);
      expect(getRequestUid(inFolder('other.bru'))).not.toBe(itemUid);
    });

    it('follows a renamed request, and one inside a renamed folder', () => {
      const session = startSession();
      const request = session.getRequestUid(inFolder('a.bru'));
      const nested = session.getRequestUid(inFolder('v1', 'b.bru'));
      open({ requestUid: 'req-a', itemUid: request, itemPath: inFolder('a.bru') });
      open({ requestUid: 'req-b', itemUid: nested, itemPath: inFolder('v1', 'b.bru') });

      session.moveRequestUid(inFolder('a.bru'), inFolder('renamed.bru'));
      session.moveRequestUid(inFolder('v1', 'b.bru'), inFolder('v2', 'b.bru'));

      const { getRequestUid } = startSession();
      expect(getRequestUid(inFolder('renamed.bru'))).toBe(request);
      expect(getRequestUid(inFolder('v2', 'b.bru'))).toBe(nested);
      expect(getRequestUid(inFolder('a.bru'))).not.toBe(request);
    });

    it('stops resolving a path to the request that a moved one replaced there', async () => {
      const session = startSession();
      const moved = session.getRequestUid(inFolder('a.bru'));
      open({ requestUid: 'moved', itemUid: moved, itemPath: inFolder('a.bru'), createdAt: 1 });
      open({ requestUid: 'replaced', itemUid: 'replaced-item', itemPath: inFolder('b.bru'), createdAt: 2 });

      session.moveRequestUid(inFolder('a.bru'), inFolder('b.bru'));
      await requestLogs.resetSession();

      expect(startSession().getRequestUid(inFolder('b.bru'))).toBe(moved);
      expect(logUids()).toEqual(['moved']);
    });

    it('keeps finding the uid after the cached uids of the collection are purged, unless its timeline was cleared', async () => {
      const session = startSession();
      const itemUid = session.getRequestUid(ITEM_PATH);
      open({ itemUid });

      session.clearRequestUidsForCollection(inFolder());
      expect(session.getRequestUid(ITEM_PATH)).toBe(itemUid);

      await requestLogs.timeline.clearCollection('col-1');
      session.clearRequestUidsForCollection(inFolder());
      expect(session.getRequestUid(ITEM_PATH)).not.toBe(itemUid);
    });

    it('lists the timeline of a request moved to another collection there', () => {
      open();

      requestLogs.timeline.moveItemsToCollection([ITEM_PATH], 'col-2');

      expect(timelineUids('item-1', 'col-1')).toEqual([]);
      expect(timelineUids('item-1', 'col-2')).toEqual(['req-1']);
    });

    it('clears the timeline of deleted requests and of a removed collection only', async () => {
      await send({ requestUid: 'deleted', views: ['timeline'], itemPath: inFolder('deleted.bru') });
      await send({ requestUid: 'kept', views: ['timeline'], itemPath: inFolder('kept.bru') });
      await send({ requestUid: 'elsewhere', views: ['timeline'], collectionUid: 'col-2', itemPath: inFolder('kept.bru') });

      await requestLogs.timeline.clearItemsAt([inFolder('deleted.bru')]);
      expect(logUids()).toEqual(['elsewhere', 'kept']);

      await requestLogs.timeline.clearCollection('col-1');
      expect(logUids()).toEqual(['elsewhere']);
      expect(fileCount()).toBe(1);
    });
  });
});
