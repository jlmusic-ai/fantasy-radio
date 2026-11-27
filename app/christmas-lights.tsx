"use client";

import { useEffect, useState } from "react";
import { STUFF_A_BUS_END, STUFF_A_BUS_PICK_OPEN } from "../lib/game";

const startsAt = Date.parse(STUFF_A_BUS_PICK_OPEN);
const endsAt = Date.parse(STUFF_A_BUS_END);

export default function ChristmasLights({ serverTime }: { serverTime: number }) {
  const [visible, setVisible] = useState(serverTime >= startsAt && serverTime < endsAt);

  useEffect(() => {
    let timer: number | undefined;

    function syncLights() {
      window.clearTimeout(timer);
      const now = Date.now();
      setVisible(now >= startsAt && now < endsAt);
      const nextChange = now < startsAt ? startsAt : endsAt;
      if (now < nextChange) {
        timer = window.setTimeout(syncLights, Math.min(nextChange - now, 2_147_483_647));
      }
    }

    syncLights();
    document.addEventListener("visibilitychange", syncLights);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", syncLights);
    };
  }, []);

  if (!visible) return null;

  return (
    <div className="christmas-lights" aria-hidden="true">
      {[0, 1, 2, 3].map((strand) => (
        <span className="christmas-lights-strand" key={strand}>
          <span /><span /><span /><span /><span />
        </span>
      ))}
    </div>
  );
}
