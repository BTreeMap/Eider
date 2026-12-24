-- ms. When newest challenge that passkey answered was issued.
ALTER TABLE credentials ADD COLUMN last_challenge bigint NOT NULL DEFAULT 0;
