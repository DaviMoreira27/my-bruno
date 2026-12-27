const fs = require('node:fs');
const path = require('node:path');
const { v4: uuid } = require('uuid');
const { CanceledError } = require('axios');
const { parseEnvironment } = require('@usebruno/filestore');
const { ATTENTION_MODE_VARIABLE, hasAttentionMode } = require('@usebruno/common/utils');
const CollectionSecurityStore = require('../store/collection-security');
const { getCollectionFormat } = require('./filesystem');

const CONFIRMATION_WORD = 'confirmar';
const MAX_BODY_PREVIEW_LENGTH = 100 * 1024;
const NOT_CONFIRMED_MESSAGE = 'Request not sent: it was not confirmed (Attention Mode)';

let window = null;
let securityStore = null;
const pending = new Map();
// What a long-lived connection (gRPC, WebSocket) was opened with, so later messages can be confirmed
const connections = new Map();

/**
 * What the file of an environment says now. The renderer's copy may be out of date, so it only
 * answers for a file that is not there, as while the environment is being renamed.
 */
const readEnvironment = async (collection, name) => {
  const loaded = collection.environments?.find((environment) => environment.name === name);
  let content;
  let format;
  try {
    format = getCollectionFormat(collection.pathname);
    content = fs.readFileSync(path.join(collection.pathname, 'environments', `${name}.${format}`), 'utf8');
  } catch {
    return { isMarked: hasAttentionMode(loaded?.variables), parentName: loaded?.extends };
  }

  // Most environments have neither, which spares parsing the file for every request
  const mentionsMark = content.includes(ATTENTION_MODE_VARIABLE);
  if (!mentionsMark && !content.includes('extends')) return { isMarked: false };

  try {
    // It rejects, instead of throwing, for a .bru file that cannot be parsed
    const environment = await parseEnvironment(content, { format });
    return { isMarked: hasAttentionMode(environment.variables), parentName: environment.extends };
  } catch {
    return { isMarked: mentionsMark || hasAttentionMode(loaded?.variables), parentName: loaded?.extends };
  }
};

/** The active environment and the one that marks it: itself or an environment it inherits from. */
const findActiveMark = async (collection) => {
  const environmentName = collection.environments?.find(({ uid }) => uid === collection.activeEnvironmentUid)?.name;
  const visitedNames = new Set();

  let name = environmentName;
  while (typeof name === 'string' && !visitedNames.has(name)) {
    visitedNames.add(name);
    const { isMarked, parentName } = await readEnvironment(collection, name);
    if (isMarked) return { environmentName, markedBy: name };
    name = parentName;
  }
  return null;
};

const getAttentionState = async (collection) => {
  if (!collection?.pathname) return { isEnabled: false };
  securityStore = securityStore || new CollectionSecurityStore();

  const { attentionMode } = securityStore.getSecurityConfigForCollection(collection.pathname);
  const mark = await findActiveMark(collection);
  return { isEnabled: attentionMode === true || mark !== null, ...mark };
};

const isAttentionModeEnabled = async (collection) => (await getAttentionState(collection)).isEnabled;

const formatBody = (body) => {
  if (body === undefined || body === null || body === '') return '';
  if (Buffer.isBuffer(body)) return `<binary body, ${body.length} bytes>`;
  if (typeof body.pipe === 'function') return '<streamed body>';

  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2);
  if (text.length <= MAX_BODY_PREVIEW_LENGTH) return text;
  return `${text.slice(0, MAX_BODY_PREVIEW_LENGTH)}\n… truncated, ${text.length} characters in total`;
};

const formatHeaderValue = (value) => {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object' && !Buffer.isBuffer(value)) return JSON.stringify(value);
  return String(value);
};

const formatHeaders = (headers) => {
  const plain = typeof headers?.toJSON === 'function' ? headers.toJSON() : headers || {};
  return Object.entries(plain)
    .filter(([, value]) => value !== false && value !== undefined && value !== null)
    .map(([name, value]) => ({ name, value: formatHeaderValue(value) }));
};

const settle = (id, confirmation) => {
  const resolve = pending.get(id);
  if (!resolve) return;
  pending.delete(id);
  resolve(confirmation === CONFIRMATION_WORD);
};

const canAsk = () => Boolean(window) && !window.isDestroyed();

/**
 * Resolves to true when the request may be sent. Fails closed when there is no window to ask.
 * @param {Object} details.signal - Aborting it takes the question back and counts as a refusal
 * @param {string} details.authNote - Credentials that are only computed while sending
 */
const confirmSend = async (collection, { kind = 'http', method, url, headers, body, authNote, signal } = {}) => {
  const { isEnabled, environmentName, markedBy } = await getAttentionState(collection);
  if (!isEnabled) return true;
  if (!canAsk() || signal?.aborted) return false;

  const id = uuid();
  const withdraw = () => {
    settle(id, null);
    if (canAsk()) window.webContents.send('main:attention-confirm-withdrawn', { id });
  };

  try {
    return await new Promise((resolve) => {
      pending.set(id, resolve);
      signal?.addEventListener('abort', withdraw);
      window.webContents.send('main:attention-confirm', {
        id,
        kind,
        collectionName: collection.name,
        environmentName,
        markedBy,
        method: String(method || 'GET').toUpperCase(),
        url,
        headers: formatHeaders(headers),
        body: formatBody(body),
        authNote
      });
    });
  } finally {
    pending.delete(id);
    signal?.removeEventListener('abort', withdraw);
  }
};

const assertConfirmed = async (collection, details) => {
  if (await confirmSend(collection, details)) return;
  if (details.signal?.aborted) throw new CanceledError();

  const error = new Error(NOT_CONFIRMED_MESSAGE);
  error.isNotConfirmed = true;
  throw error;
};

/**
 * Gate handed to the senders that do not know the collection (scripts, OAuth2).
 * The signal is read when they send: the runner sets it on the request after building the config.
 */
const createBeforeSend = (collection, request) => (details) =>
  assertConfirmed(collection, { ...details, signal: request?.signal });

const rememberConnection = (requestId, collection, details) => connections.set(requestId, { collection, details });

const confirmMessage = async (requestId, message) => {
  const connection = connections.get(requestId);
  if (!connection) return true;
  return confirmSend(connection.collection, { ...connection.details, body: message });
};

const refuseAll = () => [...pending.keys()].forEach((id) => settle(id, null));

const setAttentionWindow = (mainWindow) => {
  window = mainWindow;
};

module.exports = {
  NOT_CONFIRMED_MESSAGE,
  isAttentionModeEnabled,
  confirmSend,
  assertConfirmed,
  createBeforeSend,
  confirmMessage,
  rememberConnection,
  settle,
  refuseAll,
  setAttentionWindow
};
