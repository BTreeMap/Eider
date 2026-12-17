CREATE TABLE IF NOT EXISTS credentials (
    id bytea PRIMARY KEY,
    user_id uuid NOT NULL,
    passkey jsonb NOT NULL,
    wrapped_dek bytea NOT NULL,
    label text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS credentials_user ON credentials (user_id);

CREATE TABLE IF NOT EXISTS items (
    seq bigint GENERATED ALWAYS AS IDENTITY,
    user_id uuid NOT NULL,
    item_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    ciphertext bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, seq),
    UNIQUE (user_id, item_id, version)
);

CREATE OR REPLACE FUNCTION eider_forbid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION '% on % is forbidden', TG_OP, TG_TABLE_NAME;
END
$$;

CREATE OR REPLACE TRIGGER items_append_only BEFORE UPDATE OR DELETE ON items
    FOR EACH ROW EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER credentials_no_delete BEFORE DELETE ON credentials
    FOR EACH ROW EXECUTE FUNCTION eider_forbid();

CREATE OR REPLACE TRIGGER items_no_truncate BEFORE TRUNCATE ON items
    FOR EACH STATEMENT EXECUTE FUNCTION eider_forbid();
CREATE OR REPLACE TRIGGER credentials_no_truncate BEFORE TRUNCATE ON credentials
    FOR EACH STATEMENT EXECUTE FUNCTION eider_forbid();
