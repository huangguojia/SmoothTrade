-- @destructive: move warehouse identities and active sessions into the supplier registry; keep stock and historical audit records.
ALTER TABLE supplier_accounts ADD COLUMN supplier_type TEXT NOT NULL DEFAULT 'external'
  CHECK (supplier_type IN ('external', 'self_operated'));
--> statement-breakpoint
INSERT INTO supplier_accounts(id, username, name, password_hash, status, created_at, updated_at, supplier_type)
SELECT 'warehouse:' || (account.value->>'$.id'), account.value->>'$.username', account.value->>'$.name',
       account.value->>'$.passwordHash', account.value->>'$.status', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'self_operated'
FROM app_state, json_each(payload, '$.systemUsers') AS account
WHERE app_state.id=1 AND account.value->>'$.role'='自营仓';
--> statement-breakpoint
INSERT INTO supplier_sessions(token_hash, supplier_id, expires_at)
SELECT s.token_hash, a.id, s.expires_at
FROM sessions s JOIN supplier_accounts a ON a.username=s.username
WHERE s.role='warehouse' AND a.supplier_type='self_operated' AND a.status='正常';
--> statement-breakpoint
UPDATE app_state SET payload=json_set(payload, '$.systemUsers', json((
  SELECT json_group_array(json(account.value)) FROM json_each(payload, '$.systemUsers') AS account
  WHERE account.value->>'$.role' IS NOT '自营仓'
))), version=version+1, updated_at=CURRENT_TIMESTAMP, updated_by='migration:0028'
WHERE id=1 AND EXISTS (
  SELECT 1 FROM json_each(payload, '$.systemUsers') AS account WHERE account.value->>'$.role'='自营仓'
);
--> statement-breakpoint
CREATE TABLE sessions_internal_and_distributor (
  token_hash TEXT PRIMARY KEY, username TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operations','finance','distributor')),
  distributor_id TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO sessions_internal_and_distributor SELECT * FROM sessions WHERE role<>'warehouse';
--> statement-breakpoint
DROP TABLE sessions;
--> statement-breakpoint
ALTER TABLE sessions_internal_and_distributor RENAME TO sessions;
--> statement-breakpoint
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
