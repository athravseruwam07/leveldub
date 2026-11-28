import { useCallback, useEffect, useState } from "react";
import { toRequestError, type RequestError } from "../api/client";

export type Resource<T> =
  | { status: "loading" }
  | { status: "success"; data: T }
  | { status: "error"; error: RequestError };

/** Loads data with cancellation and a `reload` for retry buttons. */
export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[]): Resource<T> & { reload: () => void } {
  const [state, setState] = useState<Resource<T>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setState({ status: "success", data });
      },
      (raw: unknown) => {
        const error = toRequestError(raw);
        if (!controller.signal.aborted && error.kind !== "aborted") setState({ status: "error", error });
      },
    );
    return () => controller.abort();
    // `load` is intentionally excluded: callers pass the values it depends on as `deps`.
  }, [...deps, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}
