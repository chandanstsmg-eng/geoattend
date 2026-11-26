-- Rollback of 040_stored_objects. Deletes every photo kept in the database: move them to another driver first
-- (or accept losing them), and set STORAGE_DRIVER back to local or s3 before running this.
DROP TABLE IF EXISTS stored_objects;
DELETE FROM schema_migrations WHERE version = '040_stored_objects';
