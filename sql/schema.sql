-- Export-local wall times are deliberately stored as text without a UTC suffix.
CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sources (
    source_id TEXT PRIMARY KEY, title TEXT NOT NULL, filename TEXT NOT NULL,
    sha256 TEXT NOT NULL CHECK(length(sha256)=64), byte_count INTEGER NOT NULL CHECK(byte_count>=0),
    encoding TEXT NOT NULL, requested_date_order TEXT NOT NULL, resolved_date_order TEXT NOT NULL,
    line_count INTEGER NOT NULL CHECK(line_count>=0), record_count INTEGER NOT NULL CHECK(record_count>=0),
    unresolved_count INTEGER NOT NULL CHECK(unresolved_count>=0)
);
CREATE TABLE messages (
    message_id TEXT PRIMARY KEY, wall_time TEXT NOT NULL CHECK(length(wall_time)=19),
    time_precision TEXT NOT NULL CHECK(time_precision IN ('minute','second')),
    kind TEXT NOT NULL CHECK(kind IN ('message','system')), sender TEXT NOT NULL,
    message_text TEXT NOT NULL, attachment_names_json TEXT NOT NULL,
    media_omitted INTEGER NOT NULL CHECK(media_omitted IN (0,1))
);
CREATE TABLE origins (
    message_id TEXT NOT NULL REFERENCES messages(message_id),
    source_id TEXT NOT NULL REFERENCES sources(source_id),
    start_line INTEGER NOT NULL CHECK(start_line>0), end_line INTEGER NOT NULL CHECK(end_line>=start_line),
    PRIMARY KEY(message_id,source_id,start_line)
);
CREATE TABLE unresolved (
    source_id TEXT NOT NULL REFERENCES sources(source_id), code TEXT NOT NULL,
    start_line INTEGER NOT NULL CHECK(start_line>0), end_line INTEGER NOT NULL CHECK(end_line>=start_line),
    raw_text TEXT NOT NULL, PRIMARY KEY(source_id,start_line)
);
CREATE INDEX messages_time ON messages(wall_time);
CREATE INDEX messages_sender_time ON messages(sender,wall_time);
CREATE INDEX origins_source ON origins(source_id);
CREATE VIEW daily_activity AS
    SELECT substr(wall_time,1,10) AS archive_date, count(*) AS messages,
           count(DISTINCT sender) AS participants
    FROM messages WHERE kind='message' GROUP BY archive_date;
CREATE VIEW participant_activity AS
    SELECT sender,count(*) AS messages,min(wall_time) AS first_message,max(wall_time) AS last_message
    FROM messages WHERE kind='message' GROUP BY sender;
CREATE VIEW source_quality AS
    SELECT s.source_id,s.title,s.record_count,s.unresolved_count,
           (SELECT count(*) FROM origins o WHERE o.source_id=s.source_id) AS origin_count,
           (SELECT count(*) FROM unresolved u WHERE u.source_id=s.source_id) AS unresolved_groups
    FROM sources s;
