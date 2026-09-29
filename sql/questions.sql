-- Run against an explicitly exported conversation. All dates are export-local.
-- Which days contain the most messages?
SELECT * FROM daily_activity ORDER BY messages DESC,archive_date LIMIT 20;
-- Which retained records have several source origins?
SELECT m.message_id,m.wall_time,m.sender,count(*) AS source_origins
FROM messages m JOIN origins o USING(message_id)
GROUP BY m.message_id HAVING count(*)>1 ORDER BY m.wall_time;
-- Does every source record have an origin in the retained dataset?
SELECT * FROM source_quality WHERE record_count<>origin_count OR unresolved_count<>unresolved_groups;
-- What raw source groups were excluded from normal reading?
SELECT s.title,u.code,u.start_line,u.end_line,u.raw_text
FROM unresolved u JOIN sources s USING(source_id) ORDER BY s.title,u.start_line;
