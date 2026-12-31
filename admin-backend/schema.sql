create table if not exists public.hospital_state (
    id smallint primary key check (id = 1),
    data jsonb not null,
    updated_at timestamptz not null default now()
);
