CREATE TABLE safety_notes (
  id TEXT PRIMARY KEY, note TEXT NOT NULL CHECK(length(note) BETWEEN 1 AND 400),
  ts INTEGER NOT NULL, reviewed_at INTEGER
);
--> statement-breakpoint
CREATE INDEX safety_notes_queue ON safety_notes(reviewed_at,ts);
--> statement-breakpoint
CREATE INDEX safety_notes_time ON safety_notes(ts);
