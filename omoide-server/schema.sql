-- ケセラ「みんなの思い出」用のデータ置き場（Cloudflare D1）
CREATE TABLE IF NOT EXISTS posts (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  nick      TEXT NOT NULL,
  title     TEXT NOT NULL,
  body      TEXT NOT NULL,
  created   INTEGER NOT NULL,          -- 投稿した時刻（ミリ秒）
  likes     INTEGER NOT NULL DEFAULT 0, -- 「わかる」の数
  reports   INTEGER NOT NULL DEFAULT 0, -- 通報の数
  hidden    INTEGER NOT NULL DEFAULT 0, -- 1 = 非表示
  tokhash   TEXT NOT NULL              -- 投稿者が自分で消すための、合い札（の暗号化したもの）
);
CREATE INDEX IF NOT EXISTS idx_posts_vis ON posts (hidden, id DESC);
