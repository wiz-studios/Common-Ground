ALTER TABLE sessions ADD COLUMN browser TEXT;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN typing_until INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE INDEX sessions_active ON sessions(ended,seen);
--> statement-breakpoint
ALTER TABLE reports ADD COLUMN reviewed_at INTEGER;
--> statement-breakpoint
CREATE INDEX reports_queue ON reports(reviewed_at,ts);
--> statement-breakpoint
CREATE TABLE blocks (
  a TEXT NOT NULL, b TEXT NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY(a,b), CHECK(a<=b)
);
--> statement-breakpoint
CREATE INDEX blocks_time ON blocks(ts);
--> statement-breakpoint
CREATE TABLE chat_metrics (
  room TEXT PRIMARY KEY, started INTEGER NOT NULL, wait_ms INTEGER NOT NULL,
  finished INTEGER
);
--> statement-breakpoint
CREATE INDEX metrics_started ON chat_metrics(started);
--> statement-breakpoint
CREATE INDEX metrics_open ON chat_metrics(room) WHERE finished IS NULL;
--> statement-breakpoint
CREATE TABLE activity (
  actor TEXT NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX activity_window ON activity(actor,kind,ts);
--> statement-breakpoint
CREATE INDEX activity_time ON activity(ts);
--> statement-breakpoint
CREATE TRIGGER accepted_message AFTER INSERT ON messages BEGIN
  INSERT INTO activity(actor,kind,ts)
    SELECT COALESCE(browser,id),'send',NEW.ts FROM sessions WHERE id=NEW.sender;
  UPDATE sessions SET typing_until=0 WHERE id=NEW.sender AND room=NEW.room;
END;
