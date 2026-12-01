BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jobhunter_app') THEN
    CREATE ROLE jobhunter_app LOGIN;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO jobhunter_app;
GRANT SELECT, INSERT, UPDATE ON public."Account", public."CatalogCollection" TO jobhunter_app;
GRANT SELECT, INSERT, DELETE ON public."AccountSession" TO jobhunter_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."AccountResume", public."CatalogJob", public."CatalogApplication", public."AccountResumeVersion", public."CatalogRun" TO jobhunter_app;
COMMIT;
