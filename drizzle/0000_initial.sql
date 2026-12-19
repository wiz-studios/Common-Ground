CREATE TABLE sessions (id TEXT PRIMARY KEY, topic TEXT NOT NULL, seen INTEGER NOT NULL, queued INTEGER NOT NULL, room TEXT, ended INTEGER NOT NULL DEFAULT 0, ack INTEGER NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE INDEX sessions_queue ON sessions(topic,ended,room,queued);
--> statement-breakpoint
CREATE INDEX sessions_room ON sessions(room);
--> statement-breakpoint
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, sender TEXT NOT NULL, nonce TEXT NOT NULL, message TEXT NOT NULL, ts INTEGER NOT NULL, UNIQUE(sender,nonce));
--> statement-breakpoint
CREATE INDEX messages_room ON messages(room,id);
--> statement-breakpoint
CREATE INDEX messages_sender ON messages(sender,ts);
--> statement-breakpoint
CREATE TABLE reports (reporter TEXT NOT NULL, peer TEXT NOT NULL, room TEXT PRIMARY KEY, reason TEXT NOT NULL, ts INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX reports_peer ON reports(peer);
