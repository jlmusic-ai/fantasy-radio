create table public.hot_topic_picks (
  week_id date references public.weeks(id) on delete cascade check (week_id between date '2027-01-04' and date '2027-02-22'),
  user_id uuid references public.profiles(id) on delete cascade,
  category_id uuid not null references public.categories(id),
  topic_name text not null,
  earned integer check (earned in (0,50)),
  primary key(week_id,user_id)
);
alter table public.hot_topic_picks enable row level security;
revoke all on public.hot_topic_picks from public,anon,authenticated;
grant select on public.hot_topic_picks to authenticated,anon;
create policy "Read own selection or locked lineup" on public.hot_topic_picks for select to authenticated
using (user_id=(select auth.uid()) or exists (select 1 from public.weeks w where w.id=week_id and now()>=w.lock_at));

CREATE OR REPLACE FUNCTION public.submit_lineup(p_week date, p_picks jsonb, p_birthday_guess integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hot_id uuid;
  is_hot boolean := p_week between date '2027-01-04' and date '2027-02-22';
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
  if jsonb_typeof(p_picks)<>'array' or (not is_hot and (p_birthday_guess is null or p_birthday_guess not between 0 and 500)) then raise exception 'Invalid lineup'; end if;
  select count(*) into active_n from public.categories where active and scoring_type='allocation';
  select count(*),coalesce(sum((x->>'points')::integer),0) into input_n,total from jsonb_array_elements(p_picks) x;
  if input_n<>active_n or total<>100 or exists(select 1 from jsonb_array_elements(p_picks) x where (x->>'points')::integer not between 0 and 25) or (select count(distinct x->>'category_id') from jsonb_array_elements(p_picks) x)<>active_n or exists(select 1 from jsonb_array_elements(p_picks) x left join public.categories c on c.id=(x->>'category_id')::uuid and c.active and c.scoring_type='allocation' where c.id is null) then raise exception 'Invalid 100-point lineup'; end if;
  delete from public.picks where user_id=auth.uid() and week_id=p_week;
  insert into public.picks(user_id,week_id,category_id,points) select auth.uid(),p_week,(x->>'category_id')::uuid,(x->>'points')::integer from jsonb_array_elements(p_picks) x;
  if is_hot then
    if (select count(*) from jsonb_array_elements(p_picks) x where x->'hot_topic'='true'::jsonb) <> 1 then
      raise exception 'Choose one Hot Topic Bonus pick';
    end if;
    select (x->>'category_id')::uuid into hot_id from jsonb_array_elements(p_picks) x where x->'hot_topic'='true'::jsonb;
    insert into public.hot_topic_picks(week_id,user_id,category_id,topic_name)
      select p_week,auth.uid(),id,name from public.categories where id=hot_id and active and scoring_type='allocation'
      on conflict(week_id,user_id) do update set category_id=excluded.category_id,topic_name=excluded.topic_name;
    if not found then raise exception 'Choose an active Hot Topic'; end if;
    return;
  end if;
  insert into public.birthday_predictions(user_id,week_id,guess) values(auth.uid(),p_week,p_birthday_guess) on conflict(user_id,week_id) do update set guess=excluded.guess;
end $function$
;
create or replace view public.calculated_weekly_scores with (security_invoker=true) as
 WITH base AS (
         SELECT p.week_id,
            p.user_id,
            pr.username,
            pr.avatar_url,
            (COALESCE(sum((p.points * COALESCE(e.quantity, (0)::bigint))), (0)::numeric))::bigint AS base_score
           FROM (((picks p
             JOIN profiles pr ON ((pr.id = p.user_id)))
             JOIN categories pc ON (((pc.id = p.category_id) AND (pc.scoring_type = 'allocation'::text))))
             LEFT JOIN ( SELECT daily_scoring_lines.week_id,
                    daily_scoring_lines.category_id,
                    sum(daily_scoring_lines.quantity) AS quantity
                   FROM daily_scoring_lines
                  WHERE (daily_scoring_lines.scoring_type = 'allocation'::text)
                  GROUP BY daily_scoring_lines.week_id, daily_scoring_lines.category_id) e ON (((e.week_id = p.week_id) AND (e.category_id = p.category_id))))
          GROUP BY p.week_id, p.user_id, pr.username, pr.avatar_url
        ), birthday_actual AS (
         SELECT daily_scoring_lines.week_id,
            (sum(daily_scoring_lines.quantity))::integer AS actual
           FROM daily_scoring_lines
          WHERE (daily_scoring_lines.scoring_type = 'closest_guess'::text)
          GROUP BY daily_scoring_lines.week_id
        )
 SELECT b.week_id,
    b.user_id,
    b.username,
    (b.base_score +
        CASE
            WHEN b.week_id between date '2027-01-04' and date '2027-02-22' THEN coalesce(h.earned,0)
            WHEN ((bp.guess IS NULL) OR (NOT (EXISTS ( SELECT 1
               FROM finalized_weeks f
              WHERE ((f.week_id = b.week_id) AND (f.scores_finalized_at IS NOT NULL)))))) THEN 0
            ELSE GREATEST(5, (50 - (abs((bp.guess - COALESCE(bus.buses, ba.actual, 0))) * 2)))
        END) AS score,
    b.avatar_url
   FROM (((base b
     LEFT JOIN birthday_predictions bp ON (((bp.week_id = b.week_id) AND (bp.user_id = b.user_id))))
     LEFT JOIN birthday_actual ba ON ((ba.week_id = b.week_id)))
     LEFT JOIN stuff_a_bus_totals bus ON ((bus.week_id = b.week_id)))
   left join hot_topic_picks h on h.week_id=b.week_id and h.user_id=b.user_id;
CREATE OR REPLACE FUNCTION private.complete_week_scores(p_week date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  awarded integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('mooberball_finalize_closed_weeks')
  );
  if not exists (select 1 from public.weeks where id=p_week) then
    raise exception 'This week has no scores to finalize';
  end if;
  if p_week = date '2026-11-30' and not exists (
    select 1 from public.stuff_a_bus_totals where week_id = p_week
  ) then
    raise exception 'Save the official Stuff a Bus total before finalizing';
  end if;
  insert into public.finalized_weeks(week_id,scores_finalized_at)
  values(p_week,now())
  on conflict(week_id) do update
    set scores_finalized_at=excluded.scores_finalized_at
    where public.finalized_weeks.scores_finalized_at is null;
  if not found then
    raise exception 'Scores have already been finalized';
  end if;
  if p_week between date '2027-01-04' and date '2027-02-22' then
    with totals as (
      select category_id,sum(quantity) as n
      from public.daily_scoring_lines
      where week_id=p_week and scoring_type='allocation'
      group by category_id
    ), leaders as (
      select category_id from totals where n>0 and n=(select max(n) from totals)
    )
    update public.hot_topic_picks h
      set earned=case when h.category_id in (select category_id from leaders) then 50 else 0 end,
          topic_name=c.name
      from public.categories c where h.week_id=p_week and c.id=h.category_id;
  end if;
  insert into public.weekly_score_snapshots(week_id,user_id,score)
  select c.week_id,c.user_id,c.score
  from public.calculated_weekly_scores c where c.week_id=p_week
  on conflict(week_id,user_id) do update
    set score=excluded.score,finalized_at=now();
  get diagnostics awarded=row_count;

  insert into public.week_result_email_sends(week_id,user_id,score,place,tied)
  select p_week, ranked.user_id, ranked.score, ranked.place,
    ranked.tied_count>1
  from (
    select p.id as user_id, s.score,
      rank() over (order by s.score desc)::integer as place,
      count(*) over (partition by s.score) as tied_count
    from public.profiles p
    join public.weekly_score_snapshots s
      on s.week_id=p_week and s.user_id=p.id
    join public.lineup_status_totals lineup
      on lineup.week_id=p_week and lineup.user_id=p.id
      and lineup.allocated_points=100
    where p.created_at <= (
      select f.scores_finalized_at from public.finalized_weeks f
      where f.week_id=p_week
    ) and not p.hide_from_leaderboards
  ) ranked
  join auth.users u on u.id=ranked.user_id and u.email_confirmed_at is not null
  on conflict(week_id,user_id) do nothing;
  return awarded;
end
$function$
;
notify pgrst,'reload schema';