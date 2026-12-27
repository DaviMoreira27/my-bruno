const { safeStringifyJSON } = require('../../utils/common');
const { REDACTED_VALUE, isSensitiveName } = require('../../utils/sensitive-names');
const { getFiles } = require('../sqlite');
const { readJson, writeJson, writeAll } = require('./parts');

const MAX_KEPT_BODY_BYTES = 1024 * 1024;
const DROPPED_BODY_MESSAGE = '<body over 1 MB removed>';

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const maskUrlCredentials = (text) => text.replace(/([a-z][a-z\d+.-]*:\/\/)[^\s/?#@]+@/gi, `$1${REDACTED_VALUE}@`);

const maskHeaders = (headers, isSensitiveHeader) => {
  if (!isPlainObject(headers)) return headers;
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, isSensitiveHeader(name) ? REDACTED_VALUE : value]));
};

// The network log prints each header as "name: value".
const maskHeaderLine = (line, isSensitiveHeader) => {
  const name = line.slice(0, line.indexOf(':')).trim();
  return isSensitiveHeader(name) ? `${name}: ${REDACTED_VALUE}` : line;
};

const sanitizeNetworkLogEntry = (entry, isSensitiveHeader) => {
  if (typeof entry?.message !== 'string') return entry;
  // Besides the request body, an error entry can hold a whole response body.
  if (Buffer.byteLength(entry.message) > MAX_KEPT_BODY_BYTES) return { ...entry, message: DROPPED_BODY_MESSAGE };
  switch (entry.type) {
    case 'requestHeader':
    case 'responseHeader':
      return { ...entry, message: maskHeaderLine(entry.message, isSensitiveHeader) };
    case 'requestData':
      return entry;
    default:
      return { ...entry, message: maskUrlCredentials(entry.message) };
  }
};

const sanitizeMetadata = (metadata, isSensitiveHeader) => {
  if (!Array.isArray(metadata?.timeline)) return metadata;
  return { ...metadata, timeline: metadata.timeline.map((entry) => sanitizeNetworkLogEntry(entry, isSensitiveHeader)) };
};

const JSON_PARTS = [
  { key: 'requestHeadersFileId', column: 'request_headers_file_id', sanitize: maskHeaders },
  { key: 'responseHeadersFileId', column: 'response_headers_file_id', sanitize: maskHeaders },
  { key: 'responseMetadataFileId', column: 'response_metadata_file_id', sanitize: sanitizeMetadata }
];

const isOverKeptSize = (size) => (size ?? 0) > MAX_KEPT_BODY_BYTES;

/**
 * Writes the masked copy of every part of a log that holds a credential, and leaves out its oversized
 * bodies. Returns the columns the log should hold from then on, with the files to remove once it does
 * (`replacedFileIds`) or if it cannot (`writtenFileIds`).
 */
const sanitizeLog = async (row) => {
  const authHeaderName = row.authHeaderName?.toLowerCase();
  const isSensitiveHeader = (name) => isSensitiveName(name) || name.toLowerCase() === authHeaderName;

  const files = getFiles().findMany(JSON_PARTS.map(({ key }) => row[key]).filter(Boolean));
  const rewrites = [];
  for (const { key, column, sanitize } of JSON_PARTS) {
    const file = files.get(row[key]);
    if (!file) continue;
    const value = readJson(await file.read());
    const sanitized = sanitize(value, isSensitiveHeader);
    if (safeStringifyJSON(sanitized) !== safeStringifyJSON(value)) rewrites.push({ key, column, sanitized });
  }
  const written = await writeAll(rewrites.map(({ column, sanitized }) => [column, () => writeJson(sanitized)]));

  const isRequestBodyOversized = isOverKeptSize(row.requestBodySize);
  const isResponseBodyOversized = isOverKeptSize(row.responseBodySize);

  return {
    columns: {
      request_url: row.requestUrl && maskUrlCredentials(row.requestUrl),
      request_headers_file_id: row.requestHeadersFileId,
      response_headers_file_id: row.responseHeadersFileId,
      response_metadata_file_id: row.responseMetadataFileId,
      request_body_file_id: isRequestBodyOversized ? null : row.requestBodyFileId,
      response_body_file_id: isResponseBodyOversized ? null : row.responseBodyFileId,
      is_request_body_dropped: row.isRequestBodyDropped || Number(isRequestBodyOversized),
      is_response_body_dropped: row.isResponseBodyDropped || Number(isResponseBodyOversized),
      ...written
    },
    writtenFileIds: Object.values(written),
    replacedFileIds: [
      ...rewrites.map(({ key }) => row[key]),
      isRequestBodyOversized && row.requestBodyFileId,
      isResponseBodyOversized && row.responseBodyFileId
    ]
  };
};

module.exports = { sanitizeLog };
