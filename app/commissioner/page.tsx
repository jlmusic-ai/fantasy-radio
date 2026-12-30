"use client";
import { useEffect, useRef, useState } from "react";
import { browserClient } from "../../lib/supabase";
import { pickingWeek, seasonStart } from "../../lib/game";
type Category = {
  id: string;
  name: string;
  lineup_subtitle: string;
  scoring_type: "allocation" | "closest_guess";
  display_order: number;
};
const PITTSBURGH = "America/New_York";

function formatPittsburghDateTime(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PITTSBURGH,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || "";
  return `${value("year")}-${value("month")}-${value("day")}T${value("hour")}:${value("minute")}`;
}

function pittsburghDateTimeToUtc(local: string) {
  const guess = new Date(`${local}:00Z`);
  const zoneName = new Intl.DateTimeFormat("en-US", {
    timeZone: PITTSBURGH,
    timeZoneName: "shortOffset",
  })
    .formatToParts(guess)
    .find((part) => part.type === "timeZoneName")?.value;
  const match = zoneName?.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const offsetMinutes = match
    ? (match[1] === "-" ? -1 : 1) *
      (Number(match[2]) * 60 + Number(match[3] || 0))
    : -240;
  return new Date(guess.getTime() - offsetMinutes * 60_000).toISOString();
}

function DatePicker({
  label,
  type,
  value,
  onChange,
}: {
  label: string;
  type: "date" | "datetime-local";
  value: string;
  onChange: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label>
      {label}
      <div className="date-picker">
        <input
          ref={input}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          aria-label={`Open calendar for ${label}`}
          onClick={() => input.current?.showPicker?.()}
        >
          📅 Choose
        </button>
      </div>
    </label>
  );
}

export default function Commissioner() {
  const db = browserClient();
  const [allowed, setAllowed] = useState(false),
    [checkedIds, setCheckedIds] = useState<string[]>([]),
    [restoring, setRestoring] = useState(false),
    [restoreMsg, setRestoreMsg] = useState(""),
    [removed, setRemoved] = useState<Category[]>([]),
    [categories, setCategories] = useState<Category[]>([]),
    [week, setWeek] = useState(pickingWeek(new Date())),
    [weekMsg, setWeekMsg] = useState(""),
    [savingWeek, setSavingWeek] = useState(false),
    [topicMsg, setTopicMsg] = useState(""),
    [newTopicName, setNewTopicName] = useState(""),
    [newTopicSubtitle, setNewTopicSubtitle] = useState(""),
    [addingTopic, setAddingTopic] = useState(false),
    [removingTopic, setRemovingTopic] = useState<string | null>(null),
    [lock, setLock] = useState(`${pickingWeek(new Date())}T06:00`);
  const pointTopicCount = categories.filter((topic) => topic.scoring_type === "allocation").length;
  async function load() {
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) return;
    const { data: p } = await db
      .from("profiles")
      .select("is_commissioner")
      .eq("id", user.id)
      .single();
    if (!p?.is_commissioner) return;
    setAllowed(true);
    const [c, savedWeek] = await Promise.all([
      db
        .from("categories")
        .select("id,name,lineup_subtitle,scoring_type,display_order,active")
        .order("display_order")
        .order("name"),
      db.from("weeks").select("lock_at").eq("id", week).maybeSingle(),
    ]);
    if (c.error) {
      setTopicMsg("Could not load lineup topics. Please refresh.");
      return;
    }
    const rows: (Category & { active: boolean })[] = c.data;
    setCategories(rows.filter(item => item.active && item.scoring_type === "allocation"));
    setRemoved(rows.filter(item => !item.active && item.scoring_type === "allocation")
      .sort((a, b) => a.name.localeCompare(b.name)));
    setLock(
      savedWeek.data?.lock_at
        ? formatPittsburghDateTime(savedWeek.data.lock_at)
        : `${week}T06:00`,
    );
  }
  useEffect(() => {
    load();
  }, [week]);
  async function createWeek() {
    if (!lock) {
      setWeekMsg("Choose a lineup lock date and time.");
      return;
    }
    setSavingWeek(true);
    setWeekMsg("");
    const utc = pittsburghDateTimeToUtc(lock);
    const { error } = await db
      .from("weeks")
      .upsert({ id: week, lock_at: utc, season_start: seasonStart(week) });
    setSavingWeek(false);
    setWeekMsg(
      error
        ? `Could not update week: ${error.message}`
        : `Week updated. Picks ${new Date(utc).getTime() > Date.now() ? "are open" : "remain locked because the deadline has passed"}.`,
    );
    if (!error) await load();
  }
  async function lockWeekNow() {
    if (!confirm(`Lock picks immediately for the week of ${week}?`)) return;
    setSavingWeek(true);
    setWeekMsg("");
    const now = new Date().toISOString();
    const { error } = await db
      .from("weeks")
      .upsert({ id: week, lock_at: now, season_start: seasonStart(week) });
    setSavingWeek(false);
    setWeekMsg(
      error
        ? `Could not lock picks: ${error.message}`
        : "Picks are now locked.",
    );
    if (!error) await load();
  }
  function editTopic(id: string, field: "name" | "lineup_subtitle", value: string) {
    setCategories((items) =>
      items.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    );
  }
  async function saveTopic(item: Category) {
    const name = item.name.trim();
    if (!name) {
      setTopicMsg("Topic name is required.");
      return;
    }
    const { error } = await db
      .from("categories")
      .update({ name, lineup_subtitle: item.lineup_subtitle.trim() })
      .eq("id", item.id);
    setTopicMsg(error?.code === "23505" ? "That name is already in use. Check the lineup and Restore Topic." : error ? error.message : "Weekly lineup topic saved.");
    if (!error) load();
  }
  const matchingRemoved = removed.find(item =>
    item.name.trim().toLowerCase() === newTopicName.trim().toLowerCase()
  );
  const nextOrder = Math.max(0, ...categories.map(item => item.display_order)) + 10;

  const selected = removed.filter(item => checkedIds.includes(item.id));
  async function restoreSelected() {
    if (!selected.length || restoring || addingTopic || removingTopic) return;
    setRestoring(true);
    setRestoreMsg("");
    setTopicMsg("");
    const failed: string[] = [];
    let count = 0;
    try {
      for (const item of selected) {
        const { data, error } = await db.from("categories")
          .update({ active: true, display_order: nextOrder + count * 10 })
          .eq("id", item.id).eq("active", false).eq("scoring_type", "allocation")
          .select("id").maybeSingle();
        if (error || !data) failed.push(item.id);
        else count++;
      }
      setCheckedIds(failed);
      await load();
      setRestoreMsg(`Restored ${count} of ${selected.length} selected topics.` +
        (failed.length ? " Check the list and retry any remaining selections." : ""));
    } catch {
      setRestoreMsg("Could not confirm all changes. Refresh to check the lineup before retrying.");
    } finally {
      setRestoring(false);
    }
  }

  async function addTopic() {
    const name = newTopicName.trim();
    if (!name) {
      setTopicMsg("Topic name is required.");
      return;
    }
    if (matchingRemoved) {
      setTopicMsg("Select this topic in Restore Topic below.");
      return;
    }
    if (categories.some(item => item.name.trim().toLowerCase() === name.toLowerCase())) {
      setTopicMsg("That topic is already in the lineup.");
      return;
    }
    setAddingTopic(true);
    setTopicMsg("");
    const { error } = await db.from("categories").insert({
      name,
      description: "",
      lineup_subtitle: newTopicSubtitle.trim(),
      active: true,
      scoring_type: "allocation",
      display_order: nextOrder,
    });
    setAddingTopic(false);
    if (error) {
      setTopicMsg(error.code === "23505" ? "That name is already in use. Check the lineup and Restore Topic." : error.message);
      return;
    }
    setNewTopicName("");
    setNewTopicSubtitle("");
    setTopicMsg("New weekly lineup topic added.");
    await load();
  }
  async function removeTopic(item: Category) {
    if (removingTopic || !window.confirm(
      `Remove “${item.name}” from future lineups and the Rules page bubbles? Previously earned points will remain unchanged.`,
    )) return;
    setRemovingTopic(item.id);
    setTopicMsg("");
    const { error } = await db.rpc("retire_lineup_topic", { p_topic_id: item.id });
    setRemovingTopic(null);
    setTopicMsg(error ? error.message : `“${item.name}” was removed from future lineups.`);
    if (!error) await load();
  }
  async function moveTopic(index: number, direction: -1 | 1) {
    const destination = index + direction;
    if (destination < 0 || destination >= categories.length) return;
    const reordered = [...categories];
    [reordered[index], reordered[destination]] = [
      reordered[destination],
      reordered[index],
    ];
    const numbered = reordered.map((item, position) => ({
      ...item,
      display_order: (position + 1) * 10,
    }));
    setCategories(numbered);
    const results = await Promise.all(
      numbered.map((item) =>
        db
          .from("categories")
          .update({ display_order: item.display_order })
          .eq("id", item.id),
      ),
    );
    const error = results.find((result) => result.error)?.error;
    setTopicMsg(error ? error.message : "Weekly lineup order updated.");
    if (error) load();
  }
  return !allowed ? (
    <div className="panel">
      <h1>Commissioner dashboard</h1>
      <p>Log in with an authorized commissioner account to access this page.</p>
    </div>
  ) : (
    <>
      <h1>Commissioner dashboard</h1>
      <div className="panel">
        <h2>Weekly picking schedule</h2>
        <p className="muted">
          Automatic schedule: next week opens every Friday at 5:00 p.m. and
          locks Monday at 6:00 a.m., Pittsburgh time. Use these controls only
          when you need to override that schedule.
        </p>
        <DatePicker
          label="Week beginning Monday"
          type="date"
          value={week}
          onChange={setWeek}
        />
        <DatePicker
          label="Lineup lock date and time (Pittsburgh)"
          type="datetime-local"
          value={lock}
          onChange={setLock}
        />
        <div className="topic-actions">
          <button disabled={!lock || savingWeek} onClick={createWeek}>
            {savingWeek ? "Saving…" : "Save deadline override"}
          </button>
          <button disabled={savingWeek} onClick={lockWeekNow}>
            Lock picks now
          </button>
        </div>
        {lock &&
          new Date(pittsburghDateTimeToUtc(lock)).getTime() <= Date.now() && (
            <p className="error">
              This deadline has already passed, so picks will be locked.
            </p>
          )}
        {weekMsg && <p>{weekMsg}</p>}
        <p className="muted">
          Deadline overrides take effect immediately and may affect fairness
          after players have submitted picks.
        </p>
      </div>
      <div className="panel">
        <h2>Weekly lineup topics</h2>
        <p className="muted">
          Add, edit, reorder, or remove topics from future lineups. Removing a
          topic keeps its previous scores and removes it from the Rules page bubbles.
        </p>
        <div className="topic-editor">
          <h3>Add a new topic</h3>
          <label>
            Topic
            <input
              maxLength={100}
              placeholder="Enter the topic title"
              value={newTopicName}
              onChange={(e) => setNewTopicName(e.target.value)}
            />
          </label>
          <label>
            Subtitle / qualifications (optional)
            <textarea
              maxLength={1000}
              rows={3}
              placeholder="Explain what qualifies. Leave blank to show only the topic."
              value={newTopicSubtitle}
              onChange={(e) => setNewTopicSubtitle(e.target.value)}
            />
          </label>
          <button
            disabled={restoring || addingTopic || Boolean(removingTopic) || Boolean(matchingRemoved) || !newTopicName.trim()}
            onClick={addTopic}
          >
            {addingTopic ? "Working…" : "Add topic"}
          </button>
        </div>
        {matchingRemoved && <p>This topic was removed. Select it in <a href="#restore-topic">Restore Topic</a> below.</p>}
        {topicMsg && <p role="status">{topicMsg}</p>}
        <section className="topic-editor" id="restore-topic" aria-labelledby="restore-heading">
          <h3 id="restore-heading">Restore Topic</h3>
          {removed.length ? (
            <>
              <p className="muted">Check the topics you want to add back to the end of the lineup. Original subtitles and past scores stay the same.</p>
              {removed.map(item => (
                <label key={item.id} style={{display:"flex", alignItems:"flex-start", gap:12, cursor:"pointer", padding:"8px 0"}}>
                  <input type="checkbox" style={{width:20, height:20, flexShrink:0, margin:0}}
                    disabled={restoring}
                    checked={checkedIds.includes(item.id)}
                    onChange={event => {
                      const checked = event.target.checked;
                      setRestoreMsg("");
                      setCheckedIds(ids => checked ? [...ids, item.id] : ids.filter(id => id !== item.id));
                    }}
                  />
                  <span>{item.name}</span>
                </label>
              ))}
              <button type="button" onClick={restoreSelected}
                disabled={!selected.length || restoring || addingTopic || Boolean(removingTopic)}>
                {restoring ? "Restoring…" : `Restore Selected (${selected.length})`}
              </button>
            </>
          ) : <p>No removed topics to restore.</p>}
          {restoreMsg && <p role="status">{restoreMsg}</p>}
        </section>
        <h3>Active topics</h3>
        {categories.map((item, index) => (
          <div className="topic-editor" key={item.id}>
            <label>
              Topic
              <input
                maxLength={100}
                value={item.name}
                onChange={(e) => editTopic(item.id, "name", e.target.value)}
              />
            </label>
            <label>
              Subtitle / qualifications (optional)
              <textarea
                maxLength={1000}
                rows={3}
                placeholder="Explain what qualifies. Leave blank to show only the topic."
                value={item.lineup_subtitle}
                onChange={(e) => editTopic(item.id, "lineup_subtitle", e.target.value)}
              />
            </label>
            <div className="topic-actions">
              <button
                disabled={index === 0 || restoring || Boolean(removingTopic)}
                onClick={() => moveTopic(index, -1)}
              >
                ↑ Move up
              </button>
              <button
                disabled={index === categories.length - 1 || restoring || Boolean(removingTopic)}
                onClick={() => moveTopic(index, 1)}
              >
                ↓ Move down
              </button>
              <button
                type="button"
                className="remove-topic-button"
                disabled={restoring || Boolean(removingTopic) || item.scoring_type !== "allocation" || pointTopicCount <= 4}
                title={item.scoring_type !== "allocation"
                  ? "The birthday bonus is a built-in rule"
                  : pointTopicCount <= 4
                    ? "At least four point topics are required for a 100-point lineup"
                    : undefined}
                onClick={() => void removeTopic(item)}
              >
                {removingTopic === item.id ? "Removing…" : "Remove topic"}
              </button>
              <button disabled={restoring || Boolean(removingTopic)} onClick={() => saveTopic(item)}>Save topic</button>
            </div>
            {item.scoring_type !== "allocation" && (
              <p className="muted">The birthday bonus is a built-in game rule and cannot be removed here.</p>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
