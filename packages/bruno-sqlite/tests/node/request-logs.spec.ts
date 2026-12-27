import { join } from 'node:path';
import { createTestDatabase, tableNames, type TestDatabase } from '../utils';
import { migrations } from '../../src/generated/node/migrations';
import { statements } from '../../src/generated/node/statements';

const { DB } = require('../../src/node/db');

const REQUEST_LOGS_MIGRATION = 7;
const EARLIER_MIGRATIONS = migrations.filter((migration: { sequence: number }) => migration.sequence < REQUEST_LOGS_MIGRATION);
const NEW_TABLES = ['history_entries', 'network_entries', 'request_logs', 'runner_entries', 'timeline_entries'];

describe('request logs', () => {
  let database: TestDatabase;
  let execute: (name: string, params?: Record<string, unknown>) => any;
  let logIds: Map<string, number>;

  const openLog = (requestUid: string, protocol = 'http', environments: Record<string, string | null> = {}) => {
    const log = execute('insert_request_log', {
      request_uid: requestUid,
      protocol,
      request_method: 'GET',
      request_url: 'https://example.com',
      collection_environment: null,
      global_environment: null,
      ...environments,
      created_at: 1
    });
    if (log) logIds.set(requestUid, log.id);
    return log;
  };

  const logId = (requestUid: string) => logIds.get(requestUid) ?? -1;
  const logIdsOf = (...requestUids: string[]) => JSON.stringify(requestUids.map(logId));

  const addEntry = (table: 'timeline' | 'network' | 'runner', requestUid: string, createdAt = 1, columns: Record<string, unknown> = {}) =>
    execute(`insert_${table}_entry`, {
      request_log_id: logId(requestUid),
      workspace_uid: 'ws-1',
      collection_uid: 'col-1',
      item_uid: 'item-1',
      ...(table === 'runner' ? { iteration_index: 0 } : {}),
      created_at: createdAt,
      ...columns
    });

  const logUids = () => (database.db as any)._db.prepare('SELECT request_uid FROM request_logs ORDER BY request_uid').all().map((row: any) => row.request_uid);

  beforeEach(() => {
    database = createTestDatabase();
    logIds = new Map();
    execute = (name, params = {}) => database.statements!.execute(name, params);
  });

  afterEach(() => {
    database.cleanup();
  });

  it('replaces runner_responses with the request log tables', () => {
    const tables = tableNames(database.db);

    expect(tables).toEqual(expect.arrayContaining(NEW_TABLES));
    expect(tables).not.toContain('runner_responses');
  });

  it.each(['collection_environment', 'global_environment'])('rejects a %s that is not JSON', (column) => {
    expect(() => openLog('req-1', 'http', { [column]: 'Staging' })).toThrow(/CHECK constraint failed/);
    expect(logUids()).toEqual([]);
  });

  it('keeps a request log while any entry table references it', () => {
    openLog('timeline-only');
    openLog('network-only');
    openLog('runner-only');
    openLog('history-only');
    openLog('orphan');
    addEntry('timeline', 'timeline-only');
    addEntry('network', 'network-only');
    addEntry('runner', 'runner-only');
    (database.db as any)._db
      .prepare(`INSERT INTO history_entries (request_log_id, workspace_uid, collection_uid, item_uid, created_at, updated_at) VALUES (?, 'ws-1', 'col-1', 'item-1', 1, 1)`)
      .run(logId('history-only'));

    execute('delete_unreferenced_request_logs', { request_log_ids: logIdsOf('timeline-only', 'network-only', 'runner-only', 'history-only', 'orphan') });

    expect(logUids()).toEqual(['history-only', 'network-only', 'runner-only', 'timeline-only']);
  });

  it('sweeps only the request logs it is given', () => {
    openLog('cleared');
    openLog('untouched');

    execute('delete_unreferenced_request_logs', { request_log_ids: logIdsOf('cleared') });

    expect(logUids()).toEqual(['untouched']);
  });

  it('sweeps look up the given request logs by key instead of scanning request_logs', () => {
    const { sql } = statements.find((statement) => statement.name === 'delete_unreferenced_request_logs')!;
    const plan = (database.db as any)._db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all({ request_log_ids: '[]' })
      .map((row: { detail: string }) => row.detail)
      .join(' ');

    expect(plan).toMatch(new RegExp(`SEARCH request_logs USING (INTEGER PRIMARY KEY \\(rowid=\\?\\)|(COVERING )?INDEX \\S+ \\(request_log_id=\\?\\))`));
    expect(plan).not.toContain('SCAN request_logs');
  });

  it('finds every row that references a file by index', () => {
    const raw = (database.db as any)._db;
    const referrers = raw
      .prepare(`SELECT m.name AS ref_table FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) fk WHERE m.type = 'table' AND fk."table" = 'files'`)
      .all()
      .map((row: { ref_table: string }) => row.ref_table);
    const plan = raw
      .prepare('EXPLAIN QUERY PLAN DELETE FROM files WHERE id = ?')
      .all(1)
      .map((row: { detail: string }) => row.detail)
      .join(' | ');

    expect(referrers).toEqual(expect.arrayContaining(['request_logs']));
    new Set(referrers).forEach((table) => expect(plan).not.toContain(`SCAN ${table}`));
  });

  it.each([
    ['one collection\'s history, newest first', 'SELECT id FROM history_entries WHERE workspace_uid = ? AND collection_uid = ? ORDER BY created_at DESC LIMIT 10', ['ws-1', 'col-1']],
    ['a workspace\'s history', 'DELETE FROM history_entries WHERE workspace_uid = ?', ['ws-1']]
  ])('reads %s through the history index', (_, sql, params) => {
    const plan = (database.db as any)._db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...params)
      .map((row: { detail: string }) => row.detail)
      .join(' | ');

    expect(plan).toMatch(/USING (COVERING )?INDEX history_entries_collection_idx/);
    expect(plan).not.toContain('SCAN history_entries');
    expect(plan).not.toContain('TEMP B-TREE');
  });

  it('lists the network requests of the enabled methods, newest first, counting a missing method as GET', () => {
    openLog('get-1');
    openLog('post-1', 'http', { request_method: 'post' });
    openLog('blank-1', 'http', { request_method: '' });
    openLog('none-1', 'http', { request_method: null });
    ['get-1', 'post-1', 'blank-1', 'none-1'].forEach((requestUid, index) => addEntry('network', requestUid, index + 1));
    const list = (methods: string[], limit = 10, offset = 0) =>
      execute('list_network_entries', { methods: JSON.stringify(methods), limit, offset }).map((row: any) => row.requestUid);

    expect(list(['GET'])).toEqual(['none-1', 'blank-1', 'get-1']);
    expect(list(['POST'])).toEqual(['post-1']);
    expect(list(['GET'], 1, 1)).toEqual(['blank-1']);
    expect(list([])).toEqual([]);
  });

  it('reads one timeline entry of the item, and nothing for another item', () => {
    openLog('req-1');
    addEntry('timeline', 'req-1', 5);

    expect(execute('get_timeline_entry', { collection_uid: 'col-1', item_uid: 'item-1', request_uid: 'req-1' })).toMatchObject({ requestUid: 'req-1', createdAt: 5 });
    expect(execute('get_timeline_entry', { collection_uid: 'col-1', item_uid: 'item-2', request_uid: 'req-1' })).toBeUndefined();
  });

  it('reads one network entry only when its method is enabled', () => {
    openLog('post-1', 'http', { request_method: 'post' });
    addEntry('network', 'post-1', 5);
    const get = (methods: string[]) => execute('get_network_entry', { methods: JSON.stringify(methods), request_uid: 'post-1' });

    expect(get(['POST'])).toMatchObject({ requestUid: 'post-1', createdAt: 5 });
    expect(get(['GET'])).toBeUndefined();
  });

  describe('runner entries', () => {
    const RUN = { workspace_uid: 'ws-1', collection_uid: 'col-1', iteration_index: 0 };
    const addRunnerEntry = (requestUid: string, entry: Record<string, unknown> = {}) =>
      execute('insert_runner_entry', {
        request_log_id: logId(requestUid),
        item_uid: `item-${requestUid}`,
        created_at: 1,
        ...RUN,
        ...entry
      });

    it('lists the requests of one run, oldest first, with their results', () => {
      ['run-2', 'run-1', 'other-iteration', 'other-workspace', 'other-collection'].forEach((uid) => openLog(uid));
      addRunnerEntry('run-2', { created_at: 2 });
      addRunnerEntry('run-1', { created_at: 1 });
      addRunnerEntry('other-iteration', { iteration_index: 1 });
      addRunnerEntry('other-workspace', { workspace_uid: 'ws-2' });
      addRunnerEntry('other-collection', { collection_uid: 'col-2' });
      execute('update_request_log', { request_uid: 'run-1', assertions: '[{"status":"fail"}]', updated_at: 2 });

      const rows = execute('list_runner_entries', { ...RUN, limit: 10, offset: 0 });

      expect(rows.map((row: any) => row.requestUid)).toEqual(['run-1', 'run-2']);
      expect(rows[0]).toEqual({ requestUid: 'run-1', tests: null, assertions: '[{"status":"fail"}]' });
    });

    it('reads one request of the run, and nothing for a request outside it', () => {
      openLog('run-1');
      openLog('single-1');
      addRunnerEntry('run-1');
      addEntry('timeline', 'single-1');

      expect(execute('get_runner_entry', { ...RUN, request_uid: 'run-1' })).toEqual({ requestUid: 'run-1', tests: null, assertions: null });
      expect(execute('get_runner_entry', { ...RUN, request_uid: 'single-1' })).toBeUndefined();
      expect(execute('get_runner_entry', { ...RUN, collection_uid: 'col-2', request_uid: 'run-1' })).toBeUndefined();
    });

    it('lists a run through the collection index instead of scanning runner_entries', () => {
      const { sql } = statements.find((statement) => statement.name === 'list_runner_entries')!;
      const plan = (database.db as any)._db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all({ ...RUN, limit: 10, offset: 0 })
        .map((row: { detail: string }) => row.detail)
        .join(' ');

      expect(plan).toContain('runner_entries_collection_idx');
      expect(plan).not.toContain('SCAN runner_entries');
    });
  });

  it('lists timeline entries for an item, newest first', () => {
    openLog('req-1');
    openLog('req-2');
    addEntry('timeline', 'req-1', 1);
    addEntry('timeline', 'req-2', 2);

    const rows = execute('list_timeline_entries', { collection_uid: 'col-1', item_uid: 'item-1', limit: 10, offset: 0 });

    expect(rows.map((row: any) => row.requestUid)).toEqual(['req-2', 'req-1']);
  });

  describe('a timeline kept across sessions', () => {
    const PERSISTENT_TIMELINE_MIGRATION = 10;
    const columnsOf = (db: any, table: string) => db._db.prepare(`PRAGMA table_info(${table})`).all().map((column: any) => column.name);
    const planOf = (name: string, params: Record<string, unknown>) =>
      (database.db as any)._db
        .prepare(`EXPLAIN QUERY PLAN ${statements.find((statement) => statement.name === name)!.sql}`)
        .all(params)
        .map((row: { detail: string }) => row.detail)
        .join(' | ');
    const addAt = (requestUid: string, itemPath: string | null, createdAt: number, columns: Record<string, unknown> = {}) => {
      openLog(requestUid);
      addEntry('timeline', requestUid, createdAt, { item_path: itemPath, ...columns });
    };
    const uidAt = (itemPath: string) => execute('get_timeline_item_uid', { item_path: itemPath })?.itemUid;

    it('keeps the stored rows when it is applied and rolled back', () => {
      const dbPath = join(database.directory, 'persistent-timeline.db');
      const withoutIt = migrations.filter((migration: { sequence: number }) => migration.sequence < PERSISTENT_TIMELINE_MIGRATION);
      const count = (db: any) => db._db.prepare('SELECT COUNT(*) AS count FROM timeline_entries JOIN request_logs ON request_logs.id = request_log_id').get().count;

      const before = new DB(dbPath, withoutIt);
      const columnsBefore = [columnsOf(before, 'timeline_entries'), columnsOf(before, 'request_logs')];
      before._db.exec(`
        INSERT INTO request_logs (id, request_uid, protocol, created_at, updated_at) VALUES (1, 'req-1', 'http', 1, 1);
        INSERT INTO timeline_entries (request_log_id, workspace_uid, collection_uid, item_uid, created_at, updated_at) VALUES (1, 'ws-1', 'col-1', 'item-1', 1, 1);
      `);
      before.close();

      const applied = new DB(dbPath, migrations);
      expect(columnsOf(applied, 'timeline_entries')).toContain('item_path');
      expect(count(applied)).toBe(1);
      applied.close();

      const rolledBack = new DB(dbPath, withoutIt);
      expect([columnsOf(rolledBack, 'timeline_entries'), columnsOf(rolledBack, 'request_logs')]).toEqual(columnsBefore);
      expect(count(rolledBack)).toBe(1);
      rolledBack.close();
    });

    it('finds the item that last sent from a path, by index', () => {
      addAt('req-1', '/orders/a.bru', 1, { item_uid: 'older' });
      addAt('req-2', '/orders/a.bru', 2, { item_uid: 'newer' });

      expect(uidAt('/orders/a.bru')).toBe('newer');
      expect(uidAt('/orders/b.bru')).toBeUndefined();
      expect(planOf('get_timeline_item_uid', { item_path: '/orders/a.bru' })).toMatch(/^SEARCH timeline_entries USING INDEX timeline_entries_path_idx \(item_path=\?\)$/);
    });

    it('moves an item to a path and releases that path from the item that was there', () => {
      addAt('req-1', '/orders/a.bru', 1, { item_uid: 'moved' });
      addAt('req-2', '/orders/b.bru', 2, { item_uid: 'replaced' });

      execute('move_timeline_item', { from: '/orders/a.bru', to: '/orders/b.bru' });

      expect(uidAt('/orders/b.bru')).toBe('moved');
      expect(uidAt('/orders/a.bru')).toBeUndefined();
      expect(execute('delete_pathless_timeline_entries')).toEqual([{ requestLogId: logId('req-2') }]);
    });

    it('lists the entries over the limit of an item and over the limit of all items', () => {
      const excess = (max_per_item: number, max_total: number) => {
        const ids = execute('list_excess_timeline_entries', { max_per_item, max_total }).map((row: any) => row.id);
        return (database.db as any)._db
          .prepare('SELECT request_uid FROM timeline_entries JOIN request_logs ON request_logs.id = request_log_id WHERE timeline_entries.id IN (SELECT value FROM json_each(?)) ORDER BY request_uid')
          .all(JSON.stringify(ids))
          .map((row: any) => row.request_uid);
      };
      addAt('a-1', '/a', 1, { item_uid: 'a' });
      addAt('b-1', '/b', 2, { item_uid: 'b' });
      addAt('a-2', '/a', 3, { item_uid: 'a' });
      addAt('a-3', '/a', 3, { item_uid: 'a' });

      expect(excess(3, 4)).toEqual([]);
      expect(excess(2, 4)).toEqual(['a-1']);
      expect(excess(3, 2)).toEqual(['a-1', 'b-1']);
    });

    it('needs sanitizing again once more of the exchange is stored', () => {
      addAt('req-1', '/a', 1);
      const unsanitized = () => execute('list_unsanitized_timeline_logs').map((row: any) => row.requestUid);
      const sanitize = (columns: Record<string, unknown> = {}) => execute('sanitize_request_log', {
        request_uid: 'req-1',
        request_url: 'https://example.com',
        request_headers_file_id: null,
        request_body_file_id: null,
        response_metadata_file_id: null,
        response_headers_file_id: null,
        response_body_file_id: null,
        is_request_body_dropped: 0,
        is_response_body_dropped: 0,
        read_request_headers_file_id: null,
        read_response_metadata_file_id: null,
        sanitized_at: 5,
        ...columns
      }).changes;

      expect(sanitize({ read_response_metadata_file_id: 9 })).toBe(0);
      expect(unsanitized()).toEqual(['req-1']);
      expect(sanitize()).toBe(1);
      expect(unsanitized()).toEqual([]);

      execute('update_request_log', { request_uid: 'req-1', response_status: 200, updated_at: 6 });
      expect(unsanitized()).toEqual(['req-1']);
    });
  });

  it('restores runner_responses when a build without the request logs opens the database', () => {
    const dbPath = join(database.directory, 'rollback.db');
    new DB(dbPath, migrations).close();

    const older = new DB(dbPath, EARLIER_MIGRATIONS);
    const tables = tableNames(older);
    older.close();

    expect(tables).toContain('runner_responses');
    NEW_TABLES.forEach((table) => expect(tables).not.toContain(table));
  });
});
