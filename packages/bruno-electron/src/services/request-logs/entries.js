const path = require('node:path');
const { safeParseJSON } = require('../../utils/common');
const { getStatements } = require('../sqlite');

// Mirrored in bruno-app's utils/request-logs (TIMELINE_ENTRIES_PER_REQUEST), which shows no more than this.
const MAX_ENTRIES_PER_ITEM = 100;
const MAX_ENTRIES = 2000;

const toPathList = (itemPaths) => JSON.stringify(itemPaths.map((itemPath) => path.normalize(itemPath)));

const withParsedResults = (row) => row && {
  ...row,
  tests: row.tests ? safeParseJSON(row.tests) : null,
  assertions: row.assertions ? safeParseJSON(row.assertions) : null
};

const deleteEntries = (statement, params) => getStatements().execute(statement, params).map((row) => row.requestLogId);

class Entries {
  #remove;
  #statements;

  constructor(remove, statements) {
    this.#remove = remove;
    this.#statements = statements;
  }

  clearWith(deleteEntries) {
    return this.#remove(deleteEntries);
  }

  add({ requestLogId, workspaceUid, collectionUid, itemUid, createdAt }, columns = {}) {
    getStatements().execute(this.#statements.insert, {
      request_log_id: requestLogId,
      workspace_uid: workspaceUid,
      collection_uid: collectionUid,
      item_uid: itemUid,
      created_at: createdAt,
      ...columns
    });
  }

  deleteForWorkspace(workspaceUid) {
    return deleteEntries(this.#statements.deleteForWorkspace, { workspace_uid: workspaceUid });
  }

  deleteAll() {
    return deleteEntries(this.#statements.deleteAll);
  }
}

class TimelineEntries extends Entries {
  constructor(remove) {
    super(remove, { insert: 'insert_timeline_entry', deleteForWorkspace: 'delete_workspace_timeline_entries', deleteAll: 'delete_all_timeline_entries' });
  }

  add({ itemPath, ...entry }) {
    super.add(entry, { item_path: itemPath ? path.normalize(itemPath) : null });
  }

  list({ collectionUid, itemUid, limit, offset }) {
    return getStatements().execute('list_timeline_entries', { collection_uid: collectionUid, item_uid: itemUid, limit, offset });
  }

  get({ collectionUid, itemUid, requestUid }) {
    return getStatements().execute('get_timeline_entry', { collection_uid: collectionUid, item_uid: itemUid, request_uid: requestUid });
  }

  clear(collectionUid, itemUid) {
    return this.clearWith(() => deleteEntries('delete_item_timeline_entries', { collection_uid: collectionUid, item_uid: itemUid }));
  }

  clearCollection(collectionUid) {
    return this.clearWith(() => deleteEntries('delete_collection_timeline_entries', { collection_uid: collectionUid }));
  }

  clearItemsAt(itemPaths) {
    return this.clearWith(() => deleteEntries('delete_timeline_entries_at_paths', { item_paths: toPathList(itemPaths) }));
  }

  // A request without a path was never saved, so no later session can open it again.
  deletePathless() {
    return deleteEntries('delete_pathless_timeline_entries');
  }

  listExcess() {
    return getStatements()
      .execute('list_excess_timeline_entries', { max_per_item: MAX_ENTRIES_PER_ITEM, max_total: MAX_ENTRIES })
      .map((row) => row.id);
  }

  deleteExcess() {
    return deleteEntries('delete_timeline_entries', { ids: JSON.stringify(this.listExcess()) });
  }

  findItemUid(itemPath) {
    return getStatements().execute('get_timeline_item_uid', { item_path: path.normalize(itemPath) })?.itemUid;
  }

  moveItem(from, to) {
    getStatements().execute('move_timeline_item', { from: path.normalize(from), to: path.normalize(to) });
  }

  moveItemsToCollection(itemPaths, collectionUid) {
    getStatements().execute('set_timeline_items_collection', { collection_uid: collectionUid, item_paths: toPathList(itemPaths) });
  }
}

class NetworkEntries extends Entries {
  constructor(remove) {
    super(remove, { insert: 'insert_network_entry', deleteForWorkspace: 'delete_workspace_network_entries', deleteAll: 'delete_all_network_entries' });
  }

  list({ methods, limit, offset }) {
    return getStatements().execute('list_network_entries', { methods: JSON.stringify(methods), limit, offset });
  }

  get({ methods, requestUid }) {
    return getStatements().execute('get_network_entry', { methods: JSON.stringify(methods), request_uid: requestUid });
  }

  clear() {
    return this.clearWith(() => this.deleteAll());
  }
}

class RunnerEntries extends Entries {
  constructor(remove) {
    super(remove, { insert: 'insert_runner_entry', deleteForWorkspace: 'delete_workspace_runner_entries', deleteAll: 'delete_all_runner_entries' });
  }

  add({ iterationIndex = 0, ...entry }) {
    super.add(entry, { iteration_index: iterationIndex });
  }

  list({ workspaceUid, collectionUid, iterationIndex, limit, offset }) {
    return getStatements()
      .execute('list_runner_entries', { workspace_uid: workspaceUid, collection_uid: collectionUid, iteration_index: iterationIndex, limit, offset })
      .map(withParsedResults);
  }

  get({ workspaceUid, collectionUid, iterationIndex, requestUid }) {
    return withParsedResults(getStatements().execute('get_runner_entry', {
      workspace_uid: workspaceUid,
      collection_uid: collectionUid,
      iteration_index: iterationIndex,
      request_uid: requestUid
    })) ?? null;
  }

  clear(collectionUid) {
    return this.clearWith(() => deleteEntries('delete_collection_runner_entries', { collection_uid: collectionUid }));
  }
}

module.exports = { TimelineEntries, NetworkEntries, RunnerEntries, withParsedResults };
