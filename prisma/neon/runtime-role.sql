BEGIN;
CREATE ROLE jobhunter_app LOGIN;
GRANT USAGE ON SCHEMA public TO jobhunter_app;
GRANT SELECT, INSERT, UPDATE ON public."Account", public."CatalogCollection" TO jobhunter_app;
GRANT SELECT, INSERT, DELETE ON public."AccountSession" TO jobhunter_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."AccountResume", public."CatalogJob" TO jobhunter_app;
COMMIT;
