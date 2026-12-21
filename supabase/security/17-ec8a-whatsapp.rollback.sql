-- Disconnect GREEN-API from this webhook first. Drop only an unused test installation.
BEGIN;
LOCK TABLE public.ec8a_whatsapp_messages, public.ec8a_whatsapp_connections IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ec8a_whatsapp_messages)
    OR EXISTS (SELECT 1 FROM public.ec8a_whatsapp_connections)
    OR EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'ec8a-whatsapp-tests') THEN
    RAISE EXCEPTION 'Archive the EC8A WhatsApp test data before removing the installation';
  END IF;
END;
$$;
DELETE FROM storage.buckets WHERE id = 'ec8a-whatsapp-tests';
DROP FUNCTION public.ec8a_whatsapp_enqueue(text, text, jsonb);
DROP TABLE public.ec8a_whatsapp_messages, public.ec8a_whatsapp_connections;
COMMIT;
