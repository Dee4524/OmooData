-- Piece 2: auth. Full login wall; name + phone/email + password;
-- OTP only for password recovery; no OTP at signup (accepted risk R1,
-- phone verified later before wallet funding / large orders / family admin).
CREATE TABLE users (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL CHECK (char_length(name) >= 2),
  phone             TEXT,  -- +234XXXXXXXXXX
  email             TEXT,  -- lowercased
  password_hash     TEXT NOT NULL,  -- versioned: scrypt$... now, argon2id$... later
  role              TEXT NOT NULL DEFAULT 'customer'
                    CHECK (role IN ('customer','support','admin','owner')),
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','suspended')),
  phone_verified_at TIMESTAMPTZ,
  failed_logins     INT NOT NULL DEFAULT 0,
  locked_until      TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (phone IS NOT NULL OR email IS NOT NULL),
  CHECK (phone IS NULL OR phone ~ '^\+234[789][0-9]{9}$')
);
CREATE UNIQUE INDEX users_phone_unique ON users (phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX users_email_unique ON users (email) WHERE email IS NOT NULL;

CREATE TABLE refresh_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,  -- SHA-256 of token, never the token itself
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);

CREATE TABLE password_resets (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id),
  otp_hash   TEXT NOT NULL,  -- SHA-256 of 6-digit OTP
  expires_at TIMESTAMPTZ NOT NULL,  -- 10 minutes
  attempts   INT NOT NULL DEFAULT 0 CHECK (attempts <= 5),
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user_idx ON password_resets (user_id, created_at DESC);

CREATE TABLE auth_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID REFERENCES users(id),
  event      TEXT NOT NULL,  -- signup/login/login_failed/locked/recovery/reset
  detail     JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
