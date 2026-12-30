"use client";
import { useEffect, useRef, useState } from "react";
import { browserClient } from "../lib/supabase";
import {
  hotTopicWeek, birthdayBonus,
  calendarScoreWeek,
  defaultLockAt,
  displayedSeason,
  SECOND_SEASON_FINALE,
  SECOND_SEASON_END,
  SECOND_SEASON_START,
  FIRST_SEASON_FINALE,
  formatDate,
  isBroadcastScoringWindow,
  hasScheduledPlay,
  STUFF_A_BUS_TOPIC,
  STUFF_A_BUS_WEEK,
  pickingWeek,
  weekStart,
} from "../lib/game";
import { buildLeaderboard, loadSeasonParticipants } from "../lib/leaderboards";
import Avatar from "./avatar";
import FoundingBadge from "./founding-badge";
import WeeklyRecap from "./weekly-recap";
import PersonalScores from "./personal-scores";
import SeasonTrophy from "./season-trophy";
import ScoringLog from "./scoring-log";
type Category = {
  id: string;
  name: string;
  lineup_subtitle: string;
  scoring_type: "allocation" | "closest_guess";
  display_order: number;
};
type Pick = { category_id: string; points: number; topic_name?: string };
type PickWithTopic = Pick & { categories: { name: string } | { name: string }[] | null };
type FrozenLine = { category_id: string; topic_name: string; scoring_type: string; allocated_points: number; occurrences: number; earned: number; guess: number | null };
type WeeklyBreakdown = { hot?: { topic_name: string; earned: number | null } | null; picks: Pick[]; guess: number | null; occurrenceCounts?: Record<string, number>; frozen?: FrozenLine[] };
type PlayerProfile = {
  id: string;
  username: string;
  avatar_url: string | null;
  founding_member: boolean;
};
type Score = {
  username: string;
  avatar_url: string | null;
  score: number;
  user_id: string;
  founding_member?: boolean;
};
type PickWindow = {
  active_week: string;
  closes_at: string;
  is_locked: boolean;
};
type SurvivorPickStatus = {
  eligible: boolean;
  selected_category: string | null;
  used_categories: string[];
};
type DailyScoringStatus = {
  scoring_date: string;
  week_id: string;
  completed: boolean;
  completed_at: string | null;
};
type SeasonStatsRow = {
  user_id: string;
  weeks_played: number;
  longest_streak: number;
  highest_weekly_score: number;
  average_weekly_score: number;
  best_week: string | null;
  two_hundred_point_weeks: number;
};
type SeasonStats = {
  weeksPlayed: number;
  longestStreak: number;
  highestWeeklyScore: number;
  averageWeeklyScore: number;
  bestWeek: string | null;
  twoHundredPointWeeks: number;
};
function scoreboardWeek(now: Date) {
  const current = calendarScoreWeek(now);
  if (hasScheduledPlay(current)) return current;
  if (current > SECOND_SEASON_END) return SECOND_SEASON_FINALE;
  return current < STUFF_A_BUS_WEEK ? FIRST_SEASON_FINALE : STUFF_A_BUS_WEEK;
}

export default function Game() {
  const db = browserClient();
  const [user, setUser] = useState<string | null>(null),
    [categories, setCategories] = useState<Category[]>([]),
    [previousTopicNames, setPreviousTopicNames] = useState<Set<string> | null>(null),
    [picks, setPicks] = useState<Record<string, number>>({}),
    [hotPick, setHotPick] = useState(""),
    [published, setPublished] = useState<Record<string, number>>({}),
    [birthdayGuess, setBirthdayGuess] = useState<number | null>(null),
    [officialBusTotal, setOfficialBusTotal] = useState<number | null>(null),
    [bonusFinalized, setBonusFinalized] = useState(false),
    [events, setEvents] = useState<Record<string, number>>({}),
    [completedPickUsers, setCompletedPickUsers] = useState<Set<string>>(
      new Set(),
    ),
    [leaders, setLeaders] = useState<Score[]>([]),
    [weeklyEligibilityError, setWeeklyEligibilityError] = useState(false),
    [seasonLeaders, setSeasonLeaders] = useState<Score[]>([]),
    [seasonStats, setSeasonStats] = useState<Record<string, SeasonStats>>({}),
    [selectedSeasonUserId, setSelectedSeasonUserId] = useState<string | null>(null),
    [selectedWeeklyUserId, setSelectedWeeklyUserId] = useState<string | null>(null),
    [weeklyBreakdown, setWeeklyBreakdown] = useState<WeeklyBreakdown | null>(null),
    [breakdownLoading, setBreakdownLoading] = useState(false),
    [breakdownError, setBreakdownError] = useState(""),
    [week, setWeek] = useState(pickingWeek(new Date())),
    [locked, setLocked] = useState(true),
    [dailyScoringComplete, setDailyScoringComplete] = useState(false),
    [showScoringStatus, setShowScoringStatus] = useState(false),
    [message, setMessage] = useState(""),
    [tab, setTab] = useState("picks"),
    [loading, setLoading] = useState(true);
  const [survivorStatus, setSurvivorStatus] = useState<SurvivorPickStatus | null>(null);
  const [survivorDraft, setSurvivorDraft] = useState<string | null | undefined>(undefined);
  const [survivorUnavailable, setSurvivorUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveInProgress = useRef(false);
  const survivorChoice = survivorDraft === undefined ? survivorStatus?.selected_category ?? null : survivorDraft;
  const [scoreRevision, setScoreRevision] = useState(0);
  const [leaderboardWeek, setLeaderboardWeek] = useState(() => scoreboardWeek(new Date()));
  const [weeklyActivePlayers, setWeeklyActivePlayers] = useState<number | null>(null);
  const [leaderboardLocked, setLeaderboardLocked] = useState(false);
  const [leaderboardFinalized, setLeaderboardFinalized] = useState(false);
  const [leaderboardTopics, setLeaderboardTopics] = useState<Category[]>([]);
  const leaderboardWeekRef = useRef(leaderboardWeek);
  const leaderboardFinalizedRef = useRef(false);
  const weekRef = useRef(week);
  const lockedRef = useRef(locked);
  const bonusFinalizedRef = useRef(false);
  const dailyScoringVersionRef = useRef("");
  const breakdownRequestRef = useRef(0);
  const avatarCacheRef = useRef(
    new Map<string, { url: string; expiresAt: number }>(),
  );

  async function load({
    showLoading = true,
    hydratePicks = true,
  }: {
    showLoading?: boolean;
    hydratePicks?: boolean;
  } = {}) {
    if (showLoading) setLoading(true);
    const [
      {
        data: { user: u },
      },
      pickWindow,
    ] = await Promise.all([
      db.auth.getUser(),
      db.rpc("active_pick_window").single(),
    ]);
    setUser(u?.id || null);
    const pickWindowData = pickWindow.data as PickWindow | null;
    const w = pickWindowData?.active_week || pickingWeek(new Date());
    const scoreWeek = scoreboardWeek(new Date());
    const season = displayedSeason(w);
    if (leaderboardWeekRef.current !== scoreWeek) {
      leaderboardWeekRef.current = scoreWeek;
      setLeaderboardWeek(scoreWeek);
      setSelectedWeeklyUserId(null);
      setWeeklyBreakdown(null);
      breakdownRequestRef.current++;
    }
    const previousMonday = new Date(`${w}T12:00:00Z`);
    previousMonday.setUTCDate(previousMonday.getUTCDate() - 7);
    const previousWeek = previousMonday.toISOString().slice(0, 10);
    const nowForStatus = new Date();
    setShowScoringStatus(hasScheduledPlay(w) && weekStart(nowForStatus) === w && isBroadcastScoringWindow(nowForStatus));
    const weekChanged = weekRef.current !== w;
    if (weekChanged) {
      weekRef.current = w;
      setWeek(w);
      setHotPick("");
      setSurvivorStatus(null);
      setSurvivorDraft(undefined);
      setSurvivorUnavailable(false);
    }
    const [cats, ws, ev, lb, sl, profiles, lineupStatus, seasonStatsRows, finalization, dailyStatus, priorTopics, currentTopics, scoreFinalization, scoreWeekSettings, scoreTopics, scoreLines, scoreLineupStatus, seasonParticipants, busTotal, survivor] =
      await Promise.all([
      db
        .from("categories")
        .select("id,name,lineup_subtitle,scoring_type,display_order,active")
        .order("display_order")
        .order("name"),
      db.from("weeks").select("lock_at").eq("id", w).maybeSingle(),
      db.from("daily_scoring_lines").select("category_id,quantity").eq("week_id", w),
      db
        .from("weekly_scores")
        .select("username,avatar_url,score,user_id")
        .eq("week_id", scoreWeek)
        .order("score", { ascending: false })
        .limit(1000),
      db
        .from("season_scores")
        .select("username,avatar_url,score,user_id")
        .eq("season_start", season.start)
        .order("score", { ascending: false })
        .limit(1000),
      db
        .from("profiles")
        .select("id,username,avatar_url,founding_member")
        .eq("hide_from_leaderboards", false)
        .order("username")
        .limit(1000),
      db
        .from("weekly_lineup_status")
        .select("user_id,allocated_points")
        .eq("week_id", w)
        .limit(1000),
      db
        .from("season_player_stats")
        .select("user_id,weeks_played,longest_streak,highest_weekly_score,average_weekly_score,best_week,two_hundred_point_weeks")
        .eq("season_start", season.start)
        .limit(1000),
      db.from("finalized_weeks").select("scores_finalized_at")
        .eq("week_id", w).maybeSingle(),
      db.rpc("today_scoring_status").single(),
      db.from("weekly_lineup_topics").select("topic_name")
        .eq("week_id", previousWeek).limit(1000),
      db.from("weekly_lineup_topics").select("category_id,topic_name,scoring_type")
        .eq("week_id", w).limit(1000),
      db.from("finalized_weeks").select("scores_finalized_at").eq("week_id", scoreWeek).maybeSingle(),
      db.from("weeks").select("lock_at").eq("id", scoreWeek).maybeSingle(),
      db.from("weekly_lineup_topics").select("category_id,topic_name,scoring_type").eq("week_id", scoreWeek).limit(1000),
      db.from("daily_scoring_lines").select("category_id,quantity").eq("week_id", scoreWeek),
      db.from("weekly_lineup_status").select("user_id")
        .eq("week_id", scoreWeek).eq("allocated_points", 100).limit(1000),
      loadSeasonParticipants(db, season.start, season.end),
      w === STUFF_A_BUS_WEEK
        ? db.from("stuff_a_bus_totals").select("buses").eq("week_id", w).maybeSingle()
        : Promise.resolve({ data: null }),
      u && hasScheduledPlay(w)
        ? db.rpc("survivor_pick_status", { p_week: w }).maybeSingle()
        : { data: null, error: null },
    ]);
    if (weekRef.current !== w) return;
    setSurvivorUnavailable(Boolean(survivor.error));
    if (!survivor.error) setSurvivorStatus(survivor.data as SurvivorPickStatus | null);
    if (hydratePicks || weekChanged) setSurvivorDraft(undefined);
    setPreviousTopicNames(priorTopics.error ? null :
      new Set((priorTopics.data || []).map((topic) => topic.topic_name.trim().toLowerCase())));
    const todayStatus = dailyStatus.data as DailyScoringStatus | null;
    dailyScoringVersionRef.current = todayStatus?.completed_at || "";
    setDailyScoringComplete(Boolean(todayStatus?.completed));
    bonusFinalizedRef.current = Boolean(finalization.data?.scores_finalized_at);
    setBonusFinalized(bonusFinalizedRef.current);
    setOfficialBusTotal(busTotal.data?.buses ?? null);
    const lockAt =
      pickWindowData?.closes_at || ws.data?.lock_at || defaultLockAt(w);
    const isLocked = !hasScheduledPlay(w) || (pickWindowData?.is_locked ?? Date.now() >= new Date(lockAt).getTime());
    if (!cats.error) {
      const allTopics = (cats.data || []).map((topic) =>
        w === STUFF_A_BUS_WEEK && topic.scoring_type === "closest_guess"
          ? { ...topic, name: STUFF_A_BUS_TOPIC, lineup_subtitle: "" }
          : topic,
      );
      if (isLocked && !currentTopics.error && currentTopics.data?.length) {
        const savedTopics = currentTopics.data.map((topic, index) => {
          const metadata = allTopics.find((category) => category.id === topic.category_id);
          return {
            id: topic.category_id,
            name: w === STUFF_A_BUS_WEEK && topic.scoring_type === "closest_guess" ? STUFF_A_BUS_TOPIC : topic.topic_name,
            scoring_type: topic.scoring_type,
            lineup_subtitle: metadata && metadata.name === topic.topic_name ? metadata.lineup_subtitle : "",
            display_order: metadata?.display_order ?? index,
          } as Category;
        }).sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name));
        setCategories(savedTopics);
      } else if (!isLocked || !currentTopics.error) {
        setCategories(allTopics.filter((topic) => topic.active) as Category[]);
      }
    }
    const scoresLocked = Date.now() >= new Date(scoreWeekSettings.data?.lock_at || defaultLockAt(scoreWeek)).getTime();
    setLeaderboardLocked(scoresLocked);
    leaderboardFinalizedRef.current = Boolean(scoreFinalization.data?.scores_finalized_at);
    setLeaderboardFinalized(leaderboardFinalizedRef.current);
    if (!scoreTopics.error) setLeaderboardTopics((scoreTopics.data || []).map((topic, index) => ({
      id: topic.category_id,
      name: scoreWeek === STUFF_A_BUS_WEEK && topic.scoring_type === "closest_guess" ? STUFF_A_BUS_TOPIC : topic.topic_name,
      scoring_type: topic.scoring_type,
      lineup_subtitle: "", display_order: index,
    })) as Category[]);
    lockedRef.current = isLocked;
    setLocked(isLocked);
    const counts: Record<string, number> = {};
    (ev.data || []).forEach(
      (e) =>
        (counts[e.category_id] = (counts[e.category_id] || 0) + e.quantity),
    );
    setEvents(counts);
    const publishedCounts: Record<string, number> = {};
    for (const line of scoreLines.data || []) publishedCounts[line.category_id] = (publishedCounts[line.category_id] || 0) + line.quantity;
    setPublished(scoreLines.error ? {} : publishedCounts);
    if (!scoreLines.error) setWeeklyBreakdown((current) => current && !current.frozen
      ? { ...current, occurrenceCounts: publishedCounts } : current);
    const submittedUsers = new Set(
      (lineupStatus.data || [])
        .filter((lineup) => lineup.allocated_points === 100)
        .map((lineup) => lineup.user_id),
    );
    setCompletedPickUsers(submittedUsers);
    setWeeklyEligibilityError(Boolean(lineupStatus.error || lb.error || scoreFinalization.error || scoreWeekSettings.error));
    const allPlayers = (profiles.data || []) as PlayerProfile[];
    const visiblePlayerIds = new Set(allPlayers.map((player) => player.id));
    setWeeklyActivePlayers(scoreLineupStatus.error || profiles.error ? null :
      new Set((scoreLineupStatus.data || [])
        .filter((lineup) => visiblePlayerIds.has(lineup.user_id))
        .map((lineup) => lineup.user_id)).size);

    const rawLeaders = buildLeaderboard(
      (lb.data || []) as Score[], allPlayers,
      new Set((scoreLineupStatus.data || []).map((lineup) => lineup.user_id)),
    );
    const rawSeasonLeaders = buildLeaderboard(
      (sl.data || []) as Score[], allPlayers, seasonParticipants,
    );
    const statsByPlayer = new Map(
      ((seasonStatsRows.data || []) as SeasonStatsRow[]).map((row) => [
        row.user_id,
        row,
      ]),
    );
    const nextSeasonStats: Record<string, SeasonStats> = {};
    allPlayers.forEach((player) => {
      const row = statsByPlayer.get(player.id);
      nextSeasonStats[player.id] = {
        weeksPlayed: row?.weeks_played ?? 0,
        longestStreak: row?.longest_streak ?? 0,
        highestWeeklyScore: row?.highest_weekly_score ?? 0,
        averageWeeklyScore: row?.average_weekly_score ?? 0,
        bestWeek: row?.best_week ?? null,
        twoHundredPointWeeks: row?.two_hundred_point_weeks ?? 0,
      };
    });
    setSeasonStats(nextSeasonStats);
    const avatarPaths = [
      ...new Set(
        [...rawLeaders, ...rawSeasonLeaders]
          .map((player) => player.avatar_url)
          .filter((path): path is string => Boolean(path)),
      ),
    ];
    const now = Date.now();
    const pathsToSign = avatarPaths.filter((path) => {
      const cached = avatarCacheRef.current.get(path);
      return !cached || cached.expiresAt <= now + 5 * 60_000;
    });
    const batches = Array.from(
      { length: Math.ceil(pathsToSign.length / 100) },
      (_, index) => pathsToSign.slice(index * 100, index * 100 + 100),
    );
    const signedBatches = await Promise.all(
      batches.map((batch) =>
        db.storage.from("avatars").createSignedUrls(batch, 3600),
      ),
    );
    signedBatches.forEach(({ data }) => {
      (data || []).forEach((item) => {
        if (item.path && item.signedUrl) {
          avatarCacheRef.current.set(item.path, {
            url: item.signedUrl,
            expiresAt: now + 3600_000,
          });
        }
      });
    });
    const withSignedAvatar = (player: Score) => ({
      ...player,
      avatar_url: player.avatar_url
        ? avatarCacheRef.current.get(player.avatar_url)?.url || null
        : null,
    });
    setLeaders(rawLeaders.map(withSignedAvatar));
    setSeasonLeaders(rawSeasonLeaders.map(withSignedAvatar));
    if (u && (hydratePicks || weekChanged)) {
      const [savedPicks, savedGuess, savedHot] = await Promise.all([
        db
          .from("picks")
          .select("category_id,points")
          .eq("week_id", w)
          .eq("user_id", u.id),
        db
          .from("birthday_predictions")
          .select("guess")
          .eq("week_id", w)
          .eq("user_id", u.id)
          .maybeSingle(),
        hotTopicWeek(w) ? db.from("hot_topic_picks").select("category_id")
          .eq("week_id", w).eq("user_id", u.id).maybeSingle() : Promise.resolve({data:null,error:null}),
      ]);
      if (weekRef.current !== w) return;
      if (savedPicks.error || savedGuess.error || savedHot.error) {
        setMessage(
          "Your saved lineup could not be refreshed. The displayed points have been retained.",
        );
      } else {
        const values: Record<string, number> = {};
        (savedPicks.data || []).forEach(
          (p) => (values[p.category_id] = p.points),
        );
        setPicks(values);
        setHotPick(savedHot.data?.category_id || "");
        setBirthdayGuess(savedGuess.data?.guess ?? null);
      }
    } else if (!u && weekChanged) {
      setPicks({});
      setBirthdayGuess(null);
    }
    setScoreRevision((revision) => revision + 1);
    if (showLoading) setLoading(false);
  }
  useEffect(() => {
    load();
    const refreshPickWindow = async () => {
      const nowForStatus = new Date();
      setShowScoringStatus(hasScheduledPlay(weekRef.current) && weekStart(nowForStatus) === weekRef.current && isBroadcastScoringWindow(nowForStatus));
      const [pickWindowResult, dailyStatusResult, scoreFinalResult] = await Promise.all([
        db.rpc("active_pick_window").single(),
        db.rpc("today_scoring_status").single(),
        db.from("finalized_weeks").select("scores_finalized_at").eq("week_id", scoreboardWeek(nowForStatus)).maybeSingle(),
      ]);
      const nextWindow = pickWindowResult.data as PickWindow | null;
      const todayStatus = dailyStatusResult.data as DailyScoringStatus | null;
      setDailyScoringComplete(
        Boolean(todayStatus?.completed),
      );
      if (scoreboardWeek(nowForStatus) !== leaderboardWeekRef.current ||
          (!scoreFinalResult.error && Boolean(scoreFinalResult.data?.scores_finalized_at) !== leaderboardFinalizedRef.current)) {
        await load({ showLoading: false, hydratePicks: false });
        return;
      }
      if (!nextWindow) return;
      if (!dailyStatusResult.error &&
          (todayStatus?.completed_at || "") !== dailyScoringVersionRef.current) {
        await load({ showLoading: false, hydratePicks: false });
        return;
      }
      if (nextWindow.active_week !== weekRef.current) {
        await load({ showLoading: false, hydratePicks: true });
      } else {
        const { data: finalization } = await db.from("finalized_weeks")
          .select("scores_finalized_at").eq("week_id", nextWindow.active_week)
          .maybeSingle();
        if (Boolean(finalization?.scores_finalized_at) !== bonusFinalizedRef.current) {
          await load({ showLoading: false, hydratePicks: false });
          return;
        }
        const isLocked = !hasScheduledPlay(nextWindow.active_week) || nextWindow.is_locked;
        if (isLocked !== lockedRef.current) {
          await load({ showLoading: false, hydratePicks: false });
          return;
        }
        setLocked(isLocked);

      }
    };
    const rolloverCheck = window.setInterval(refreshPickWindow, 60_000);
    const refreshVisibleData = () =>
      load({ showLoading: false, hydratePicks: false });
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshVisibleData();
    };
    window.addEventListener("focus", refreshVisibleData);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    const channel = db
      .channel("scores")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "daily_scoring_status" },
        refreshVisibleData,
      )
      .subscribe();
    return () => {
      window.clearInterval(rolloverCheck);
      window.removeEventListener("focus", refreshVisibleData);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      db.removeChannel(channel);
    };
  }, []);
  const season = displayedSeason(week);
  const hot = hotTopicWeek(week);
  const ranking = leaderboardTopics.filter(t => t.scoring_type === "allocation")
    .map(t => ({...t, count: published[t.id] || 0}))
    .sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
  const stuffABus = week === STUFF_A_BUS_WEEK;
  const seasonBreak = !hasScheduledPlay(week);
  const allocationCategories = categories.filter(
      (c) => c.scoring_type === "allocation",
    ),
    birthdayCategory = categories.find(
      (c) => c.scoring_type === "closest_guess",
    ),
    total = allocationCategories.reduce((a, c) => a + (picks[c.id] || 0), 0),
    birthdayActual = stuffABus ? officialBusTotal ?? 0 : birthdayCategory ? events[birthdayCategory.id] || 0 : 0,
    bonus = bonusFinalized ? birthdayBonus(birthdayGuess, birthdayActual) : 0,
    selectedWeeklyPlayer = leaders.find(
      (player) => player.user_id === selectedWeeklyUserId,
    ),
    selectedSeasonPlayer = seasonLeaders.find(
      (player) => player.user_id === selectedSeasonUserId,
    ),
    selectedSeasonPlayerStats = selectedSeasonPlayer
      ? seasonStats[selectedSeasonPlayer.user_id]
      : undefined,
    selectedSeasonRank = selectedSeasonPlayer
      ? seasonLeaders.findIndex(
          (player) => player.user_id === selectedSeasonPlayer.user_id,
        ) + 1
      : 0;
  const currentSeasonRank = user && (seasonStats[user]?.weeksPlayed ?? 0) > 0
    ? seasonLeaders.findIndex((player) => player.user_id === user) + 1
    : 0;
  const leaderboardBirthdayCategory = leaderboardTopics.find((topic) => topic.scoring_type === "closest_guess");
  async function showWeeklyBreakdown(playerId: string) {
    if (!leaderboardLocked) return;
    if (selectedWeeklyUserId === playerId) {
      breakdownRequestRef.current++;
      setSelectedWeeklyUserId(null);
      setWeeklyBreakdown(null);
      return;
    }
    const requestId = ++breakdownRequestRef.current;
    setSelectedWeeklyUserId(playerId);
    setWeeklyBreakdown(null);
    setBreakdownError("");
    setBreakdownLoading(true);
    const hotResult = hotTopicWeek(leaderboardWeek)
      ? await db.from("hot_topic_picks").select("topic_name,earned")
        .eq("week_id",leaderboardWeek).eq("user_id",playerId).maybeSingle()
      : { data: null, error: null };
    if (requestId !== breakdownRequestRef.current) return;
    if (hotResult.error) {
      setBreakdownError("Unable to load this lineup right now.");
      setBreakdownLoading(false);
      return;
    }
    if (leaderboardFinalized) {
      const snapshot = await db.from("weekly_score_details")
        .select("category_id,topic_name,scoring_type,allocated_points,occurrences,earned,guess")
        .eq("week_id", leaderboardWeek).eq("user_id", playerId);
      if (requestId !== breakdownRequestRef.current) return;
      if (snapshot.error) setBreakdownError("Unable to load this lineup right now.");
      else setWeeklyBreakdown({ hot: hotResult.data, picks: [], guess: null, frozen: (snapshot.data || []) as FrozenLine[] });
      setBreakdownLoading(false);
      return;
    }
    const [savedPicks, savedGuess, completedLines] = await Promise.all([
      db.from("picks").select("category_id,points,categories(name)")
        .eq("week_id", leaderboardWeek).eq("user_id", playerId),
      db.from("birthday_predictions").select("guess")
        .eq("week_id", leaderboardWeek).eq("user_id", playerId).maybeSingle(),
      db.from("daily_scoring_lines").select("category_id,quantity")
        .eq("week_id", leaderboardWeek),
    ]);
    if (requestId !== breakdownRequestRef.current) return;
    // The database enforces the lock too, including for direct API requests.
    if (savedPicks.error || savedGuess.error || completedLines.error) {
      setBreakdownError("Unable to load this lineup right now.");
    } else {
      const namedPicks = ((savedPicks.data || []) as unknown as PickWithTopic[]).map((pick) => ({
        category_id: pick.category_id,
        points: pick.points,
        topic_name: Array.isArray(pick.categories) ? pick.categories[0]?.name : pick.categories?.name,
      }));
      if (namedPicks.some((pick) => !pick.topic_name)) {
        setBreakdownError("Unable to load this lineup's topic names right now. Please try again.");
      } else {
        const occurrenceCounts: Record<string, number> = {};
        for (const line of completedLines.data || []) {
          occurrenceCounts[line.category_id] =
            (occurrenceCounts[line.category_id] || 0) + line.quantity;
        }
        setWeeklyBreakdown({ hot: hotResult.data, picks: namedPicks, guess: savedGuess.data?.guess ?? null, occurrenceCounts });
      }
    }
    setBreakdownLoading(false);
  }
  async function save() {
    if (saveInProgress.current) return;
    saveInProgress.current = true;
    setSaving(true);
    setMessage("");
    const body: Pick[] = allocationCategories.map((c) => ({
      category_id: c.id,
      points: picks[c.id] || 0,
    }));
    const survivorChange = survivorStatus?.eligible && !survivorUnavailable ? survivorDraft : undefined;
    try {
      const response = await fetch("/api/picks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          week,
          picks: body,
          birthday_guess: hot ? undefined : birthdayGuess,
          hot_topic: hot ? hotPick : undefined,
          survivor_category: survivorChange,
        }),
      });
      const data = await response.json();
      const guess = hot ? "Hot Topic Bonus pick" : stuffABus ? "Stuff-A-Bus guess" : "birthday guess";
      const saved = survivorChange === undefined ? `Lineup and ${guess}` : `Lineup, ${guess}, and Survivor selection`;
      setMessage(response.ok ? `${saved} saved successfully.` : data.error || "Unable to save");
      if (response.ok) {
        await load({ showLoading: false, hydratePicks: true });
      }
    } catch {
      setMessage("Unable to save your picks. Please try again.");
    } finally {
      setSaving(false);
      saveInProgress.current = false;
    }
  }
  return (
    <>
      <h1>Mooberball</h1>
      <p className="muted">
        Make your picks. Follow the show. Climb the leaderboard. · 100 points
        per week · 25 points maximum per category
      </p>
      <div className="grid">
        <PersonalScores userId={user} revision={scoreRevision} season={season}
          seasonRank={currentSeasonRank} seasonPlayers={seasonLeaders.length} />
        <div className="panel">
          <div className="muted">LINEUP STATUS</div>
          <h2 className={!loading && !locked ? "picks-open-heading" : undefined}>{loading ? "Checking lineup…" : seasonBreak ? "Season break" : locked ? "Locked" : "Open for picks"}</h2>
          {!seasonBreak && <div className="muted">{total} / 100 points allocated</div>}
        </div>
      </div>
      {showScoringStatus && <div
        className={`daily-scoring-status ${
          bonusFinalized || dailyScoringComplete ? "daily-scoring-complete" : "daily-scoring-pending"
        }`}
        role="status"
      >
        <strong>
          {bonusFinalized
            ? hot ? "This week’s scores are final, including the Hot Topic Bonus." : stuffABus ? "This week’s scores are final, including the Stuff-A-Bus bonus." : "This week’s scores are final, including the birthday bonus."
            : dailyScoringComplete
            ? "Today’s scoring is complete."
            : "Today’s scoring has not yet been completed."}
        </strong>
      </div>}
      {!seasonBreak && <WeeklyRecap userId={user} finalized={bonusFinalized} season={season} />}
      <div className="tabs">
        <button
          className={tab === "picks" ? "active" : ""}
          onClick={() => setTab("picks")}
        >
          My picks
        </button>
        <button
          className={tab === "weekly" ? "active" : ""}
          onClick={() => {
            setTab("weekly");
            void load({ showLoading: false, hydratePicks: false });
          }}
        >
          Weekly leaderboard
        </button>
        <button
          className={tab === "season" ? "active" : ""}
          onClick={() => {
            setTab("season");
            void load({ showLoading: false, hydratePicks: false });
          }}
        >
          Season leaderboard
        </button>
        <button
          className={tab === "log" ? "active" : ""}
          onClick={() => setTab("log")}
        >
          Scoring log
        </button>
      </div>
      {loading ? (
        <p>Loading game…</p>
      ) : tab === "picks" && seasonBreak ? (
        <div className="panel">
          <h2>Season break</h2>
          {week < STUFF_A_BUS_WEEK ? <p>Stuff-A-Bus picks open Friday, Nov. 27 at 5 p.m. Eastern.</p> : week < SECOND_SEASON_START ? <p>Season Two picks open Friday, January 1 at 5 p.m. Eastern.</p> : <p>Picks will reopen when the next season is scheduled.</p>}
        </div>
      ) : tab === "picks" ? (
        <div className="panel">
          <h2>{stuffABus ? "Stuff-A-Bus lineup" : "Weekly lineup"}</h2>
          {!user && (
            <p>
              <a href="/signup">Create an account</a> or{" "}
              <a href="/login">log in</a> to save your picks.
            </p>
          )}
          {allocationCategories.length < 4 && (
            <p className="error">
              Commissioner: add at least four active point categories before
              accepting lineups.
            </p>
          )}
          {allocationCategories.map((c) => {
            const currentPoints = picks[c.id] || 0;
            const pointsRemaining = Math.max(0, 100 - total);
            return (
              <div key={c.id} className="panel">
                <div className="row">
                  <span className="lineup-topic-title">
                    <strong>{c.name}</strong>
                    {!locked && previousTopicNames &&
                      !previousTopicNames.has(c.name.trim().toLowerCase()) && (
                        <span className="new-topic-badge" title="This topic wasn’t in last week’s lineup">New this week</span>
                      )}
                  </span>
                  <strong>{currentPoints} pts</strong>
                </div>
                {c.lineup_subtitle.trim() && (
                  <p className="muted lineup-subtitle">{c.lineup_subtitle}</p>
                )}
                <p className="muted">
                  {events[c.id] || 0} occurrences ·{" "}
                  {currentPoints * (events[c.id] || 0)} points earned
                </p>
                <input
                  aria-label={`Points for ${c.name}`}
                  type="range"
                  min="0"
                  max="25"
                  step="1"
                  value={currentPoints}
                  disabled={loading || locked || !user}
                  onChange={(e) => {
                    const requestedPoints = Number(e.target.value);
                    setPicks((currentPicks) => {
                      const otherPoints = allocationCategories.reduce(
                        (sum, category) =>
                          category.id === c.id
                            ? sum
                            : sum + (currentPicks[category.id] || 0),
                        0,
                      );
                      return {
                        ...currentPicks,
                        [c.id]: Math.min(
                          requestedPoints,
                          25,
                          Math.max(0, 100 - otherPoints),
                        ),
                      };
                    });
                  }}
                />
                <div className="slider-status" aria-live="polite">
                  <span>{currentPoints} points on this topic</span>
                  <strong>{pointsRemaining} points left</strong>
                </div>
              </div>
            );
          })}
          {hot && (
            <section className="survivor-pick hot-topic">
              <label htmlFor="hot-topic"><strong>🔥 Hot Topic Bonus</strong> · 50 points</label>
              <p id="hot-help">Which topic will happen the most this week? Pick any topic, even one with zero points. All topics tied for the lead win.</p>
              <select id="hot-topic" required aria-describedby="hot-help" value={hotPick}
                disabled={loading || saving || locked}
                onChange={event => setHotPick(event.target.value)}>
                <option value="">{locked ? "No pick saved" : "Choose your Hot Topic"}</option>
                {allocationCategories.map(t => <option value={t.id} key={t.id}>{t.name}</option>)}
              </select>
              <small>Scored at finalization. Your 100 lineup points and Survivor pick are separate.</small>
            </section>
          )}
          {!hot && birthdayCategory && (
            <div className="panel">
              <h3 className="lineup-topic-title">
                {birthdayCategory.name}
                {!stuffABus && !locked && previousTopicNames &&
                  !previousTopicNames.has(birthdayCategory.name.trim().toLowerCase()) && (
                    <span className="new-topic-badge" title="This topic wasn’t in last week’s lineup">New this week</span>
                  )}
              </h3>
              {birthdayCategory.lineup_subtitle.trim() && (
                <p className="muted lineup-subtitle">{birthdayCategory.lineup_subtitle}</p>
              )}
              <p className="muted">
                {bonusFinalized
                  ? `${birthdayActual} ${stuffABus ? "buses filled" : "occurrences"} · ${bonus} bonus points earned`
                  : stuffABus
                    ? "Enter one prediction for the total number of buses filled during the entire Nov. 30–Dec. 4 toy drive. Closest guess wins the Stuff-A-Bus challenge."
                    : "Bonus points are awarded after the commissioner finalizes this week’s scores."}
              </p>
              <label>
                Your guess
                <input
                  aria-label={stuffABus ? "Total buses filled guess" : "Birthday wishes guess"}
                  type="number"
                  min="0"
                  max="500"
                  step="1"
                  value={birthdayGuess ?? ""}
                  disabled={loading || locked || !user}
                  onChange={(e) =>
                    setBirthdayGuess(
                      e.target.value === "" ? null : Number(e.target.value),
                    )
                  }
                />
              </label>
              <p className="muted">
                Exact guess: 50 bonus points. Each number away subtracts 2
                points, down to a minimum of 5. Awarded only when this week’s
                scores are finalized.
              </p>
            </div>
          )}
          {survivorStatus && (survivorStatus.eligible || survivorStatus.selected_category) && (
            <div className="survivor-pick">
              <label htmlFor="survivor-topic"><strong>Survivor pick</strong> <span className="muted">(optional)</span></label>
              <select
                id="survivor-topic"
                value={survivorChoice ?? ""}
                disabled={loading || saving || locked || survivorUnavailable || !survivorStatus.eligible}
                onChange={(event) => setSurvivorDraft(event.target.value || null)}
                aria-describedby="survivor-pick-help"
              >
                <option value="">No Survivor pick</option>
                {survivorChoice && !allocationCategories.some((topic) => topic.id === survivorChoice) &&
                  <option value={survivorChoice}>Previously saved topic</option>}
                {allocationCategories.map((topic) => (
                  <option key={topic.id} value={topic.id} disabled={survivorStatus.used_categories.includes(topic.id)}>
                    {topic.name}{survivorStatus.used_categories.includes(topic.id) ? " (already used)" : ""}
                  </option>
                ))}
              </select>
              <p className="muted" id="survivor-pick-help">
                Pick one topic to happen this week. Each topic can be used once per season. <a href="/survivor">Survivor rules and standings</a>
              </p>
              {survivorUnavailable && <p role="status" className="muted">Survivor picks are temporarily unavailable.</p>}
            </div>
          )}
          <div className="row">
            <strong>{Math.max(0, 100 - total)} points remaining</strong>
            <button
              disabled={
                !user ||
                loading ||
                saving ||
                locked ||
                total !== 100 ||
                allocationCategories.length < 4 ||
                (hot ? !allocationCategories.some(t => t.id === hotPick) : birthdayGuess === null)
              }
              onClick={save}
            >
              {saving ? "Saving…" : "Save lineup"}
            </button>
          </div>
          {message && (
            <p className={message.includes("success") ? "success" : "error"}>
              {message}
            </p>
          )}
        </div>
      ) : tab === "weekly" || tab === "season" ? (
        <div className="panel">
          <h2>{tab === "weekly" ? "Weekly" : "Season"} leaderboard</h2>
          {tab === "weekly" && <p className="muted">
            Week beginning {formatDate(leaderboardWeek)} · {leaderboardFinalized ? "Final scores" : "Completed daily scores"}
            <br />
            {weeklyActivePlayers === null
              ? "Active player count unavailable"
              : `${weeklyActivePlayers} active ${weeklyActivePlayers === 1 ? "player" : "players"} · Picks submitted for this week`}
            {week !== leaderboardWeek && <><br />Pick-status badges show whether next week’s picks are in.</>}
          </p>}
          {tab === "weekly" && hotTopicWeek(leaderboardWeek) && leaderboardLocked && (
            <section className="hot-topic">
              <h3>🔥 Hot Topic Bonus · {leaderboardFinalized ? "Final standings" : "Live standings"}</h3>
              {ranking[0]?.count > 0 ? <>
                <p>{leaderboardFinalized ? "Every winning pick earned 50 points." : "Counts update after each scored show. All ties for first qualify."}</p>
                {ranking.map(t => <div key={t.id} className="row">
                  <span>{t.count === ranking[0].count && (leaderboardFinalized ? "🏆 " : "🔥 ")}{t.name}</span>
                  <strong>{t.count}</strong>
                </div>)}
              </> : <p>{leaderboardFinalized ? "No occurrences this week. No bonus awarded." : "Waiting for the first scored occurrence."}</p>}
            </section>
          )}
          {tab === "season" && (
            <p className="muted season-leaderboard-dates">
              {season.label} · {formatDate(season.start)} through {formatDate(season.end)}
              <br />Season points are added when each week is finalized.
            </p>
          )}
          <div
            className="leaderboard-scroll"
            tabIndex={0}
            aria-label={`${tab === "weekly" ? "Weekly" : "Season"} leaderboard, scroll for more players`}
          >
            <table>
            <thead>
              <tr>
                <th>Rank</th>
                <th>Player</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              {(tab === "weekly" ? leaders : seasonLeaders).map((p, i) => (
                <tr key={p.user_id}>
                  <td>{tab === "weekly"
                    ? leaders.findIndex((player) => player.score === p.score) + 1
                    : i + 1}</td>
                  <td>
                    <span className="player-cell">
                      <Avatar name={p.username} url={p.avatar_url} size={34} />
                      <span className="player-name-line">
                        {tab === "season" ? (
                          <button
                            type="button"
                            className="leaderboard-user-button"
                            onClick={() =>
                              setSelectedSeasonUserId((selected) =>
                                selected === p.user_id ? null : p.user_id,
                              )
                            }
                            aria-expanded={selectedSeasonUserId === p.user_id}
                          >
                            {p.username}
                          </button>
                        ) : leaderboardLocked ? (
                          <button
                            type="button"
                            className="leaderboard-user-button"
                            onClick={() => void showWeeklyBreakdown(p.user_id)}
                            aria-expanded={selectedWeeklyUserId === p.user_id}
                          >
                            {p.username}
                          </button>
                        ) : (
                          <span>{p.username}</span>
                        )}
                        {p.founding_member && <FoundingBadge />}
                        {tab === "season" && <SeasonTrophy rank={i + 1} />}
                        {tab === "weekly" && (
                          <span
                            className={`pick-status-badge ${
                              completedPickUsers.has(p.user_id)
                                ? "pick-status-complete"
                                : "pick-status-incomplete"
                            }`}
                            data-tooltip={
                              completedPickUsers.has(p.user_id)
                                ? "Picks are in!"
                                : "Points still remaining."
                            }
                            aria-label={
                              completedPickUsers.has(p.user_id)
                                ? "Picks are in!"
                                : "Points still remaining."
                            }
                            role="img"
                            tabIndex={0}
                          >
                            {completedPickUsers.has(p.user_id) ? "✓" : "?"}
                          </span>
                        )}
                      </span>
                    </span>
                  </td>
                  <td>{p.score}</td>
                </tr>
              ))}
            </tbody>
            </table>
          </div>
          {tab === "weekly" && weeklyEligibilityError && leaderboardLocked && (
            <p className="error" role="alert">Unable to load submitted lineups. Please refresh the page.</p>
          )}
          {tab === "weekly" && !weeklyEligibilityError && leaderboardLocked && leaders.length === 0 && (
            <p className="muted">No players are available on the leaderboard yet.</p>
          )}
          {tab === "weekly" && leaderboardLocked && selectedWeeklyPlayer && (
            <section className="season-stats-card" aria-live="polite">
              <div className="season-stats-heading">
                <div className="profile-heading">
                  <Avatar name={selectedWeeklyPlayer.username} url={selectedWeeklyPlayer.avatar_url} size={48} />
                  <div>
                    <span className="eyebrow">Week beginning {formatDate(leaderboardWeek)}</span>
                    <h3>{selectedWeeklyPlayer.username}&apos;s lineup</h3>
                    {selectedWeeklyPlayer.founding_member && <FoundingBadge />}
                    <p className="muted">Counts and earned points include completed days only.</p>
                  </div>
                </div>
                <button type="button" className="season-stats-close"
                  onClick={() => { breakdownRequestRef.current++; setSelectedWeeklyUserId(null); setWeeklyBreakdown(null); }}
                  aria-label="Close weekly lineup">×</button>
              </div>
              {breakdownLoading ? <p>Loading lineup…</p> : breakdownError ? (
                <p className="error">{breakdownError}</p>
              ) : weeklyBreakdown ? (
                weeklyBreakdown.picks.length === 0 && !weeklyBreakdown.frozen?.length ? <p>No lineup submitted for this week.</p> : (
                  <>
                    <div className="weekly-breakdown-header muted">
                      <span>Topic</span><span>Allocated</span><span>Occurrences</span><span>Earned</span>
                    </div>
                    {weeklyBreakdown.frozen ? weeklyBreakdown.frozen.filter((line) => line.scoring_type === "allocation").map((line) => (
                      <div className="weekly-breakdown-row" key={line.category_id}>
                        <strong>{line.topic_name}</strong><span>{line.allocated_points}</span>
                        <span>{line.occurrences}</span><strong>{line.earned}</strong>
                      </div>
                    )) : weeklyBreakdown.picks.map((pick) => {
                      const topic = leaderboardTopics.find((c) => c.id === pick.category_id);
                      const count = weeklyBreakdown.occurrenceCounts?.[pick.category_id] || 0;
                      return (
                        <div className="weekly-breakdown-row" key={pick.category_id}>
                          <strong>{pick.topic_name || topic?.name || "Topic unavailable"}</strong>
                          <span>{pick.points}</span><span>{count}</span>
                          <strong>{pick.points * count}</strong>
                        </div>
                      );
                    })}
                    {weeklyBreakdown.frozen?.filter((line) => line.scoring_type === "closest_guess").map((line) => (
                      <div className="weekly-breakdown-row" key={line.category_id}>
                        <strong>Bonus: {leaderboardWeek === STUFF_A_BUS_WEEK ? STUFF_A_BUS_TOPIC : line.topic_name}</strong><span>Guess: {line.guess}</span>
                        <span>{line.occurrences}</span><strong>{line.earned}</strong>
                      </div>
                    ))}
                    {!weeklyBreakdown.frozen && leaderboardBirthdayCategory && (
                      <div className="weekly-breakdown-row">
                        <strong>{leaderboardBirthdayCategory.name}</strong>
                        <span>Guess: {weeklyBreakdown.guess ?? "—"}</span>
                        <span>{leaderboardFinalized ? weeklyBreakdown.occurrenceCounts?.[leaderboardBirthdayCategory.id] || 0 : "Pending"}</span>
                        <strong>{leaderboardFinalized ? birthdayBonus(weeklyBreakdown.guess, weeklyBreakdown.occurrenceCounts?.[leaderboardBirthdayCategory.id] || 0) : "Pending"}</strong>
                      </div>
                    )}
                    {weeklyBreakdown.hot && <div className="weekly-breakdown-row">
                      <strong>🔥 Hot Topic Bonus</strong><span style={{gridColumn:"span 2"}}>{weeklyBreakdown.hot.topic_name}</span>
                      <strong>{weeklyBreakdown.hot.earned ?? "Pending"}</strong>
                    </div>}
                    <div className="weekly-breakdown-total">
                      <strong>Weekly score</strong>
                      <strong>{weeklyBreakdown.frozen
                        ? weeklyBreakdown.frozen.reduce((sum, line) => sum + line.earned, 0) + (weeklyBreakdown.hot?.earned || 0)
                        : weeklyBreakdown.picks.reduce((sum, pick) =>
                            sum + pick.points * (weeklyBreakdown.occurrenceCounts?.[pick.category_id] || 0), 0)
                          + (leaderboardFinalized && leaderboardBirthdayCategory
                            ? birthdayBonus(weeklyBreakdown.guess, weeklyBreakdown.occurrenceCounts?.[leaderboardBirthdayCategory.id] || 0)
                            : 0)} pts</strong>
                    </div>
                  </>
                )
              ) : null}
            </section>
          )}
          {tab === "season" &&
            selectedSeasonPlayer &&
            selectedSeasonPlayerStats && (
              <section className="season-stats-card" aria-live="polite">
                <div className="season-stats-heading">
                  <div className="profile-heading">
                    <Avatar
                      name={selectedSeasonPlayer.username}
                      url={selectedSeasonPlayer.avatar_url}
                      size={48}
                    />
                    <div>
                      <span className="eyebrow">Season profile</span>
                      <h3>{selectedSeasonPlayer.username}</h3>
                      {selectedSeasonPlayer.founding_member && <FoundingBadge />}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="season-stats-close"
                    onClick={() => setSelectedSeasonUserId(null)}
                    aria-label="Close season statistics"
                  >
                    ×
                  </button>
                </div>
                <div className="season-stats-grid">
                  <div className="season-stat"><span>Season rank</span><strong>#{selectedSeasonRank}</strong></div>
                  <div className="season-stat"><span>Total points</span><strong>{selectedSeasonPlayer.score}</strong></div>
                  <div className="season-stat"><span>Weeks played</span><strong>{selectedSeasonPlayerStats.weeksPlayed}</strong></div>
                  <div className="season-stat"><span>Longest streak</span><strong>{selectedSeasonPlayerStats.longestStreak} {selectedSeasonPlayerStats.longestStreak === 1 ? "week" : "weeks"}</strong></div>
                  <div className="season-stat"><span>Highest weekly score</span><strong>{selectedSeasonPlayerStats.highestWeeklyScore}</strong></div>
                  <div className="season-stat"><span>Average per week</span><strong>{selectedSeasonPlayerStats.averageWeeklyScore}</strong></div>
                  <div className="season-stat"><span>Best week</span><strong>{selectedSeasonPlayerStats.bestWeek ? formatDate(selectedSeasonPlayerStats.bestWeek) : "—"}</strong></div>
                  <div className="season-stat"><span>200+ point weeks</span><strong>{selectedSeasonPlayerStats.twoHundredPointWeeks}</strong></div>
                </div>
                {selectedSeasonPlayerStats.weeksPlayed === 0 && (
                  <p className="muted season-stats-note">No official season weeks played yet.</p>
                )}
                <p className="muted season-stats-note">
                  {season.label} · {formatDate(season.start)} through {formatDate(season.end)}
                </p>
              </section>
            )}
        </div>
      ) : <ScoringLog currentWeek={week} />}
    </>
  );
}
