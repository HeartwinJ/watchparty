-- The database as each released schema version made it, with a few rows: a frozen copy, so the migration tests start
-- from what's really out there. When a migration is added to server/utils/db.ts, add its version at the end. Never
-- change an earlier one.

-- version 1
CREATE TABLE rooms (
  roomId TEXT PRIMARY KEY,
  data TEXT,
  lastUpdateTime INTEGER NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE TABLE subtitles (
  hash TEXT PRIMARY KEY,
  data BLOB NOT NULL,
  expiresAt INTEGER NOT NULL
);
CREATE INDEX subtitles_expiresAt ON subtitles (expiresAt);
INSERT INTO rooms VALUES ('/movie-night', '{"video":"https://example.com/a.mp4","videoTS":12,"chat":[],"watchlist":[{"id":"saved-1","kind":"title","type":"movie","catalogId":"tt0111161","title":"Film","year":1994,"poster":null,"addedAt":5},{"id":"saved-2","kind":"link","type":null,"catalogId":null,"title":"Clip","year":null,"poster":null,"url":"https://example.com/clip.mp4","addedAt":6}]}', 1000, 900);
INSERT INTO rooms VALUES ('/never-saved', NULL, 1000, 900);
INSERT INTO subtitles VALUES ('abc', x'1f8b08', 4102444800000);

-- version 2
CREATE TABLE subtitle_offsets (
  videoKey TEXT PRIMARY KEY,
  offset REAL NOT NULL,
  updatedAt INTEGER NOT NULL
);
INSERT INTO subtitle_offsets (videoKey, offset, updatedAt) VALUES ('yt:abc', -1.5, 1000);

-- version 3
CREATE TABLE history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roomId TEXT NOT NULL,
  itemKey TEXT NOT NULL,
  groupKey TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  poster TEXT,
  meta TEXT,
  url TEXT NOT NULL,
  position REAL NOT NULL,
  duration REAL,
  finished INTEGER NOT NULL DEFAULT 0,
  updatedAt INTEGER NOT NULL,
  UNIQUE (roomId, itemKey)
);
CREATE INDEX history_updatedAt ON history (updatedAt);
INSERT INTO history (roomId, itemKey, groupKey, kind, title, url, position, duration, finished, updatedAt) VALUES ('/movie-night', 'k', 'g', 'url', 'a.mp4', 'https://example.com/a.mp4', 12, 100, 0, 1000);

-- version 4
ALTER TABLE subtitle_offsets ADD COLUMN scale REAL NOT NULL DEFAULT 1;

-- version 5
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  passwordHash TEXT NOT NULL,
  platformOwner INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  sessionEpoch INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL
);
CREATE TABLE invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tokenHash TEXT NOT NULL UNIQUE,
  createdBy TEXT,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  usedAt INTEGER,
  usedBy TEXT
);
ALTER TABLE rooms ADD COLUMN hostUserId TEXT NOT NULL DEFAULT 'owner';
CREATE INDEX rooms_hostUserId ON rooms (hostUserId);
INSERT INTO users (id, username, passwordHash, platformOwner, disabled, sessionEpoch, createdAt) VALUES ('owner', 'admin', 'scrypt$x', 1, 0, 3, 1000), ('sam1', 'Sam', 'scrypt$y', 0, 1, 2, 1000);
INSERT INTO invites (tokenHash, createdBy, createdAt, expiresAt) VALUES ('hash', 'owner', 1000, 2000);
UPDATE rooms SET hostUserId = 'sam1' WHERE roomId = '/movie-night';

-- version 6
CREATE TABLE usage_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roomId TEXT NOT NULL,
  userId TEXT,
  guestId TEXT,
  displayName TEXT,
  joinedAt INTEGER NOT NULL,
  leftAt INTEGER,
  updatedAt INTEGER NOT NULL,
  watchedSeconds REAL NOT NULL DEFAULT 0
);
CREATE INDEX usage_sessions_joinedAt ON usage_sessions (joinedAt);
CREATE INDEX usage_sessions_room ON usage_sessions (roomId, joinedAt);
CREATE INDEX usage_sessions_user ON usage_sessions (userId, joinedAt);
CREATE INDEX usage_sessions_open ON usage_sessions (leftAt) WHERE leftAt IS NULL;
CREATE TABLE usage_plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roomId TEXT NOT NULL,
  userId TEXT,
  title TEXT NOT NULL,
  episode TEXT,
  startedAt INTEGER NOT NULL
);
CREATE INDEX usage_plays_startedAt ON usage_plays (startedAt);
CREATE INDEX usage_plays_room ON usage_plays (roomId, startedAt);
CREATE INDEX usage_plays_user ON usage_plays (userId, startedAt);
CREATE TABLE usage_room_days (
  roomId TEXT NOT NULL,
  day TEXT NOT NULL,
  peakViewers INTEGER NOT NULL,
  PRIMARY KEY (roomId, day)
);
CREATE INDEX usage_room_days_day ON usage_room_days (day);
CREATE TABLE password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tokenHash TEXT NOT NULL UNIQUE,
  userId TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  expiresAt INTEGER NOT NULL,
  usedAt INTEGER
);
CREATE INDEX password_resets_userId ON password_resets (userId);
INSERT INTO usage_sessions (roomId, userId, joinedAt, leftAt, updatedAt, watchedSeconds) VALUES ('/movie-night', 'sam1', 1000, 2000, 2000, 60);
INSERT INTO usage_plays (roomId, userId, title, startedAt) VALUES ('/movie-night', 'sam1', 'a.mp4', 1000);
INSERT INTO usage_room_days VALUES ('/movie-night', '2026-01-01', 2);
INSERT INTO password_resets (tokenHash, userId, createdAt, expiresAt) VALUES ('reset', 'sam1', 1000, 2000);

-- version 7
CREATE TABLE account_rooms (
  userId TEXT NOT NULL,
  roomId TEXT NOT NULL,
  lastJoinedAt INTEGER NOT NULL,
  PRIMARY KEY (userId, roomId)
);
CREATE INDEX account_rooms_roomId ON account_rooms (roomId);
INSERT INTO account_rooms VALUES ('owner', '/movie-night', 1000);

-- version 8
CREATE TABLE taste_swipes (
  userId TEXT NOT NULL,
  itemId TEXT NOT NULL,
  type TEXT NOT NULL,
  vote TEXT NOT NULL,
  genres TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (userId, itemId)
);
INSERT INTO taste_swipes VALUES ('sam1', 'tt0111161', 'movie', 'yes', '["Drama"]', 1000);

-- version 9
ALTER TABLE users ADD COLUMN maxRooms INTEGER;
ALTER TABLE invites ADD COLUMN note TEXT;
ALTER TABLE rooms ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actorId TEXT,
  roomId TEXT,
  targetUserId TEXT,
  ip TEXT,
  detail TEXT
);
CREATE INDEX audit_events_at ON audit_events (at);
CREATE INDEX audit_events_kind ON audit_events (kind, at);
INSERT INTO audit_events (at, kind, actorId) VALUES (1000, 'invite.created', 'owner');
UPDATE rooms SET pinned = 1 WHERE roomId = '/movie-night';
UPDATE users SET maxRooms = 7 WHERE id = 'sam1';
UPDATE invites SET note = 'for Kim';

-- version 10
CREATE INDEX history_room ON history (roomId, updatedAt);
CREATE TABLE series_progress (
  userId TEXT NOT NULL,
  seriesId TEXT NOT NULL,
  episodeId TEXT NOT NULL,
  title TEXT NOT NULL,
  poster TEXT,
  meta TEXT NOT NULL,
  url TEXT NOT NULL,
  season INTEGER,
  episode INTEGER NOT NULL,
  position REAL NOT NULL,
  duration REAL,
  finished INTEGER NOT NULL DEFAULT 0,
  updatedAt INTEGER NOT NULL,
  PRIMARY KEY (userId, seriesId)
);
INSERT INTO series_progress (userId, seriesId, episodeId, title, meta, url, episode, position, updatedAt) VALUES ('sam1', 'meta:tt1', 'tt1:1:2', 'Show', '{}', 'https://example.com/e.mp4', 2, 30, 1000);

-- version 11
CREATE TABLE watchlist (
    id TEXT PRIMARY KEY,
    userId TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    type TEXT,
    catalogId TEXT,
    title TEXT NOT NULL,
    year INTEGER,
    poster TEXT,
    url TEXT,
    addedAt INTEGER NOT NULL
  );
  CREATE INDEX watchlist_user ON watchlist (userId, position);
UPDATE rooms SET data = '{"video":"https://example.com/a.mp4","videoTS":12,"chat":[]}' WHERE roomId = '/movie-night';
INSERT INTO watchlist (id, userId, position, kind, title, url, addedAt) VALUES ('saved-3', 'sam1', 0, 'link', 'Clip', 'https://example.com/clip.mp4', 6);

-- version 12
CREATE TABLE ended_sessions (
  sid TEXT PRIMARY KEY,
  expiresAt INTEGER NOT NULL
);
INSERT INTO ended_sessions VALUES ('sid', 4102444800000);
