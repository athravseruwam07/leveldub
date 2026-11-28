/** Per-browser preferences. Storage can be unavailable; never throw. */
export function readPref<T>(key: string, validate: (value: unknown) => value is T): T | null {
  try {
    const raw = window.localStorage.getItem(`leveldub:${key}`);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return validate(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writePref(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(`leveldub:${key}`, JSON.stringify(value));
  } catch {
    // Ignore: private mode or storage disabled.
  }
}
