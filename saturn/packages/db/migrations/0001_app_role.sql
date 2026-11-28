-- Application role (NOLOGIN in development). Production provisioning grants it
-- LOGIN credentials out of band; migrations only own its privileges.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'saturn_app') THEN
    CREATE ROLE saturn_app NOLOGIN;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO saturn_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, users, memberships TO saturn_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_log TO saturn_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM saturn_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON SEQUENCE audit_log_id_seq TO saturn_app;
