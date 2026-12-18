import type { Call } from "./types";

/** O filtro por origem (issue 801): todas, as sem nome de número, ou um nome. */
export const ALL_SOURCES = "";
export const NO_SOURCE = "\u0000none";

/** Os nomes de origem que aparecem nas ligações carregadas, em ordem alfabética, sem repetir. */
export function sourcesOf(calls: ReadonlyArray<Pick<Call, "sourceLabel">>): string[] {
  return [...new Set(calls.map((call) => call.sourceLabel).filter((label): label is string => label !== null))].sort((a, b) => a.localeCompare(b));
}

/** A ligação passa no filtro de origem: todas, só as sem nome, ou só as de um nome. */
export function matchesSource(call: Pick<Call, "sourceLabel">, source: string): boolean {
  if (source === ALL_SOURCES) return true;
  if (source === NO_SOURCE) return call.sourceLabel === null;
  return call.sourceLabel === source;
}
