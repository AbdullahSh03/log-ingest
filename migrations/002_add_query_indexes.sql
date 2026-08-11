-- GET /logs?service=&level=  (ORDER BY timestamp DESC, id DESC LIMIT n)
-- At 1M rows, the timestamp index + filter scanned the whole table when the
-- pair missed (316ms). This index answers with an Index Cond in <1ms.
-- Leftmost prefix also covers service-only filters.
CREATE INDEX logs_service_level_timestamp_id_idx
    ON logs (service, level, timestamp DESC, id DESC);
