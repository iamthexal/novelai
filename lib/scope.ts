// Maps between the internal "scope" string used by the archive
//   all | y|YYYY | m|YYYY-M(0-based) | d|YYYY-M(0-based)-D
// and the URL path
//   / | /y/YYYY | /y/YYYY/M(1-based) | /y/YYYY/M(1-based)/D

const isNum = (s?: string) => !!s && /^\d+$/.test(s);
const isMonth = (s?: string) => isNum(s) && Number(s) >= 1 && Number(s) <= 12;
const isDay = (s?: string) => isNum(s) && Number(s) >= 1 && Number(s) <= 31;

/** Parse URL path segments into a scope, or null if the path is invalid. */
export function pathToScope(segments: string[]): string | null {
  if (segments.length === 0) return "all";
  if (segments[0] !== "y") return null;
  const [, year, month, day] = segments;
  if (segments.length === 2 && isNum(year)) return `y|${year}`;
  if (segments.length === 3 && isNum(year) && isMonth(month))
    return `m|${year}-${Number(month) - 1}`;
  if (
    segments.length === 4 &&
    isNum(year) &&
    isMonth(month) &&
    isDay(day)
  )
    return `d|${year}-${Number(month) - 1}-${day}`;
  return null;
}

/** Build the URL path for a scope. */
export function scopeToPath(scope: string): string {
  if (scope === "all") return "/";
  const [kind, key] = scope.split("|");
  if (kind === "y") return `/y/${key}`;
  const p = key.split("-"); // [year, month0, day?]
  if (kind === "m") return `/y/${p[0]}/${Number(p[1]) + 1}`;
  return `/y/${p[0]}/${Number(p[1]) + 1}/${p[2]}`;
}
