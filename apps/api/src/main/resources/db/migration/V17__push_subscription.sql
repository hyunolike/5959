create table push_subscription (
    endpoint_hash char(64) primary key,
    member_id bigint not null,
    session_id uuid not null unique,
    endpoint varchar(2048) not null,
    p256dh varchar(128) not null,
    auth varchar(128) not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index push_subscription_member_idx on push_subscription(member_id, created_at);
