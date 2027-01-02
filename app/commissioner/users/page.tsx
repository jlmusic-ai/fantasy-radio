"use client";

import { useEffect, useState } from "react";
import { browserClient } from "../../../lib/supabase";

import { ZONE, defaultLockAt, formatDate, hasScheduledPlay, weekStart } from "../../../lib/game";

function upcomingWeek(now: Date) {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short" }).format(now);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hour: "2-digit", hourCycle: "h23" }).format(now));
  const monday = new Date(weekStart(now) + "T12:00:00Z");
  if (day === "Sat" || day === "Sun" || (day === "Fri" && hour >= 17)) {
    monday.setUTCDate(monday.getUTCDate() + 7);
  } else if (day !== "Mon") {
    return null;
  }
  const week = monday.toISOString().slice(0, 10);
  return hasScheduledPlay(week) ? week : null;
}

type Tracker = { week: string; lock: string; ids: Set<string> };
type ManagedUser = { id: string; email: string; username: string; created_at: string; is_commissioner: boolean };

function formatSignupDate(iso: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" })
    .format(new Date(iso))
    .replace(/^(\d{2})\/(\d{2})\/(\d{4})/, "$1-$2-$3");
}

export default function CommissionerUsersPage() {
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [excludedUserIds, setExcludedUserIds] = useState<Set<string> | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [message, setMessage] = useState("Loading users…");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [changingRole, setChangingRole] = useState<string | null>(null);

  const [tracker, setTracker] = useState<Tracker | null>(null);
  const [filter, setFilter] = useState("all");
  const [status, setStatus] = useState("");

  useEffect(() => {
    let disposed = false;
    let busy = false;
    async function loadUsers() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const db = browserClient();
        const { data: { user } } = await db.auth.getUser();
        const { data, error } = await db.rpc("admin_list_users");
        if (disposed) return;
        if (error || !user) {
          setUsers([]);
          setTracker(null);
          setExcludedUserIds(null);
          setMessage("You must be an authorized commissioner to view users.");
          return;
        }
        setCurrentUserId(user.id);
        setUsers((data || []) as ManagedUser[]);
        setMessage(previous => previous === "Loading users…" || previous === "Could not load users." || previous.startsWith("You must") ? "" : previous);
        const { data: excluded, error: excludedError } = await db.from("profiles")
          .select("id").eq("hide_from_leaderboards", true);
        if (disposed) return;
        setExcludedUserIds(excludedError ? null : new Set((excluded || []).map(profile => profile.id)));
        if (excludedError) throw excludedError;

        const week = upcomingWeek(new Date());
        if (week) {
          const { data: schedule, error: scheduleError } = await db.from("weeks")
            .select("lock_at").eq("id", week).maybeSingle();
          if (scheduleError) throw scheduleError;
          const lock = schedule?.lock_at ?? defaultLockAt(week);
          if (Date.now() < Date.parse(lock)) {
            const { data: lineups, error: lineupError } = await db.from("weekly_lineup_status")
              .select("user_id").eq("week_id", week).eq("allocated_points", 100);
            if (lineupError) throw lineupError;
            if (disposed) return;
            setTracker({ week, lock, ids: new Set((lineups || []).map(row => row.user_id)) });
            setStatus("");
            return;
          }
        }
        if (disposed) return;
        setTracker(null);
        setFilter("all");
        setStatus("Upcoming picks appear Friday at 5 PM ET during the season and stay visible until lock.");
      } catch {
        if (disposed) return;
        setTracker(null);
        setStatus("Could not refresh participation. Retrying in one minute.");
        setMessage(previous => previous === "Loading users…" ? "Could not load users." : previous);
      } finally {
        busy = false;
      }
    }
    loadUsers();
    const timer = window.setInterval(loadUsers, 60000);
    document.addEventListener("visibilitychange", loadUsers);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", loadUsers);
    };
  }, []);

  async function deleteUser(user: ManagedUser) {
    if (!window.confirm(`Permanently delete ${user.username} (${user.email}) and all of their picks and scores? This cannot be undone.`)) return;
    setDeleting(user.id);
    setMessage("");
    try {
      const response = await fetch("/api/commissioner/users", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: user.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not delete this user.");
      setUsers((current) => current.filter((item) => item.id !== user.id));
      setMessage(`${user.username} was deleted.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not delete this user.");
    } finally {
      setDeleting(null);
    }
  }

  async function changeCommissionerAccess(user: ManagedUser) {
    const enabled = !user.is_commissioner;
    const question = enabled
      ? `Give ${user.username} commissioner access? They will be able to score weeks, edit topics, manage users, and assign other commissioners.`
      : `Remove commissioner access from ${user.username}? They will keep their account and picks.`;
    if (!window.confirm(question)) return;
    setChangingRole(user.id);
    setMessage("");
    try {
      const response = await fetch("/api/commissioner/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: user.id, enabled }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update commissioner access.");
      setUsers((current) => current.map((item) => item.id === user.id
        ? { ...item, is_commissioner: result.is_commissioner }
        : item));
      setMessage(`${user.username} ${enabled ? "now has" : "no longer has"} commissioner access.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update commissioner access.");
    } finally {
      setChangingRole(null);
    }
  }

  const totalUsers = excludedUserIds === null
    ? null
    : users.filter((user) => !excludedUserIds.has(user.id)).length;

  const players = users.filter(user => !excludedUserIds?.has(user.id));
  const submitted = players.filter(user => tracker?.ids.has(user.id));
  const visible = !tracker || filter === "all" ? users
    : filter === "submitted" ? submitted : players.filter(user => !tracker.ids.has(user.id));

  return (
    <>
      <h1>Registered users</h1>
      <p><strong>Total users: {totalUsers ?? "—"}</strong> <span className="muted">(excluding test accounts)</span></p>
      <p className="muted">View everyone who has signed up for Mooberball. Times are shown in Pittsburgh time.</p>
      {tracker ? (
        <section className="panel" style={{ marginBottom: 16 }}>
          <h2>Upcoming picks · Week of {formatDate(tracker.week)}</h2>
          <p aria-live="polite"><strong style={{ color: "#ffca05", fontSize: "1.4rem" }}>
            {submitted.length} {submitted.length === 1 ? "player" : "players"} set to play
          </strong> · {players.length - submitted.length} pending</p>
          <p className="muted">Picks lock {formatSignupDate(tracker.lock)}. Counts exclude test accounts. Updates every minute.</p>
          <label>Show
            <select value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="all">All users</option>
              <option value="submitted">Submitted ({submitted.length})</option>
              <option value="pending">Pending ({players.length - submitted.length})</option>
            </select>
          </label>
        </section>
      ) : status && <p className="muted">{status}</p>}
      <div className="panel" style={{ overflowX: "auto" }}>
        <table>
          <thead><tr><th>Username</th>{tracker && <th>Picks</th>}<th>Email</th><th>Signed up</th><th>Commissioner access</th><th>Action</th></tr></thead>
          <tbody>
            {visible.map((user) => (
              <tr key={user.id}>
                <td>{user.username}</td>
                {tracker && <td>{excludedUserIds?.has(user.id) ? "Test account"
                  : tracker.ids.has(user.id) ? <strong style={{ color: "#65e69b" }}>Submitted</strong>
                  : <span className="muted">Pending</span>}</td>}
                <td>{user.email}</td><td>{formatSignupDate(user.created_at)}</td>
                <td>
                  <span>{user.is_commissioner ? "Commissioner" : "Player"}</span>{" "}
                  <button
                    type="button"
                    disabled={changingRole !== null || deleting !== null || user.id === currentUserId}
                    onClick={() => changeCommissionerAccess(user)}
                  >
                    {changingRole === user.id ? "Saving…" : user.is_commissioner ? "Remove access" : "Grant access"}
                  </button>
                </td>
                <td><button disabled={changingRole !== null || deleting !== null || user.id === currentUserId || user.is_commissioner} onClick={() => deleteUser(user)}>{deleting === user.id ? "Deleting…" : "Delete"}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && !message && <p>{users.length ? "No players match this filter." : "No users have signed up yet."}</p>}
        {message && <p aria-live="polite">{message}</p>}
      </div>
      <p className="muted">Commissioner accounts cannot be deleted from this page. You cannot remove your own commissioner access.</p>
    </>
  );
}
