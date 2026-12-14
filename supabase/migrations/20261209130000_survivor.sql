create table public.survivor_seasons (
  starts_on date primary key check (extract(isodow from starts_on) = 1),
  ends_on date not null check (ends_on >= starts_on and extract(isodow from ends_on) = 1),
  exclude using gist (daterange(starts_on, ends_on, '[]') with &&)
);

create table public.survivor_picks (
  season_start date not null references public.survivor_seasons(starts_on),
  user_id uuid not null references public.profiles(id) on delete cascade,
  week_id date not null references public.weeks(id),
  category_id uuid not null references public.categories(id),
  topic_name text not null,
  primary key (season_start, user_id, week_id),
  unique (season_start, user_id, category_id)
);

alter table public.survivor_seasons enable row level security;
alter table public.survivor_picks enable row level security;
revoke all on public.survivor_seasons, public.survivor_picks from public, anon, authenticated;

-- Calculate results from officially finalized weeks in order. If scoring for an
-- earlier week is still open, later results wait for it.
create function private.survivor_rounds(p_season date)
returns table (
  week_id date, user_id uuid, topic_name text, result text,
  lives_before integer, lives_left integer, survivors bigint, season_over boolean
)
language sql stable set search_path = ''
as $$
  with weeks as (
    select s.starts_on + (n * 7) as week_id, s.ends_on,
      f.scores_finalized_at is not null
        and count(*) filter (where f.scores_finalized_at is null)
          over (order by n rows unbounded preceding) = 0 as complete
    from public.survivor_seasons s
    cross join lateral generate_series(0, (s.ends_on - s.starts_on) / 7) n
    left join public.weeks w on w.id = s.starts_on + (n * 7)
    left join public.finalized_weeks f on f.week_id = w.id
    where s.starts_on = p_season and now() >= coalesce(
      w.lock_at, ((s.starts_on + (n * 7))::timestamp + time '06:00') at time zone 'America/New_York'
    )
  ), entrants as (
    select p.user_id
    from public.survivor_picks p
    join public.profiles profile on profile.id = p.user_id
    where p.season_start = p_season and p.week_id = p_season
      and not profile.hide_from_leaderboards
  ), results as (
    select w.week_id, w.ends_on, w.complete, entrant.user_id, p.topic_name,
      case when not w.complete then 'pending'
        when p.category_id is null then 'missed'
        when exists (select 1 from public.events e
          where e.week_id = w.week_id and e.category_id = p.category_id) then 'hit'
        else 'miss' end as result
    from weeks w cross join entrants entrant
    left join public.survivor_picks p on p.season_start = p_season
      and p.user_id = entrant.user_id and p.week_id = w.week_id
  ), lives as (
    select r.*,
      greatest(0, 2 - count(*) filter (where r.result in ('miss', 'missed'))
        over (partition by r.user_id order by r.week_id rows unbounded preceding))::integer as lives_left
    from results r
  ), totals as (
    select l.*,
      lag(l.lives_left, 1, 2) over (partition by l.user_id order by l.week_id) as lives_before,
      count(*) filter (where l.lives_left > 0) over (partition by l.week_id) as survivors
    from lives l
  ), rounds as (
    select t.*, t.complete and (t.survivors <= 1 or t.week_id = t.ends_on) as finished
    from totals t
  )
  select r.week_id, r.user_id, r.topic_name, r.result,
    r.lives_before, r.lives_left, r.survivors, r.finished
  from rounds r
  where r.week_id <= coalesce((select min(last.week_id) from rounds last where last.finished), 'infinity'::date)
$$;
revoke all on function private.survivor_rounds(date) from public, anon, authenticated;

create function public.survivor_pick_status(p_week date)
returns table (eligible boolean, selected_category uuid, used_categories uuid[])
language sql stable security definer set search_path = ''
as $$
  select not profile.hide_from_leaderboards and (
      p_week = s.starts_on
      or (
        exists (select 1 from public.survivor_picks p
          where p.season_start = s.starts_on and p.user_id = profile.id and p.week_id = s.starts_on)
        and not exists (select 1 from private.survivor_rounds(s.starts_on) r
          where r.week_id < p_week and (r.season_over or (r.user_id = profile.id and r.lives_left = 0)))
      )
    ),
    (select p.category_id from public.survivor_picks p
      where p.season_start = s.starts_on and p.user_id = profile.id and p.week_id = p_week),
    array(select p.category_id from public.survivor_picks p
      where p.season_start = s.starts_on and p.user_id = profile.id and p.week_id <> p_week)
  from public.survivor_seasons s
  join public.profiles profile on profile.id = (select auth.uid())
  where p_week between s.starts_on and s.ends_on and extract(isodow from p_week) = 1
$$;
revoke all on function public.survivor_pick_status(date) from public, anon, authenticated;
grant execute on function public.survivor_pick_status(date) to authenticated;

-- Keep the regular lineup and the Survivor selection in one transaction.
create function public.submit_lineup_with_survivor(
  p_week date, p_picks jsonb, p_birthday_guess integer, p_survivor_category uuid
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  season_date date;
  topic text;
  status record;
begin
  perform public.submit_lineup(p_week, p_picks, p_birthday_guess);
  select s.starts_on into season_date
    from public.survivor_seasons s where p_week between s.starts_on and s.ends_on;

  if season_date is null then
    raise exception 'Survivor is not scheduled this week';
  end if;

  if p_survivor_category is null then
    delete from public.survivor_picks
      where season_start = season_date and week_id = p_week and user_id = auth.uid();
    return;
  end if;

  select * into status from public.survivor_pick_status(p_week);
  if not coalesce(status.eligible, false) then
    raise exception 'You are no longer eligible to make a Survivor pick';
  end if;
  if p_survivor_category = any(status.used_categories) then
    raise exception 'You already used this Survivor topic this season';
  end if;
  select c.name into topic from public.categories c
    where c.id = p_survivor_category and c.active and c.scoring_type = 'allocation';
  if topic is null then
    raise exception 'Choose an active Survivor topic';
  end if;

  insert into public.survivor_picks(season_start, user_id, week_id, category_id, topic_name)
    values (season_date, auth.uid(), p_week, p_survivor_category, topic)
    on conflict (season_start, user_id, week_id) do update
      set category_id = excluded.category_id, topic_name = excluded.topic_name;
end
$$;
revoke all on function public.submit_lineup_with_survivor(date, jsonb, integer, uuid) from public, anon, authenticated;
grant execute on function public.submit_lineup_with_survivor(date, jsonb, integer, uuid) to authenticated;

create function public.survivor_board()
returns jsonb language sql stable security definer set search_path = ''
as $$
  with season as (
    select s.* from public.survivor_seasons s
    where (select auth.uid()) is not null
    order by (s.ends_on >= (now() at time zone 'America/New_York')::date - 6) desc,
      case when s.ends_on >= (now() at time zone 'America/New_York')::date - 6 then s.starts_on end asc,
      s.starts_on desc
    limit 1
  ), rounds as materialized (
    select r.* from season s cross join lateral private.survivor_rounds(s.starts_on) r
  ), latest as (
    select r.* from rounds r where r.week_id = (select max(rr.week_id) from rounds rr)
  )
  select jsonb_build_object('startsOn', s.starts_on, 'endsOn', s.ends_on,
    'roundWeek', coalesce(
      (select max(l.week_id) from latest l),
      case when now() >= coalesce(
        (select w.lock_at from public.weeks w where w.id = s.starts_on),
        (s.starts_on::timestamp + time '06:00') at time zone 'America/New_York'
      ) then s.starts_on end
    ),
    'finished', coalesce((select bool_or(l.season_over) from latest l), false),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.user_id, 'username', p.username, 'lives', l.lives_left,
        'topic', case when l.lives_before > 0 then l.topic_name end,
        'result', case when l.lives_before > 0 then l.result end,
        'winner', l.season_over and (l.lives_left > 0 or (l.survivors = 0 and l.lives_before > 0))
      ) order by l.lives_left desc, lower(p.username))
      from latest l join public.profiles p on p.id = l.user_id
    ), '[]'::jsonb))
  from season s
$$;
revoke all on function public.survivor_board() from public, anon, authenticated;
grant execute on function public.survivor_board() to authenticated;
