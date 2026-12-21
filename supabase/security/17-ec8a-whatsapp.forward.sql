BEGIN;

CREATE TABLE public.ec8a_whatsapp_connections (
  instance_id text PRIMARY KEY CHECK (instance_id ~ '^[0-9]{6,20}$'),
  state_id integer NOT NULL UNIQUE CHECK (state_id BETWEEN 1 AND 99),
  api_url text NOT NULL,
  phone text NOT NULL,
  credentials text NOT NULL,
  shared_group_monitor boolean NOT NULL DEFAULT false,
  connected boolean NOT NULL DEFAULT false
);

CREATE TABLE public.ec8a_whatsapp_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id text NOT NULL REFERENCES public.ec8a_whatsapp_connections (instance_id),
  provider_message_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  message jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz NOT NULL DEFAULT '-infinity',
  reply_text text,
  replied_at timestamptz,
  failure text,
  draft jsonb,
  draft_status text CHECK (draft_status IN ('pending', 'needs_review', 'confirmed', 'replaced')),
  matched_agent_id uuid,
  test_reference text GENERATED ALWAYS AS ('R-' || upper(left(replace(id::text, '-', ''), 16))) STORED UNIQUE,
  UNIQUE (instance_id, provider_message_id)
);

CREATE INDEX ec8a_whatsapp_messages_received_idx
  ON public.ec8a_whatsapp_messages (instance_id, received_at DESC);

ALTER TABLE public.ec8a_whatsapp_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ec8a_whatsapp_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ec8a_whatsapp_connections, public.ec8a_whatsapp_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ec8a_whatsapp_connections, public.ec8a_whatsapp_messages TO service_role;

CREATE FUNCTION public.ec8a_whatsapp_enqueue(p_instance_id text, p_message_id text, p_message jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE queued uuid;
BEGIN
  -- Serialize admission for a test instance so concurrent retries share the same limit.
  PERFORM 1 FROM public.ec8a_whatsapp_connections WHERE instance_id = p_instance_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.ec8a_whatsapp_messages
    WHERE instance_id = p_instance_id AND received_at > now() - interval '1 hour') >= 120 THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ec8a_whatsapp_messages (instance_id, provider_message_id, message)
  VALUES (p_instance_id, p_message_id, p_message)
  ON CONFLICT (instance_id, provider_message_id) DO NOTHING
  RETURNING id INTO queued;
  RETURN queued;
END;
$$;
REVOKE ALL ON FUNCTION public.ec8a_whatsapp_enqueue(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ec8a_whatsapp_enqueue(text, text, jsonb) TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('ec8a-whatsapp-tests', 'ec8a-whatsapp-tests', false, 3000000, ARRAY['image/jpeg', 'image/png', 'image/webp']);

COMMIT;
