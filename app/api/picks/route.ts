import { NextResponse } from "next/server";
import { serverClient } from "../../../lib/server";
import { hasScheduledPlay, STUFF_A_BUS_WEEK, validPicks } from "../../../lib/game";

export async function POST(req: Request) {
  const db = await serverClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "Log in first" }, { status: 401 });

  try {
    const { week, picks, birthday_guess, survivor_category } = await req.json();
    if (typeof week !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(week) || !Array.isArray(picks)) {
      throw new Error("Invalid lineup");
    }
    if (!hasScheduledPlay(week)) throw new Error("No picks are scheduled for this week");
    if (!Number.isInteger(birthday_guess) || birthday_guess < 0 || birthday_guess > 500) {
      const topic = week === STUFF_A_BUS_WEEK ? "Stuff-A-Bus" : "birthday-wishes";
      throw new Error(`Enter a ${topic} guess between 0 and 500`);
    }
    if (survivor_category !== undefined && survivor_category !== null &&
        (typeof survivor_category !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(survivor_category))) {
      throw new Error("Invalid Survivor topic");
    }
    const { data: cats, error: categoryError } = await db.from("categories")
      .select("id").eq("active", true).eq("scoring_type", "allocation");
    if (categoryError) throw new Error("Unable to load lineup topics");
    if (!validPicks(picks, (cats || []).map((category) => category.id))) {
      throw new Error("Allocate exactly 100 points, maximum 25 per category");
    }
    const lineup = { p_week: week, p_picks: picks, p_birthday_guess: birthday_guess };
    const { error } = survivor_category === undefined
      ? await db.rpc("submit_lineup", lineup)
      : await db.rpc("submit_lineup_with_survivor", { ...lineup, p_survivor_category: survivor_category });
    if (error) throw new Error(error.message);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid request" }, { status: 400 });
  }
}
