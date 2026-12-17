CREATE TABLE IF NOT EXISTS reports (
 day TEXT NOT NULL,
 build TEXT NOT NULL,
 kind TEXT NOT NULL,
 error TEXT NOT NULL,
 location TEXT NOT NULL,
 sample TEXT NOT NULL,
 hits INTEGER NOT NULL DEFAULT 1,
 last_seen INTEGER NOT NULL,
 resolved INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY (day, build, kind, error, location)
);
