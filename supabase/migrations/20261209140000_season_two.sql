-- Season Two runs January 4 through February 26, 2027.
-- Weeks are identified by their Monday dates. The first eight Mondays are also
-- present before picks open so scoring and Rivalries use their regular entry points.
insert into public.weeks(id, lock_at, season_start)
select monday::date, (monday::date + time '06:00') at time zone 'America/New_York', date '2027-01-04'
from generate_series(timestamp '2027-01-04', timestamp '2027-02-22', interval '1 week') as dates(monday)
on conflict (id) do nothing;

insert into public.survivor_seasons(starts_on, ends_on)
values (date '2027-01-04', date '2027-02-22');

CREATE OR REPLACE FUNCTION public.active_pick_window()
 RETURNS TABLE(active_week date, closes_at timestamp with time zone, is_locked boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with local_clock as (
    select now() at time zone 'America/New_York' as local_now
  ),
  active as (
    select
      local_now::date
        - (extract(isodow from local_now)::integer - 1)
        + case
            when extract(isodow from local_now) > 5
              or (
                extract(isodow from local_now) = 5
                and local_now::time >= time '17:00'
              )
            then 7
            else 0
          end as week_id
    from local_clock
  ),
  pick_window as (
    select
      a.week_id,
      coalesce(
        w.lock_at,
        (a.week_id::timestamp + time '06:00')
          at time zone 'America/New_York'
      ) as lock_at
    from active a
    left join public.weeks w on w.id = a.week_id
  )
  select
    week_id,
    lock_at,
    (week_id >= date '2026-11-23' and week_id <> date '2026-11-30'
      and week_id not between date '2027-01-04' and date '2027-02-22') or now() >= lock_at
  from pick_window;
$function$;
CREATE OR REPLACE FUNCTION public.submit_lineup(p_week date, p_picks jsonb, p_birthday_guess integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  lock_time timestamptz;
  local_now timestamp;
  current_monday date;
  active_week date;
  active_n integer;
  input_n integer;
  total integer;
begin
  if auth.uid() is null then raise exception 'Login required'; end if;
  if p_week is null or (p_week >= date '2026-11-23' and p_week <> date '2026-11-30'
    and p_week not between date '2027-01-04' and date '2027-02-22') then
    raise exception 'Mooberball is on a season break';
  end if;
  perform private.finalize_closed_weeks();
  local_now := now() at time zone 'America/New_York';
  current_monday := local_now::date-(extract(isodow from local_now)::integer-1);
  active_week := current_monday+case when extract(isodow from local_now)>5 or (extract(isodow from local_now)=5 and local_now::time>=time '17:00') then 7 else 0 end;
  if p_week<>active_week then raise exception 'This is not the active picking week'; end if;
  insert into public.weeks(id,lock_at,season_start)
  values(
    p_week,
    (p_week::timestamp+time '06:00') at time zone 'America/New_York',
    case
      when p_week between date '2026-10-05' and date '2026-11-20'
        then date '2026-10-05'
      when p_week between date '2027-01-04' and date '2027-02-22'
        then date '2027-01-04'
      else p_week
    end
  )
  on conflict(id) do nothing;
  select lock_at into lock_time from public.weeks where id=p_week for update;
  if lock_time is null or now()>=lock_time then raise exception 'Lineup is locked'; end if;
  if jsonb_typeof(p_picks)<>'array' or p_birthday_guess is null or p_birthday_guess not between 0 and 500 then raise exception 'Invalid lineup'; end if;
  select count(*) into active_n from public.categories where active and scoring_type='allocation';
  select count(*),coalesce(sum((x->>'points')::integer),0) into input_n,total from jsonb_array_elements(p_picks) x;
  if input_n<>active_n or total<>100 or exists(select 1 from jsonb_array_elements(p_picks) x where (x->>'points')::integer not between 0 and 25) or (select count(distinct x->>'category_id') from jsonb_array_elements(p_picks) x)<>active_n or exists(select 1 from jsonb_array_elements(p_picks) x left join public.categories c on c.id=(x->>'category_id')::uuid and c.active and c.scoring_type='allocation' where c.id is null) then raise exception 'Invalid 100-point lineup'; end if;
  delete from public.picks where user_id=auth.uid() and week_id=p_week;
  insert into public.picks(user_id,week_id,category_id,points) select auth.uid(),p_week,(x->>'category_id')::uuid,(x->>'points')::integer from jsonb_array_elements(p_picks) x;
  insert into public.birthday_predictions(user_id,week_id,guess) values(auth.uid(),p_week,p_birthday_guess) on conflict(user_id,week_id) do update set guess=excluded.guess;
end $function$;

-- Keep the prior season rows addressable by their original season_start.
create or replace view public.season_scores
with (security_invoker=true) as
select seasons.season_start,s.user_id,s.username,sum(s.score)::bigint as score,s.avatar_url
from public.weekly_scores s
join public.finalized_weeks f
  on f.week_id=s.week_id and f.scores_finalized_at is not null
join (values
  (date '2026-10-05', date '2026-11-20'),
  (date '2027-01-04', date '2027-02-22')
) as seasons(season_start,last_week)
  on s.week_id between seasons.season_start and seasons.last_week
group by seasons.season_start,s.user_id,s.username,s.avatar_url;

create or replace view public.season_player_stats
with (security_invoker=true) as
with season_weeks as (
  select s.week_id,s.user_id,s.score,seasons.season_start
  from public.weekly_scores s
  join public.finalized_weeks f
    on f.week_id=s.week_id and f.scores_finalized_at is not null
  join (values
    (date '2026-10-05', date '2026-11-20'),
    (date '2027-01-04', date '2027-02-22')
  ) as seasons(season_start,last_week)
    on s.week_id between seasons.season_start and seasons.last_week
), numbered as (
  select week_id,user_id,score,season_start,
    week_id-(row_number() over(partition by season_start,user_id order by week_id))::integer*7 as streak_group
  from season_weeks
), streaks as (
  select season_start,user_id,count(*)::integer as streak_length
  from numbered group by season_start,user_id,streak_group
), longest_streaks as (
  select season_start,user_id,max(streak_length)::integer as longest_streak
  from streaks group by season_start,user_id
), summaries as (
  select season_start,user_id,count(*)::integer as weeks_played,
    max(score)::bigint as highest_weekly_score,
    round(avg(score))::bigint as average_weekly_score,
    (array_agg(week_id order by score desc,week_id))[1] as best_week,
    count(*) filter(where score>=100)::integer as hundred_point_weeks,
    count(*) filter(where score>=200)::integer as two_hundred_point_weeks
  from season_weeks group by season_start,user_id
)
select summaries.user_id,summaries.weeks_played,longest_streaks.longest_streak,
  summaries.highest_weekly_score,summaries.average_weekly_score,
  summaries.best_week,summaries.hundred_point_weeks,summaries.two_hundred_point_weeks,summaries.season_start
from summaries join longest_streaks using(season_start,user_id);
