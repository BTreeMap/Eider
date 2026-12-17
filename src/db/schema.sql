CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY,
    recovery_verifier bytea NOT NULL,
    recovery_wrapped_dek bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS credentials (
    id bytea PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id),
    passkey jsonb NOT NULL,
    wrapped_dek bytea NOT NULL,
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS credentials_user ON credentials (user_id);

CREATE TABLE IF NOT EXISTS items (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id),
    item_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    ciphertext bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, item_id, version)
);

CREATE INDEX IF NOT EXISTS items_user_seq ON items (user_id, seq);

CREATE OR REPLACE FUNCTION eider_forbid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% on % is forbidden', TG_OP, TG_TABLE_NAME;
END
$$;

CREATE OR REPLACE TRIGGER items_append_only BEFORE UPDATE OR DELETE ON items
    FOR EACH ROW EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER credentials_no_delete BEFORE DELETE ON credentials
    FOR EACH ROW EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER users_no_delete BEFORE DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION eider_forbid();

CREATE OR REPLACE TRIGGER items_no_truncate BEFORE TRUNCATE ON items
    FOR EACH STATEMENT EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER credentials_no_truncate BEFORE TRUNCATE ON credentials
    FOR EACH STATEMENT EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER users_no_truncate BEFORE TRUNCATE ON users
    FOR EACH STATEMENT EXECUTE FUNCTION eider_forbid();
