BEGIN;
ALTER TABLE public."Account" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AccountSession" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AccountResume" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."CatalogApplication" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."AccountResumeVersion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."Account", public."AccountSession", public."AccountResume", public."CatalogApplication", public."AccountResumeVersion" FROM PUBLIC, anon, authenticated;
COMMIT;
