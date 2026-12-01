# Arcade trên Cloudflare (free)

Từ 01/12/2026 năm domain `play|castle|rumba|queens|drop.bomclaw.org` chạy trên Cloudflare Workers,
KHÔNG còn cần Mac. (`tank.bomclaw.org` đã chạy trên Worker riêng `tank-battle-90` từ 13/11.)

- 5 Worker `arcade-{play,castle,rumba,queens,drop}` — cùng `src/worker.ts`, mỗi Worker static assets riêng
  (file tĩnh không tính vào hạn mức request free). Worker chỉ chạy cho `/v1/*`, `/ws`, `/health`, `/g/u-*`.
- D1 `arcade` (`schema.sql`) thay Postgres + Redis. Durable Object `GameNode` (khai báo ở `arcade-play`,
  các Worker khác trỏ `script_name`) — một bản mỗi game, giữ mọi phòng realtime + ghép trận.
- Gắn domain bằng **Worker route** (không đổi DNS): request tới Worker trước, tunnel Mac không còn nhận.

## Deploy
```bash
export CLOUDFLARE_API_TOKEN=…  CLOUDFLARE_ACCOUNT_ID=317ac219ddbf393e697237e3a5aee1e4
node packages/cloud/build.mjs --routes        # bỏ --routes = chỉ *.workers.dev
for w in arcade-play arcade-castle arcade-rumba arcade-queens arcade-drop; do
  npx wrangler@4 deploy -c "$PWD/packages/cloud/dist/$w/wrangler.json"; done
node packages/cloud/test/smoke.mjs https://arcade-play.lequidon-1993.workers.dev   # ghi dữ liệu test vào D1 thật!
python3 castle/test/online_e2e.py https://castle.bomclaw.org/
```
Sửa file game (castle/…, rumba/…) => phải build + deploy lại (assets không còn đọc từ đĩa).
Sửa `castle/server/room.js` => build lại để sinh `src/rooms.gen.js`. Deploy `arcade-play` làm rớt phòng đang chơi.
Secret: `JWT_SECRET` (cùng giá trị `.env` của Mac để token cũ của người chơi vẫn dùng được).

## Rollback về Mac
Platform Mac (pm2 `arcade`, :8090) và tunnel vẫn giữ nguyên. Build lại KHÔNG có `--routes` rồi deploy
5 Worker -> request rơi lại về tunnel -> Mac. Lưu ý dữ liệu mới ghi trên D1 sẽ không có trên Postgres.

## Khác bản Mac
- Không có timeout cứng cho hook room module (Workers không có `node:vm`); chỉ chạy module của chính mình.
- Kinh tế castle dùng compare-and-swap (`rev` + trigger `_cas`) trong `db.batch()` thay advisory lock.
- Telemetry `events` ghi D1, chưa gửi Google Analytics (Mac cũng chưa cấu hình GA). `/metrics` bỏ.
- Hạn mức free: Workers 100k request/ngày (chỉ API), D1 5M đọc/ngày, DO 13k GB-s/ngày.
