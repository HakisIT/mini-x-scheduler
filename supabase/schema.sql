-- supabase/schema.sql
create extension if not exists "pgcrypto";
create extension if not exists "uuid-ossp";

create table if not exists public.scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  text text not null check (length(text) <= 280),
  scheduled_time timestamptz not null,
  status text not null default 'pending' check (status in ('pending','posted','failed')),
  posted_at timestamptz,
  fail_reason text,
  retries int not null default 0,
  inserted_at timestamptz not null default now()
);

create table if not exists public.twitter_tokens (
  id uuid primary key default gen_random_uuid(),
  user_label text unique not null,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.scheduled_posts enable row level security;
alter table public.twitter_tokens enable row level security;
alter table public.scheduled_posts
  add column if not exists image_url text; -- optional, http(s) URL to an image