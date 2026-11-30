create table if not exists public.subscribers (
 email text primary key, name text not null, token uuid not null default gen_random_uuid() unique, active boolean not null default true, created_at timestamptz default now()
);
create table if not exists public.letters (
 id uuid primary key default gen_random_uuid(), name text not null, text text not null, created_at timestamptz default now()
);
create table if not exists public.email_log (
 id uuid primary key default gen_random_uuid(), email text not null, edition text not null, kind text not null, state text not null, error text, created_at timestamptz default now()
);
create unique index if not exists unique_reminder on public.email_log(email,edition) where kind='reminder';
create table if not exists public.rate_limits (bucket text primary key, count int not null default 1);
alter table public.subscribers enable row level security;
alter table public.letters enable row level security;
alter table public.email_log enable row level security;
alter table public.rate_limits enable row level security;
revoke all on public.subscribers, public.letters, public.email_log, public.rate_limits from anon, authenticated;
grant select,insert,update,delete on public.subscribers, public.letters, public.email_log, public.rate_limits to service_role;
create or replace function public.hit_limit(p_bucket text) returns int language sql set search_path=public as $$
 insert into public.rate_limits(bucket) values(p_bucket) on conflict(bucket) do update set count=rate_limits.count+1 returning count;
$$;
revoke all on function public.hit_limit(text) from public, anon, authenticated;
grant execute on function public.hit_limit(text) to service_role;
