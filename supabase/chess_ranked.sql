-- FireBox Chess ranked play. Players and spectators can only read these tables;
-- every write goes through the "chess" Edge Function, which acts as referee.
create table if not exists public.chess_players (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_]{3,16}$'),
  points int not null default 0,
  wins int not null default 0,
  losses int not null default 0,
  draws int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists chess_players_username on public.chess_players (lower(username));

create table if not exists public.chess_games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  white uuid references auth.users(id) on delete set null,
  black uuid references auth.users(id) on delete set null,
  white_name text,
  black_name text,
  creator uuid references auth.users(id) on delete set null,
  creator_seen timestamptz not null default now(),
  status text not null default 'waiting' check (status in ('waiting','playing','over','cancelled')),
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  moves jsonb not null default '[]',
  last_move jsonb,
  winner text check (winner in ('w','b')),
  reason text,
  turn_deadline timestamptz,
  points_w int,
  points_b int,
  counted boolean not null default false,
  version int not null default 0,
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index if not exists chess_games_playing on public.chess_games (turn_deadline) where status = 'playing';

alter table public.chess_players enable row level security;
alter table public.chess_games enable row level security;
drop policy if exists "Anyone can see chess players" on public.chess_players;
create policy "Anyone can see chess players" on public.chess_players for select using (true);
drop policy if exists "Anyone can watch chess games" on public.chess_games;
create policy "Anyone can watch chess games" on public.chess_games for select using (true);

-- Ends a game and awards points in one transaction.
-- Win +3, draw +1, loss 0, not moving in time -1. Only the first 3 games a day
-- between the same two players count.
create or replace function public.chess_finish(p_id uuid, p_version int, p_winner text, p_reason text, p_fen text, p_moves jsonb, p_last jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  g public.chess_games;
  counts boolean;
  pw int := 0;
  pb int := 0;
begin
  select * into g from public.chess_games where id = p_id for update;
  if not found or g.status <> 'playing' or g.version <> p_version then return false; end if;
  perform 1 from public.chess_players where user_id in (g.white, g.black) order by user_id for update;
  select count(*) < 3 into counts from public.chess_games
    where counted and ended_at >= date_trunc('day', now(), 'UTC')
      and ((white = g.white and black = g.black) or (white = g.black and black = g.white));
  if counts then
    if p_winner is null then pw := 1; pb := 1;
    elsif p_winner = 'w' then pw := 3; pb := case when p_reason = 'timeout' then -1 else 0 end;
    else pb := 3; pw := case when p_reason = 'timeout' then -1 else 0 end;
    end if;
    update public.chess_players p set
      points = points + case when p.user_id = g.white then pw else pb end,
      draws = draws + (p_winner is null)::int,
      wins = wins + coalesce((p_winner = 'w') = (p.user_id = g.white), false)::int,
      losses = losses + coalesce((p_winner = 'w') <> (p.user_id = g.white), false)::int
    where p.user_id in (g.white, g.black);
  end if;
  update public.chess_games set status = 'over', winner = p_winner, reason = p_reason, fen = p_fen, moves = p_moves,
    last_move = p_last, points_w = pw, points_b = pb, counted = counts, turn_deadline = null,
    version = version + 1, ended_at = now() where id = p_id;
  return true;
end $$;

-- Catches games both players walked away from.
create or replace function public.chess_sweep() returns void language plpgsql security definer set search_path = '' as $$
declare g public.chess_games;
begin
  for g in select * from public.chess_games where status = 'playing' and turn_deadline < now() - interval '5 seconds' loop
    perform public.chess_finish(g.id, g.version, case when split_part(g.fen, ' ', 2) = 'w' then 'b' else 'w' end,
      'timeout', g.fen, g.moves, g.last_move);
  end loop;
  update public.chess_games set status = 'cancelled' where status = 'waiting' and creator_seen < now() - interval '10 minutes';
end $$;

revoke execute on function public.chess_finish(uuid, int, text, text, text, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.chess_sweep() from public, anon, authenticated;

do $$ begin
  alter publication supabase_realtime add table public.chess_games;
exception when duplicate_object then null; end $$;

create extension if not exists pg_cron;
select cron.schedule('chess-sweep', '* * * * *', 'select public.chess_sweep()');

-- Open challenges: listed only while the challenger is on the waiting screen.
alter table public.chess_games add column if not exists open boolean not null default false;

create or replace function public.chess_open_challenges()
returns table (code text, creator uuid, username text, points int, creator_color text)
language sql stable set search_path = '' as $$
  select g.code, g.creator, p.username, p.points, case when g.white = g.creator then 'w' else 'b' end
  from public.chess_games g join public.chess_players p on p.user_id = g.creator
  where g.status = 'waiting' and g.open and g.creator_seen > now() - interval '12 seconds'
  order by g.created_at limit 30
$$;

-- Friends and invites. Nobody reads or writes these tables directly: players go
-- through the functions below, which only ever act for the signed-in caller.
create table if not exists public.chess_friends (
  requester uuid not null references public.chess_players(user_id) on delete cascade,
  addressee uuid not null references public.chess_players(user_id) on delete cascade,
  accepted boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
create unique index if not exists chess_friends_pair on public.chess_friends (least(requester, addressee), greatest(requester, addressee));
create table if not exists public.chess_presence (
  user_id uuid primary key references public.chess_players(user_id) on delete cascade,
  seen_at timestamptz not null default now()
);
alter table public.chess_friends enable row level security;
alter table public.chess_presence enable row level security;
alter table public.chess_games add column if not exists invitee uuid references auth.users(id) on delete set null;

-- Marks the caller online and returns anything waiting for them.
create or replace function public.chess_heartbeat() returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid();
begin
  if me is null or not exists (select 1 from public.chess_players where user_id = me) then return null; end if;
  insert into public.chess_presence (user_id) values (me) on conflict (user_id) do update set seen_at = now();
  return jsonb_build_object(
    'invite', (select jsonb_build_object('id', g.id, 'code', g.code, 'from', p.username)
      from public.chess_games g join public.chess_players p on p.user_id = g.creator
      where g.invitee = me and g.status = 'waiting' and g.creator_seen > now() - interval '12 seconds'
      order by g.created_at desc limit 1),
    'requests', (select count(*) from public.chess_friends where addressee = me and not accepted));
end $$;

create or replace function public.chess_friend_list()
returns table (user_id uuid, username text, points int, accepted boolean, incoming boolean, online boolean)
language sql stable security definer set search_path = '' as $$
  select p.user_id, p.username, p.points, f.accepted, f.addressee = auth.uid(),
    f.accepted and coalesce(s.seen_at > now() - interval '15 seconds', false)
  from public.chess_friends f
  join public.chess_players p on p.user_id = case when f.requester = auth.uid() then f.addressee else f.requester end
  left join public.chess_presence s on s.user_id = p.user_id
  where auth.uid() in (f.requester, f.addressee)
  order by 6 desc, lower(p.username)
$$;

create or replace function public.chess_friend_request(p_username text) returns text language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); them public.chess_players; f public.chess_friends;
begin
  if me is null or not exists (select 1 from public.chess_players where user_id = me) then return 'Choose a username first.'; end if;
  select * into them from public.chess_players where lower(username) = lower(trim(p_username));
  if not found then return 'No player has that username.'; end if;
  if them.user_id = me then return 'That is your own username.'; end if;
  select * into f from public.chess_friends where (requester = me and addressee = them.user_id) or (requester = them.user_id and addressee = me);
  if found then
    if f.accepted then return 'You are already friends.'; end if;
    if f.requester = me then return 'Request already sent.'; end if;
    update public.chess_friends set accepted = true where requester = f.requester and addressee = f.addressee;
    return 'You are now friends.';
  end if;
  if (select count(*) from public.chess_friends where requester = me and not accepted) >= 20 then return 'You have too many requests waiting.'; end if;
  insert into public.chess_friends (requester, addressee) values (me, them.user_id) on conflict do nothing;
  return 'Request sent.';
end $$;

-- p_accept true accepts a request; false declines it, cancels yours, or removes a friend.
create or replace function public.chess_friend_respond(p_user uuid, p_accept boolean) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_accept then
    update public.chess_friends set accepted = true where requester = p_user and addressee = auth.uid();
  else
    delete from public.chess_friends where (requester = p_user and addressee = auth.uid()) or (requester = auth.uid() and addressee = p_user);
  end if;
end $$;

revoke execute on function public.chess_heartbeat(), public.chess_friend_list(), public.chess_friend_request(text), public.chess_friend_respond(uuid, boolean) from public, anon;
grant execute on function public.chess_heartbeat(), public.chess_friend_list(), public.chess_friend_request(text), public.chess_friend_respond(uuid, boolean) to authenticated;
