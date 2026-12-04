-- Record the R-07 effective time once. Order dates supplied by buyers never select the policy.
CREATE TABLE channel_prepaid_cutover (
  id INTEGER PRIMARY KEY CHECK (id=1),
  starts_at INTEGER NOT NULL
);
INSERT INTO channel_prepaid_cutover VALUES (1, unixepoch());
