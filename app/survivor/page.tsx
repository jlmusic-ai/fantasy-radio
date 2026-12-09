import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { formatDate } from "../../lib/game";
import { serverClient } from "../../lib/server";

export const metadata = {
  title: "Survivor | Mooberball",
  description: "Pick one thing Mikey and Bob will do this week and see how long you can survive.",
};

const resultLabels = {
  hit: "Happened",
  miss: "Didn't happen",
  missed: "Missed pick",
  pending: "Awaiting final scoring",
};

type Player = {
  id: string;
  username: string;
  lives: number;
  topic: string | null;
  result: keyof typeof resultLabels | null;
  winner: boolean;
};

type Board = {
  startsOn: string;
  endsOn: string;
  roundWeek: string | null;
  finished: boolean;
  players: Player[];
};

function Standings({ title, players, viewer }: { title: string; players: Player[]; viewer: string }) {
  if (!players.length) return null;
  return <section className="panel">
    <h2>{title}</h2>
    <ul className="survivor-players">
      {players.map((player) => (
        <li key={player.id} className="rivalry-player">
          <div className="rivalry-name">
            <strong>{player.username}</strong>{player.id === viewer && <small> · You</small>}
            {player.result && (
              <div className="muted">
                {player.topic ? `${player.topic} · ${resultLabels[player.result]}`
                  : player.result === "pending" ? "No pick submitted" : resultLabels[player.result]}
              </div>
            )}
          </div>
          <span className="survivor-lives">
            {player.winner ? "🏆" : player.lives === 0 ? "Out" : `${player.lives} ${player.lives === 1 ? "life" : "lives"}`}
          </span>
        </li>
      ))}
    </ul>
  </section>;
}

export default async function SurvivorPage() {
  const db = await serverClient();
  const { data: { user } } = await db.auth.getUser();
  if (!user) redirect("/login");

  const { data, error } = await db.rpc("survivor_board");
  const board = data as Board | null;
  const champions = board?.players.filter((player) => player.winner) ?? [];
  const alive = board?.players.filter((player) => !player.winner && player.lives > 0) ?? [];
  const eliminated = board?.players.filter((player) => !player.winner && player.lives === 0) ?? [];

  return <div className="rivalries-page">
    <div className="rivalries-intro">
      <h1 className="survivor-title">
        <Image src="/mooberball-survivor-logo.webp" width={900} height={450}
          alt="Mooberball Survivor" className="rivalries-logo" priority />
      </h1>
      {board?.roundWeek && <p className="muted">Picks for the week beginning {formatDate(board.roundWeek)}</p>}
    </div>

    {error ? <p className="panel" role="alert">Survivor standings are temporarily unavailable.</p>
      : !board ? <p className="panel">Survivor debuts next season.</p>
      : !board.roundWeek ? <p className="panel">Join in the opening week of {formatDate(board.startsOn)}. Picks are revealed after lock.</p>
      : board.players.length === 0 ? <p className="panel">Nobody entered Survivor this season.</p>
      : <div className="survivor-standings">
          <Standings title={champions.length === 1 ? "Champion" : "Co-champions"} players={champions} viewer={user.id} />
          <Standings title="Still Alive" players={alive} viewer={user.id} />
          <Standings title="Eliminated" players={eliminated} viewer={user.id} />
        </div>}

    <section className="panel survivor-rules">
      <h2>How to play</h2>
      <p>Join by saving a Survivor pick with your regular lineup in the opening week. Each week, pick one topic you think will happen on the podcast. You can use each topic once per season.</p>
      <p>You start with two lives. If your topic never happens or you miss a pick, you lose a life when the week’s scores are finalized. Lose both lives and you’re out of Survivor.</p>
      <p>Last Moober standing wins. If multiple players survive the finale or the last remaining players go out together, they share the title.</p>
      {!board?.finished && <Link href="/">Go to weekly picks</Link>}
    </section>
  </div>;
}
