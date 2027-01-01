-- One invoice per submitted form: the form carries a request id, so a double click, a retry or a resent request
-- cannot record the same invoice twice.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS request_id text;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_request_id ON invoices (request_id) WHERE request_id IS NOT NULL;
