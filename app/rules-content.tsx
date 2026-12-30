import { serverClient } from "../lib/server";

function pickRandomTopics(topics: string[], count: number) {
  const shuffled = [...topics];

  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [shuffled[index], shuffled[randomIndex]] = [
      shuffled[randomIndex],
      shuffled[index],
    ];
  }

  return shuffled.slice(0, count);
}

export default async function RulesContent() {
  const db = await serverClient();
  const { data: { user } } = await db.auth.getUser();
  const { data } = await db
    .from("categories")
    .select("name,lineup_subtitle")
    .eq("active", true).eq("scoring_type", "allocation")
    .order("display_order");
  const topics = pickRandomTopics((data || []).map((topic) => topic.name), 4);

  return (
    <>
      <section className="rules-hero">
        <p className="eyebrow">Season Two · January 4–February 26, 2027</p>
        <h1>Mooberball</h1>
        <p className="rules-intro">
          How many times will Mikey burp on the podcast this week?
          In Mooberball, a good guess could win you a rivalry.
          Build a lineup each week and see who scores the most points over eight weeks.
        </p>
        <div className="rules-actions">
          {user ? <a className="button" href="/">Go to weekly picks</a> : <>
          <a className="button" href="/signup">
            Sign up to play
          </a>
          <a className="button secondary-button" href="/login">
            Log in
          </a>
          </>}
        </div>
      </section>

      <section className="panel season-callout">
        <p className="eyebrow">Weekly deadlines · Eastern time</p>
        <h2>Friday at 5 PM to Monday at 6 AM</h2>
        <p>Save or change your picks anytime during that window. Week 1 picks open Friday, January 1.</p>
        <p><strong>Want to play <a href="#survivor">Survivor</a>?</strong> Save your first Survivor pick with your lineup before Monday, January 4 at 6 AM. Week 1 is your only chance to join.</p>
      </section>

      <section className="topic-cloud" aria-label="Weekly lineup examples">
        <p className="eyebrow">What might happen this week?</p>
        <ul>
          {topics.map((topic) => (
            <li key={topic}>{topic}</li>
          ))}
        </ul>
      </section>

      <section className="panel rules-panel">
        <h2>How to play</h2>
        <ol className="rules-list">
          <li>
            <strong>Spend exactly 100 points.</strong>
            <span>Give each topic 0 to 25 points. Each time it happens on the podcast, you earn the points you put on it. Put 20 on animal mating noises and hear them three times? That’s 60 points.</span>
          </li>
          <li>
            <strong>Choose your Hot Topic.</strong>
            <span>Pick the one topic you think will happen most often. This required pick costs none of your 100 points.</span>
          </li>
          <li>
            <strong>Make your optional Survivor pick and save your lineup.</strong>
            <span>Playing Survivor? Choose a topic you think will happen at least once. Use the separate Survivor menu, then hit Save lineup to submit all your picks together.</span>
          </li>
        </ol>
      </section>

      <section className="panel rules-panel hot-topic" id="hot-topic">
        <h2>🔥 Hot Topic Bonus</h2>
        <p>Pick the week’s most frequent topic and earn <strong>50 extra points</strong> when the commissioner finalizes the week. You can choose a topic even if you gave it zero points.</p>
        <p>Say you picked Nipple talk. It comes up five times, Mikey burps five times and everything else happens less often. Anyone who picked either leader gets the full 50 points.</p>
        <p>Follow the counts on the weekly leaderboard. Only recorded occurrences count, even in a short week. If every topic finishes at zero, nobody gets the bonus.</p>
      </section>

      <section className="panel rules-panel" id="survivor">
        <h2>🏝️ Survivor</h2>
        <ol className="rules-list">
          <li>
            <strong>Join in Week 1 with two lives.</strong>
            <span>Pick one topic each week. You can use each topic only once all season, even if it misses. That limit applies only to Survivor.</span>
          </li>
          <li>
            <strong>One occurrence keeps you safe.</strong>
            <span>Pick animal mating noises in Week 1 and Bob makes the noise himself? You’re safe. In Week 2 you’ll need a different topic.</span>
          </li>
          <li>
            <strong>A miss costs one life.</strong>
            <span>Pick Mikey burps on air and he makes it through the whole week without a burp? You lose a life when scores are final. Forgetting to pick also costs a life. Lose both and you’re out of Survivor, but you can still play the regular game and Rivalries.</span>
          </li>
          <li>
            <strong>Last Moober standing wins.</strong>
            <span>If several players survive the finale, they share the title. If the last remaining players all lose their final life in the same week, they share it too.</span>
          </li>
        </ol>
        {user && <p><a href="/survivor">See Survivor standings</a></p>}
      </section>

      <section className="panel rules-panel" id="rivalries">
        <h2>Rivalries</h2>
        <p>Save a complete lineup and you’re in automatically. After Monday’s lock, players get a random matchup. An odd number of players means one three-way matchup. It takes at least two players to have a rivalry.</p>
        <p>Your final weekly score includes the Hot Topic Bonus. Highest score wins, and a tie stays a tie. Rivalries are for bragging rights and add no extra points to the leaderboard.</p>
        {user && <p><a href="/rivalries">Find your matchup</a></p>}
      </section>

      <section className="panel rules-panel">
        <h2>What counts?</h2>
        <ol className="rules-list">
          <li>
            <strong>Only the podcast counts.</strong>
            <span>If a moment airs live but gets cut from the podcast, it earns no points. Moments in Today in Freakshow History count unless a listener specifically requested them.</span>
          </li>
          <li>
            <strong>Check the wording of each topic.</strong>
            <span>We choose topics that listeners have limited control over through talkbacks. The notes on your picks page explain what qualifies.</span>
          </li>
          <li>
            <strong>Follow the scoring log.</strong>
            <span>Daily counts appear when the commissioner finishes scoring each show. The season leaderboard adds up your finalized weekly scores over all eight weeks.</span>
          </li>
        </ol>
        {data?.some(t => t.lineup_subtitle) && <details>
          <summary style={{cursor:"pointer", color:"var(--gold)"}}>Current topic notes</summary>
          <dl>{data.filter(t => t.lineup_subtitle).map(t => (
            <div key={t.name} style={{marginTop:16}}>
              <dt><strong>{t.name}</strong></dt>
              <dd className="muted" style={{margin:0}}>{t.lineup_subtitle}</dd>
            </div>
          ))}</dl>
        </details>}
      </section>
    </>
  );
}
