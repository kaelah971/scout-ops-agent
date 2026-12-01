// Postgres schema. Canonical, tenant-scoped, append-only where it matters.
// Mirrors section 6 of the PRD. Every table that holds customer data carries project_id
// so a query without a tenant filter is a bug the tests can catch.
export const SCHEMA_SQL = /* sql */ `
create table if not exists workspaces (
  id           text primary key,
  name         text not null,
  owner_email  text not null,
  created_at   timestamptz not null default now()
);

-- Operators. A token identifies a person, so an approval has a name on it rather than
-- "operator". Roles are deliberately small: owner can change who exists and what is deleted.
create table if not exists users (
  id           text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  email        text not null unique,
  name         text,
  role         text not null default 'member',
  token_hash   text unique,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  disabled     boolean not null default false
);
create index if not exists users_workspace on users(workspace_id);

create table if not exists projects (
  id           text primary key,
  workspace_id text not null references workspaces(id) on delete cascade,
  name         text not null,
  status       text not null default 'active',
  created_at   timestamptz not null default now()
);
create index if not exists projects_workspace on projects(workspace_id);

-- Project keys are stored as a SHA-256 hash plus a public prefix. The plaintext is shown
-- once at creation and never persisted, so a database leak cannot be used to send events.
create table if not exists project_keys (
  id          text primary key,
  project_id  text not null references projects(id) on delete cascade,
  prefix      text not null,
  key_hash    text not null unique,
  label       text,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz
);
create index if not exists project_keys_project on project_keys(project_id);

create table if not exists agents (
  id           text primary key,
  project_id   text not null references projects(id) on delete cascade,
  name         text not null,
  runtime_type text not null default 'other',
  runtime_ref  text,
  framework    text,
  status       text not null default 'connected',
  last_seen_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (project_id, name)
);

create table if not exists runs (
  id              text primary key,
  project_id      text not null references projects(id) on delete cascade,
  agent_id        text not null references agents(id) on delete cascade,
  external_run_id text not null,
  status          text not null default 'running',
  simulated       boolean not null default false,
  correlation_id  text,
  started_at      timestamptz not null default now(),
  ended_at        timestamptz,
  unique (project_id, external_run_id)
);
create index if not exists runs_project on runs(project_id, started_at desc);
create index if not exists runs_active on runs(project_id) where status = 'running';

create table if not exists steps (
  id               text primary key,
  project_id       text not null references projects(id) on delete cascade,
  run_id           text not null references runs(id) on delete cascade,
  external_step_id text not null,
  sequence         int not null default 0,
  name             text not null,
  tool             text,
  status           text not null default 'running',
  started_at       timestamptz not null default now(),
  ended_at         timestamptz,
  evidence         jsonb not null default '{}'::jsonb,
  unique (run_id, external_step_id)
);
create index if not exists steps_run on steps(run_id, sequence);

-- Raw events, deduplicated by the sender's event_id. Ingestion is acknowledged only after
-- this row exists.
create table if not exists events (
  project_id  text not null references projects(id) on delete cascade,
  event_id    text not null,
  event_type  text not null,
  body        jsonb not null,
  received_at timestamptz not null default now(),
  primary key (project_id, event_id)
);

create table if not exists incidents (
  id             text primary key,
  project_id     text not null references projects(id) on delete cascade,
  run_id         text not null references runs(id) on delete cascade,
  failed_step_id text,
  severity       text not null default 'unknown',
  status         text not null default 'open',
  error_signature text not null,
  event_id       text,
  issue_url      text,
  group_id       text,
  occurrences    int not null default 1,
  last_seen_at   timestamptz,
  simulated      boolean not null default false,
  diagnosis      jsonb,
  confidence     double precision,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
alter table incidents add column if not exists box_url text;

create index if not exists incidents_recent on incidents(project_id, created_at desc);
create index if not exists incidents_open on incidents(project_id) where status in ('open','assessing','awaiting_approval');
create index if not exists incidents_event on incidents(project_id, event_id);
alter table incidents add column if not exists group_id text;
alter table incidents add column if not exists occurrences int not null default 1;
alter table incidents add column if not exists last_seen_at timestamptz;
-- Grouping looks up the head incident by signature inside a short window.
create index if not exists incidents_group_lookup on incidents(project_id, error_signature, created_at desc);

create table if not exists assessments (
  id                  text primary key,
  incident_id         text not null references incidents(id) on delete cascade,
  provider            text not null,
  question_set_version text not null,
  status              text not null,
  answers             jsonb not null default '{}'::jsonb,
  confidence          double precision,
  note                text,
  raw                 jsonb,
  created_at          timestamptz not null default now()
);
create index if not exists assessments_incident on assessments(incident_id);

create table if not exists memory_refs (
  id                  text primary key,
  incident_id         text not null references incidents(id) on delete cascade,
  vector_id           text,
  provenance          text not null,
  verification_status text not null default 'observed',
  score               double precision,
  detail              jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now()
);
create index if not exists memory_incident on memory_refs(incident_id);

-- Recovery handlers declared from the console rather than in code. The contract here is
-- what the policy engine trusts, so it is the operator's declaration, not the agent's claim.
create table if not exists handler_configs (
  id            text primary key,
  project_id    text not null references projects(id) on delete cascade,
  operation     text not null,
  side_effect   text not null,
  idempotent    boolean not null default false,
  timeout_ms    int not null default 8000,
  execute_url   text not null,
  execute_method text not null default 'POST',
  verify_url    text,
  verify_expect jsonb not null default '{"status":[200]}'::jsonb,
  expect_count int not null default 1,
  count_field  text,
  description   text,
  disabled      boolean not null default false,
  created_at    timestamptz not null default now(),
  unique (project_id, operation)
);

create table if not exists policies (
  id         text primary key,
  project_id text not null references projects(id) on delete cascade,
  version    text not null,
  rules      jsonb not null,
  note       text,
  created_by text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
alter table handler_configs add column if not exists expect_count int not null default 1;
alter table handler_configs add column if not exists count_field text;
alter table policies add column if not exists note text;
alter table policies add column if not exists created_by text;
create unique index if not exists policies_one_active on policies(project_id) where active;

create table if not exists proposals (
  id             text primary key,
  incident_id    text not null references incidents(id) on delete cascade,
  handler_id     text,
  outcome        text not null,
  risk           text not null,
  reasons        jsonb not null default '[]'::jsonb,
  payload        jsonb not null default '{}'::jsonb,
  payload_hash   text not null,
  policy_version text not null,
  status         text not null default 'proposed',
  expires_at     timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists proposals_incident on proposals(incident_id, created_at);

create table if not exists approvals (
  id           text primary key,
  proposal_id  text not null references proposals(id) on delete cascade,
  approver     text not null,
  decision     text not null,
  reason       text,
  payload_hash text not null,
  created_at   timestamptz not null default now()
);
create index if not exists approvals_proposal on approvals(proposal_id);

create table if not exists attempts (
  id          text primary key,
  proposal_id text not null references proposals(id) on delete cascade,
  action_id   text not null,
  handler_id  text,
  kind        text not null,
  result     text not null,
  detail     text,
  started_at timestamptz not null default now(),
  ended_at   timestamptz
);
create index if not exists attempts_proposal on attempts(proposal_id, started_at);
-- One action id, one execution: a replayed worker cannot run the same action twice.
create unique index if not exists attempts_action_unique on attempts(proposal_id, action_id);

-- Settlement checks: a successful high-risk step is not taken at its word. The worker asks
-- the provider how many effects exist for it, and opens an incident when the answer disagrees.
create table if not exists settlements (
  id          text primary key,
  project_id  text not null references projects(id) on delete cascade,
  run_id      text not null,
  step_id     text not null,
  operation   text not null,
  payload     jsonb not null default '{}'::jsonb,
  status      text not null default 'pending',
  result      text,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  done_at     timestamptz
);
create index if not exists settlements_pending on settlements(project_id, created_at) where status = 'pending';

-- Append-only. Enforced in the database, not by convention.
create table if not exists audit (
  seq        bigserial primary key,
  project_id text not null,
  actor      text not null,
  action     text not null,
  entity_ref text,
  details    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_project on audit(project_id, seq);

create or replace function scout_audit_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit is append-only';
end
$$;

drop trigger if exists audit_no_mutation on audit;
create trigger audit_no_mutation
  before update or delete on audit
  for each row execute function scout_audit_append_only();
`;
