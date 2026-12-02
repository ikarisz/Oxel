-- Pixel: initial schema (see docs/PLAN.md §8.4)

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  display_name text,
  created_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users on delete cascade,
  name text not null,
  width int,
  height int,
  color_mode text check (color_mode in ('indexed', 'rgba')),
  thumb_key text,
  last_seq bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_owner_idx on public.projects (owner_id);

create table public.project_members (
  project_id uuid not null references public.projects on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  primary key (project_id, user_id)
);

create table public.references (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  r2_key text not null,
  mime text,
  width int,
  height int,
  created_at timestamptz not null default now()
);

create table public.agent_runs (
  id text primary key,
  project_id uuid not null references public.projects on delete cascade,
  user_id uuid references auth.users,
  source text not null check (source in ('app', 'mcp')),
  prompt text,
  status text,
  steps int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  cost_usd numeric(10, 4) not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index agent_runs_user_idx on public.agent_runs (user_id, started_at desc);

create table public.api_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users on delete cascade,
  name text,
  token_hash text not null unique,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- Access helper: need = 'view' | 'edit' | 'own'
create or replace function public.can_access_project(pid uuid, need text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.projects p
    where p.id = pid and p.owner_id = auth.uid()
  ) or (
    need <> 'own' and exists (
      select 1 from public.project_members m
      where m.project_id = pid and m.user_id = auth.uid()
        and (need = 'view' or m.role = 'editor')
    )
  );
$$;

alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.references enable row level security;
alter table public.agent_runs enable row level security;
alter table public.api_tokens enable row level security;

create policy "own profile" on public.profiles
  for all using (id = auth.uid()) with check (id = auth.uid());

create policy "read projects" on public.projects
  for select using (public.can_access_project(id, 'view'));
create policy "create projects" on public.projects
  for insert with check (owner_id = auth.uid());
create policy "update own projects" on public.projects
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "delete own projects" on public.projects
  for delete using (owner_id = auth.uid());

create policy "read members" on public.project_members
  for select using (public.can_access_project(project_id, 'view'));
create policy "owner manages members" on public.project_members
  for all using (public.can_access_project(project_id, 'own'))
  with check (public.can_access_project(project_id, 'own'));

create policy "read references" on public.references
  for select using (public.can_access_project(project_id, 'view'));
create policy "editors add references" on public.references
  for insert with check (public.can_access_project(project_id, 'edit'));

-- agent_runs are written only by the service role (Durable Object); users can read them.
create policy "read agent runs" on public.agent_runs
  for select using (public.can_access_project(project_id, 'view'));

create policy "own tokens" on public.api_tokens
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Create a profile row for each new user.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', split_part(new.email, '@', 1)));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
