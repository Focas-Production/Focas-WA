-- Keep profiles.email in step with auth.users.email.
--
-- An email change goes through Supabase Auth (updateUser({ email }) →
-- confirmation link). Once confirmed, auth.users.email changes but
-- profiles.email — which the app shows in Settings, the header and
-- team lists — was never updated, so the old address stuck around.

CREATE OR REPLACE FUNCTION public.sync_profile_email()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.email IS NOT NULL AND NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.profiles
       SET email = NEW.email,
           updated_at = NOW()
     WHERE user_id = NEW.id;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- Never block an auth update because of the profile mirror.
  RAISE WARNING 'Failed to sync profile email for user %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.sync_profile_email() OWNER TO postgres;

DROP TRIGGER IF EXISTS on_auth_user_email_updated ON auth.users;
CREATE TRIGGER on_auth_user_email_updated
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.sync_profile_email();

-- Backfill: fix profiles whose email already drifted.
UPDATE public.profiles p
   SET email = u.email,
       updated_at = NOW()
  FROM auth.users u
 WHERE p.user_id = u.id
   AND u.email IS NOT NULL
   AND p.email IS DISTINCT FROM u.email;
