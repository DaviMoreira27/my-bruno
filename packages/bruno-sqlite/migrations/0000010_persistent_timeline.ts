export const up = (): string => {
  return `
    ALTER TABLE timeline_entries ADD COLUMN item_path TEXT;

    CREATE INDEX timeline_entries_path_idx
      ON timeline_entries (item_path, created_at);
    CREATE INDEX timeline_entries_created_idx
      ON timeline_entries (created_at);

    ALTER TABLE request_logs ADD COLUMN auth_header_name TEXT;
    ALTER TABLE request_logs ADD COLUMN is_request_body_dropped INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE request_logs ADD COLUMN is_response_body_dropped INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE request_logs ADD COLUMN sanitized_at INTEGER;
  `;
};

export const down = (): string => {
  return `
    ALTER TABLE request_logs DROP COLUMN sanitized_at;
    ALTER TABLE request_logs DROP COLUMN is_response_body_dropped;
    ALTER TABLE request_logs DROP COLUMN is_request_body_dropped;
    ALTER TABLE request_logs DROP COLUMN auth_header_name;

    DROP INDEX timeline_entries_created_idx;
    DROP INDEX timeline_entries_path_idx;

    ALTER TABLE timeline_entries DROP COLUMN item_path;
  `;
};
