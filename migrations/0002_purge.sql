-- Rows stay append-only, with one exception: `eider users delete` names one user in eider.purge for its
-- transaction, and only that user's rows can be deleted. UPDATE and TRUNCATE stay forbidden.
CREATE OR REPLACE FUNCTION eider_forbid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.user_id::text = current_setting('eider.purge', true) THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE EXCEPTION '% on % is forbidden', TG_OP, TG_TABLE_NAME;
END
$$;
