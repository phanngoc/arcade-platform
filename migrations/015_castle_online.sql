-- 015_castle_online — Castle Busters có thêm Đấu Online 1v1 (server-authoritative).
-- mode vẫn 'offline': chiến dịch đấu máy chơi không cần mạng và điểm do client nộp
-- như cũ. `rooms: true` bảo platform nạp castle/server/room.js để có thêm phòng
-- realtime; ghép trận bằng lệnh `quick` của gateway.
update games
   set manifest = jsonb_set(manifest, '{runtime}',
         coalesce(manifest->'runtime', '{}'::jsonb) || '{"rooms":true,"tick_rate":30,"max_players":2,"reconnect_window_sec":30,"idle_timeout_sec":60}'::jsonb, true)
 where id = 'castle';
