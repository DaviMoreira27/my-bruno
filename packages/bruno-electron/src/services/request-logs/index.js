const { setImmediate: nextEventLoopTurn } = require('node:timers/promises');
const { safeParseJSON, safeStringifyJSON } = require('../../utils/common');
const { getPreferences } = require('../../store/preferences');
const { getStatements, transaction, withSecureDelete } = require('../sqlite');
const parts = require('./parts');
const { sanitizeLog } = require('./sanitize');
const { TimelineEntries, NetworkEntries, RunnerEntries, withParsedResults } = require('./entries');

const PROTOCOLS = {
  'http-request': 'http',
  'graphql-request': 'graphql',
  'grpc-request': 'grpc',
  'ws-request': 'ws'
};

const VIEWS = ['timeline', 'network', 'runner'];

const environmentSnapshot = (environment) => {
  if (!environment) return null;
  return JSON.stringify({ uid: environment.uid ?? null, name: environment.name ?? null, color: environment.color ?? null });
};

class RequestLogs {
  constructor() {
    const remove = (deleteEntries) => this.#remove(deleteEntries);
    this.timeline = new TimelineEntries(remove);
    this.network = new NetworkEntries(remove);
    this.runner = new RunnerEntries(remove);
  }

  open({ requestUid, itemType, request, views, workspaceUid, collectionUid, itemUid, itemPath, iterationIndex, authHeaderName, collectionEnvironment, globalEnvironment, createdAt }) {
    const protocol = PROTOCOLS[itemType];
    if (!protocol) throw new Error(`Cannot log a request of type "${itemType}"`);
    const unknownView = views.find((view) => !VIEWS.includes(view));
    if (unknownView) throw new Error(`Cannot list a request log in "${unknownView}"`);

    let opened = false;
    transaction(() => {
      const log = getStatements().execute('insert_request_log', {
        request_uid: requestUid,
        protocol,
        request_method: request.method ?? null,
        request_url: request.url ?? null,
        auth_header_name: authHeaderName ?? null,
        collection_environment: environmentSnapshot(collectionEnvironment),
        global_environment: environmentSnapshot(globalEnvironment),
        created_at: createdAt
      });
      if (!log) return;
      opened = true;
      views.forEach((view) => this[view].add({ requestLogId: log.id, workspaceUid, collectionUid, itemUid, itemPath, iterationIndex, createdAt }));
    });
    if (opened && views.includes('timeline')) this.#trimTimeline();
    return opened;
  }

  async storeRequest(requestUid, request) {
    return this.#store(requestUid, async () => [await parts.writeRequest(request), {}]);
  }

  async storeResponse(requestUid, response, { disableParsingResponseJson = false } = {}) {
    return this.#store(requestUid, async () => [
      await parts.writeResponse(response, { disableParsingResponseJson }),
      {
        response_status: response.status ?? null,
        response_status_text: response.statusText ?? (response.error ? 'Error' : null),
        response_size: response.size ?? null,
        round_trip_ms: response.duration ?? null
      }
    ]);
  }

  storeResults(requestUid, { tests, assertions }) {
    try {
      return this.#update(requestUid, {
        tests: tests ? safeStringifyJSON(tests) : null,
        assertions: assertions ? safeStringifyJSON(assertions) : null
      });
    } catch (error) {
      console.error('[request-logs] failed to store the results of a request log', requestUid, error);
      return false;
    }
  }

  async read(requestUid, { maxPreviewSizeMB = getPreferences().response.maxPreviewSizeMB } = {}) {
    const row = getStatements().execute('get_request_log', { request_uid: requestUid });
    if (!row) return null;

    const { request, response } = await parts.read(row, { requestUid, maxPreviewSizeMB });
    const { tests, assertions } = withParsedResults(row);
    return {
      request,
      response,
      tests,
      assertions,
      collectionEnvironment: row.collectionEnvironment ? safeParseJSON(row.collectionEnvironment) : null,
      globalEnvironment: row.globalEnvironment ? safeParseJSON(row.globalEnvironment) : null
    };
  }

  readSummary(requestUid) {
    return withParsedResults(getStatements().execute('get_request_log_summary', { request_uid: requestUid })) ?? null;
  }

  saveResponseBody(requestUid, filePath) {
    return parts.saveResponseBody(getStatements().execute('get_request_log', { request_uid: requestUid }), filePath);
  }

  removeWorkspace(workspaceUid) {
    return this.#remove(() => VIEWS.flatMap((view) => this[view].deleteForWorkspace(workspaceUid)));
  }

  /**
   * Leaves only what outlives a session: the timeline of saved requests, trimmed, with credentials
   * masked and oversized bodies dropped. Runs on quit, so a session is shown unmasked until it ends,
   * and again on start for a session that ended without quitting.
   */
  async resetSession({ maxSanitizeMs = Infinity } = {}) {
    // Listed before the first await, so a request sent while this runs on start keeps its credentials.
    const unsanitized = getStatements().execute('list_unsanitized_timeline_logs').map((row) => row.requestUid);
    await this.#remove(() => [
      ...this.network.deleteAll(),
      ...this.runner.deleteAll(),
      ...this.timeline.deletePathless(),
      ...this.timeline.deleteExcess()
    ]);
    await this.#sanitize(unsanitized, maxSanitizeMs);
  }

  #trimTimeline() {
    const trim = async () => {
      if (this.timeline.listExcess().length > 0) await this.#remove(() => this.timeline.deleteExcess());
    };
    trim().catch((error) => console.error('[request-logs] failed to trim the timeline', error));
  }

  #sanitize(requestUids, maxDurationMs) {
    const startedAt = Date.now();
    return withSecureDelete(async () => {
      for (const requestUid of requestUids) {
        if (Date.now() - startedAt > maxDurationMs) return;
        try {
          await this.#sanitizeOne(requestUid);
        } catch (error) {
          console.error('[request-logs] failed to sanitize a request log', requestUid, error);
        }
        await nextEventLoopTurn();
      }
    });
  }

  async #sanitizeOne(requestUid) {
    const row = getStatements().execute('get_unsanitized_request_log', { request_uid: requestUid });
    if (!row) return;

    const { columns, writtenFileIds, replacedFileIds } = await sanitizeLog(row);
    let isUpdated = false;
    try {
      // Changes nothing when the request or response was stored after the row was read.
      isUpdated = getStatements().execute('sanitize_request_log', {
        ...columns,
        request_uid: requestUid,
        read_request_headers_file_id: row.requestHeadersFileId,
        read_response_metadata_file_id: row.responseMetadataFileId,
        sanitized_at: Date.now()
      }).changes > 0;
    } finally {
      await parts.remove(isUpdated ? replacedFileIds : writtenFileIds);
    }
  }

  #remove(deleteEntries) {
    return withSecureDelete(async () => {
      let fileIds = [];
      transaction(() => {
        const requestLogIds = JSON.stringify([...new Set(deleteEntries())]);
        const logs = getStatements().execute('delete_unreferenced_request_logs', { request_log_ids: requestLogIds });
        fileIds = logs.flatMap(parts.fileIdsOf);
      });
      await parts.remove(fileIds);
    });
  }

  async #store(requestUid, writeParts) {
    let fileIds = {};
    let stored = false;
    try {
      const [writtenIds, columns] = await writeParts();
      fileIds = writtenIds;
      stored = this.#update(requestUid, { ...fileIds, ...columns });
    } catch (error) {
      console.error('[request-logs] failed to store a request log', requestUid, error);
    }
    if (!stored) {
      await withSecureDelete(() => parts.remove(Object.values(fileIds))).catch((error) => {
        console.error('[request-logs] failed to remove the files of an unstored request log', requestUid, error);
      });
    }
    return stored;
  }

  #update(requestUid, columns) {
    return getStatements().execute('update_request_log', { request_uid: requestUid, ...columns, updated_at: Date.now() }).changes > 0;
  }
}

module.exports = { requestLogs: new RequestLogs() };
