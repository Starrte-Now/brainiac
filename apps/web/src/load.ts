import { useEffect, useEffectEvent, useState } from "react";

export function useLoad<T>(
  key: string | object | undefined,
  load: (signal: AbortSignal) => Promise<T>,
  scope: string | object | undefined = key,
): T | undefined {
  const [loaded, setLoaded] = useState<{ readonly scope: string | object; readonly value: T }>();
  if (loaded && loaded.scope !== scope) setLoaded(undefined);
  const run = useEffectEvent(load);
  useEffect(() => {
    if (key === undefined || scope === undefined) return;
    const controller = new AbortController();
    void run(controller.signal).then((value) => {
      if (!controller.signal.aborted) setLoaded({ scope, value });
    });
    return () => controller.abort();
  }, [key, scope]);
  return loaded?.scope === scope ? loaded?.value : undefined;
}
