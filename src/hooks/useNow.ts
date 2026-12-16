import { useEffect, useState } from 'react';

/**
 * The time now, moving on every `everyMs`: "today" and "this month" on a screen left open
 * move past midnight by themselves.
 */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
