CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY, name text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  balance_nanos numeric(30,0) NOT NULL DEFAULT 0 CHECK (balance_nanos >= 0),
  reserved_nanos numeric(30,0) NOT NULL DEFAULT 0 CHECK (reserved_nanos >= 0 AND reserved_nanos <= balance_nanos),
  rpm integer NOT NULL DEFAULT 60 CHECK (rpm BETWEEN 1 AND 10000),
  concurrency integer NOT NULL DEFAULT 4 CHECK (concurrency BETWEEN 1 AND 100), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text, role text NOT NULL CHECK (role IN ('owner','customer')),
  customer_id uuid NOT NULL REFERENCES customers(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token text NOT NULL, expires_at timestamptz NOT NULL, touched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_source text NOT NULL DEFAULT 'admin';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
UPDATE users SET email_verified_at=created_at WHERE signup_source='admin' AND email_verified_at IS NULL AND password_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK(purpose IN ('verify','reset')), expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,purpose)
);
CREATE TABLE IF NOT EXISTS auth_mail_outbox (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id), payload_encrypted text,
  expires_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_mail_outbox_pending ON auth_mail_outbox(status,next_attempt_at);
CREATE TABLE IF NOT EXISTS invitations (
  token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL, used_at timestamptz
);
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id), name text NOT NULL,
  prefix text NOT NULL, last4 text NOT NULL, secret_hash text UNIQUE NOT NULL, allowed_models jsonb,
  rpm integer NOT NULL DEFAULT 60 CHECK (rpm BETWEEN 1 AND 10000),
  concurrency integer NOT NULL DEFAULT 4 CHECK (concurrency BETWEEN 1 AND 100),
  budget_nanos numeric(30,0) CHECK (budget_nanos >= 0), revoked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS models (
  id text PRIMARY KEY, label text NOT NULL, kind text NOT NULL CHECK (kind IN ('text','image','video')),
  provider text NOT NULL CHECK (provider IN ('atmorouter','kie')), upstream_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT false, context_length integer NOT NULL DEFAULT 0,
  max_output_tokens integer NOT NULL DEFAULT 8192, capabilities jsonb NOT NULL DEFAULT '{}',
  pricing jsonb NOT NULL DEFAULT '{}', markup_bps integer CHECK (markup_bps BETWEEN 0 AND 1000000),
  current_version uuid, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS pricing_versions (
  id uuid PRIMARY KEY, model_id text NOT NULL REFERENCES models(id), pricing jsonb NOT NULL,
  markup_bps integer, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS requests (
  id text PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id), key_id uuid REFERENCES api_keys(id), user_id uuid REFERENCES users(id),
  model_id text NOT NULL, protocol text NOT NULL, status text NOT NULL DEFAULT 'reserved',
  price_snapshot jsonb NOT NULL, reserved_nanos numeric(30,0) NOT NULL CHECK (reserved_nanos >= 0),
  charged_nanos numeric(30,0), wholesale_nanos numeric(30,0), usage jsonb,
  idempotency_key text, body_hash text NOT NULL, result_encrypted text, error_code text,
  latency_ms integer, overage_nanos numeric(30,0), upstream_request_id text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  UNIQUE(customer_id, protocol, idempotency_key)
);
CREATE INDEX IF NOT EXISTS requests_customer_created ON requests(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS requests_key_created ON requests(key_id, created_at DESC);
ALTER TABLE requests ADD COLUMN IF NOT EXISTS lease_until timestamptz NOT NULL DEFAULT (now()+interval '90 seconds');
CREATE INDEX IF NOT EXISTS requests_execution_lease ON requests(lease_until) WHERE status='reserved';
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id uuid PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id), request_id text REFERENCES requests(id),
  kind text NOT NULL CHECK(kind IN ('credit','charge','adjustment')), amount_nanos numeric(30,0) NOT NULL,
  reference text NOT NULL, reason text NOT NULL, actor_id uuid REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(customer_id, reference)
);
CREATE TABLE IF NOT EXISTS stored_responses (
  id text PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id), model_id text NOT NULL,
  payload_encrypted text NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS media_assets (
  id text PRIMARY KEY, customer_id uuid NOT NULL REFERENCES customers(id), object_key text NOT NULL,
  content_type text NOT NULL, size_bytes bigint NOT NULL, filename text NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS media_jobs (
  id text PRIMARY KEY, request_id text UNIQUE NOT NULL REFERENCES requests(id), customer_id uuid NOT NULL REFERENCES customers(id),
  model_id text NOT NULL, payload_encrypted text NOT NULL, provider_task_id text,
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed','unknown')),
  asset_id text REFERENCES media_assets(id), error_code text, polling_started_at timestamptz,
  lease_until timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_jobs_pending ON media_jobs(status, updated_at);
CREATE TABLE IF NOT EXISTS admin_audit (
  id uuid PRIMARY KEY, actor_id uuid, action text NOT NULL, target text NOT NULL, details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auth_attempts (
  scope text PRIMARY KEY, attempts integer NOT NULL, window_started_at timestamptz NOT NULL
);
