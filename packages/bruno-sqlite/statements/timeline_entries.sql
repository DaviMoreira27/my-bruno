-- name: insert_timeline_entry :exec
INSERT INTO timeline_entries (request_log_id, workspace_uid, collection_uid, item_uid, item_path, created_at, updated_at)
VALUES (@request_log_id, @workspace_uid, @collection_uid, @item_uid, @item_path, @created_at, @created_at)
ON CONFLICT (request_log_id) DO NOTHING;

-- name: list_timeline_entries :many
SELECT
  request_logs.request_uid AS requestUid,
  timeline_entries.item_uid AS itemUid,
  request_logs.request_method AS method,
  request_logs.request_url AS url,
  request_logs.response_status AS status,
  request_logs.response_status_text AS statusText,
  request_logs.response_size AS size,
  request_logs.round_trip_ms AS duration,
  timeline_entries.created_at AS createdAt,
  timeline_entries.id AS entryId
FROM timeline_entries
JOIN request_logs ON request_logs.id = timeline_entries.request_log_id
WHERE timeline_entries.collection_uid = @collection_uid AND timeline_entries.item_uid = @item_uid
ORDER BY timeline_entries.created_at DESC, timeline_entries.id DESC
LIMIT @limit OFFSET @offset;

-- name: get_timeline_entry :one
SELECT
  request_logs.request_uid AS requestUid,
  timeline_entries.item_uid AS itemUid,
  request_logs.request_method AS method,
  request_logs.request_url AS url,
  request_logs.response_status AS status,
  request_logs.response_status_text AS statusText,
  request_logs.response_size AS size,
  request_logs.round_trip_ms AS duration,
  timeline_entries.created_at AS createdAt,
  timeline_entries.id AS entryId
FROM request_logs
JOIN timeline_entries ON timeline_entries.request_log_id = request_logs.id
WHERE request_logs.request_uid = @request_uid
  AND timeline_entries.collection_uid = @collection_uid
  AND timeline_entries.item_uid = @item_uid;

-- name: delete_item_timeline_entries :many
DELETE FROM timeline_entries WHERE collection_uid = @collection_uid AND item_uid = @item_uid
RETURNING request_log_id AS requestLogId;

-- name: delete_workspace_timeline_entries :many
DELETE FROM timeline_entries WHERE workspace_uid = @workspace_uid
RETURNING request_log_id AS requestLogId;

-- name: delete_collection_timeline_entries :many
DELETE FROM timeline_entries WHERE collection_uid = @collection_uid
RETURNING request_log_id AS requestLogId;

-- name: delete_timeline_entries_at_paths :many
DELETE FROM timeline_entries WHERE item_path IN (SELECT value FROM json_each(@item_paths))
RETURNING request_log_id AS requestLogId;

-- name: delete_pathless_timeline_entries :many
DELETE FROM timeline_entries WHERE item_path IS NULL
RETURNING request_log_id AS requestLogId;

-- name: list_excess_timeline_entries :many
SELECT id FROM (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY collection_uid, item_uid ORDER BY created_at DESC, id DESC) AS item_position,
    ROW_NUMBER() OVER (ORDER BY created_at DESC, id DESC) AS position
  FROM timeline_entries
)
WHERE item_position > @max_per_item OR position > @max_total;

-- name: delete_timeline_entries :many
DELETE FROM timeline_entries WHERE id IN (SELECT value FROM json_each(@ids))
RETURNING request_log_id AS requestLogId;

-- name: get_timeline_item_uid :one
SELECT item_uid AS itemUid FROM timeline_entries
WHERE item_path = @item_path
ORDER BY created_at DESC, id DESC
LIMIT 1;

-- name: move_timeline_item :exec
-- Entries already at @to belonged to a request the moved one replaces, so they stop resolving to that path.
UPDATE timeline_entries SET item_path = CASE item_path WHEN @from THEN @to END
WHERE item_path IN (@from, @to);

-- name: set_timeline_items_collection :exec
UPDATE timeline_entries SET collection_uid = @collection_uid
WHERE item_path IN (SELECT value FROM json_each(@item_paths));
