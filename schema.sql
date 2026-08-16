-- schema.sql
-- Run this once in Supabase's SQL Editor to create the tables the server needs.

create table if not exists runs (
  id bigserial primary key,
  wallet text,
  username text,
  mode text not null check (mode in ('ranked', 'unranked')),
  client_score integer,
  validated_score integer not null,
  score_mismatch boolean not null default false,
  flags text[] not null default '{}',
  flagged boolean not null default false,
  created_at timestamptz not null default now()
);

-- If you already ran this file before username existed, this line adds it
-- without touching anything else (safe to run even if the column is already there):
alter table runs add column if not exists username text;

create index if not exists idx_runs_created_at on runs (created_at desc);
create index if not exists idx_runs_wallet on runs (wallet);

create table if not exists wallets (
  address text primary key,
  first_seen timestamptz not null default now()
);

create table if not exists daily_pool (
  date date primary key,
  sol_amount numeric not null default 0,
  source text
);
