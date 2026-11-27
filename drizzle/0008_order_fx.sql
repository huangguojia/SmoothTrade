CREATE TABLE fx_rate_cache (pair TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL);
CREATE TABLE order_fx_locks (
 order_key TEXT PRIMARY KEY NOT NULL,
 order_no TEXT NOT NULL,
 distributor TEXT NOT NULL,
 locked_at TEXT NOT NULL,
 username TEXT NOT NULL,
 snapshot TEXT NOT NULL
);
