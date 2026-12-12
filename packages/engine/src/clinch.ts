/**
 * Clinch and elimination marks for the standings (SPEC §3.7, §12.1).
 *
 * Display only. Nothing here sets `teams.eliminated` or stops a session: a
 * team that is mathematically out still plays out the regular season, and
 * only `seedPlayoffs()` eliminates anyone (§9.1).
 *
 * A mark is shown only when it holds in every way the remaining
 * regular-season games can end (win, loss or tie for each). Points for and
 * head-to-head are not known in advance, so a tie on win percentage counts
 * against a team when we ask "has it clinched?" and for it when we ask "is
 * it out?". The marks are therefore never wrong, only sometimes late: a team
 * that will clinch on a tiebreak shows its mark once the last game is final.
 */
import { and, eq, lte } from "drizzle-orm";
import type { EngineDb } from "./db/index.ts";
import { matchups } from "./db/schema.ts";
import { getSettings } from "./settings.ts";
import { computeStandings, type StandingsRow } from "./standings.ts";

/**
 * - `top_seed`: finishes first whatever happens.
 * - `bye`: finishes in the bye places (seeds 1 and 2) whatever happens.
 * - `playoffs`: finishes in the playoff places whatever happens.
 * - `alive`: not decided yet.
 * - `out`: cannot finish in the playoff places.
 */
export type ClinchStatus = "top_seed" | "bye" | "playoffs" | "alive" | "out";

export interface ClinchRecord {
  teamId: number;
  wins: number;
  losses: number;
  ties: number;
}

export interface ClinchOptions {
  playoffTeams: number;
  /** Seeds with a first-round bye (§3.7: seeds 1 and 2). */
  byeTeams: number;
  /** Override of `EXACT_SEARCH_MAX_GAMES` (tests compare the two methods). */
  exactSearchMaxGames?: number;
}

/**
 * Above this many remaining games, the exact search (3^n outcomes) is
 * replaced by a looser bound that treats every team's games as independent.
 * 3^10 = 59,049 outcomes, about a tenth of a second (3^12 took close to a
 * second, too slow for a page render). The last week of the season is six
 * games, so the final week, where the marks matter most, is always exact.
 */
export const EXACT_SEARCH_MAX_GAMES = 10;

/**
 * Clinch marks from the current records and the regular-season games still
 * to play (`[homeTeamId, awayTeamId]` pairs).
 */
export function computeClinches(
  records: ClinchRecord[],
  remaining: Array<[number, number]>,
  options: ClinchOptions,
): Map<number, ClinchStatus> {
  const n = records.length;
  const index = new Map(records.map((r, i) => [r.teamId, i]));
  const games = remaining.filter(([h, a]) => index.has(h) && index.has(a) && h !== a);

  // Win points in halves: a win is 2, a tie 1. Win percentage = points / (2 × games).
  const basePts = records.map((r) => 2 * r.wins + r.ties);
  const totalGames = records.map((r) => r.wins + r.losses + r.ties);
  for (const [h, a] of games) {
    totalGames[index.get(h)!]!++;
    totalGames[index.get(a)!]!++;
  }

  // For each team: the most teams that can finish at or above it (worst case
  // for a clinch), and the fewest that must finish strictly above it (best
  // case, for elimination).
  const worstAhead = new Array<number>(n).fill(0);
  const bestAhead = new Array<number>(n).fill(Number.POSITIVE_INFINITY);

  // a/b compared with c/d without division; a team with no games is at 0.
  const cmp = (ptsX: number, gX: number, ptsT: number, gT: number): number => {
    const left = gX === 0 ? 0 : ptsX * Math.max(gT, 1);
    const right = gT === 0 ? 0 : ptsT * Math.max(gX, 1);
    return left - right;
  };

  const tally = (pts: number[]) => {
    for (let t = 0; t < n; t++) {
      let atOrAbove = 0;
      let above = 0;
      for (let x = 0; x < n; x++) {
        if (x === t) continue;
        const c = cmp(pts[x]!, totalGames[x]!, pts[t]!, totalGames[t]!);
        if (c >= 0) atOrAbove++;
        if (c > 0) above++;
      }
      if (atOrAbove > worstAhead[t]!) worstAhead[t] = atOrAbove;
      if (above < bestAhead[t]!) bestAhead[t] = above;
    }
  };

  if (games.length <= (options.exactSearchMaxGames ?? EXACT_SEARCH_MAX_GAMES)) {
    // Every outcome: 0 = home win, 1 = away win, 2 = tie.
    const outcome = new Array<number>(games.length).fill(0);
    const pts = [...basePts];
    const apply = (g: number, o: number, sign: 1 | -1) => {
      const [h, a] = games[g]!;
      const hi = index.get(h)!;
      const ai = index.get(a)!;
      if (o === 0) pts[hi]! += 2 * sign;
      else if (o === 1) pts[ai]! += 2 * sign;
      else {
        pts[hi]! += sign;
        pts[ai]! += sign;
      }
    };
    for (let g = 0; g < games.length; g++) apply(g, 0, 1);
    for (;;) {
      tally(pts);
      // Next outcome, odometer style.
      let g = 0;
      while (g < games.length) {
        apply(g, outcome[g]!, -1);
        outcome[g] = (outcome[g]! + 1) % 3;
        apply(g, outcome[g]!, 1);
        if (outcome[g] !== 0) break;
        g++;
      }
      if (g === games.length) break;
    }
  } else {
    // Independent bound: every rival wins out while the team loses out, and
    // the reverse. Looser than the exact search (two rivals who still play
    // each other cannot both win that game), but never wrong.
    const remainingOf = new Array<number>(n).fill(0);
    for (const [h, a] of games) {
      remainingOf[index.get(h)!]!++;
      remainingOf[index.get(a)!]!++;
    }
    for (let t = 0; t < n; t++) {
      let atOrAbove = 0;
      let above = 0;
      for (let x = 0; x < n; x++) {
        if (x === t) continue;
        const xMax = basePts[x]! + 2 * remainingOf[x]!;
        const tMin = basePts[t]!;
        if (cmp(xMax, totalGames[x]!, tMin, totalGames[t]!) >= 0) atOrAbove++;
        const xMin = basePts[x]!;
        const tMax = basePts[t]! + 2 * remainingOf[t]!;
        if (cmp(xMin, totalGames[x]!, tMax, totalGames[t]!) > 0) above++;
      }
      worstAhead[t] = atOrAbove;
      bestAhead[t] = above;
    }
  }

  const out = new Map<number, ClinchStatus>();
  records.forEach((r, t) => {
    const worst = worstAhead[t]!;
    let status: ClinchStatus = "alive";
    if (worst < 1) status = "top_seed";
    else if (worst < options.byeTeams) status = "bye";
    else if (worst < options.playoffTeams) status = "playoffs";
    else if (bestAhead[t]! >= options.playoffTeams) status = "out";
    out.set(r.teamId, status);
  });
  return out;
}

/** The status a final rank earns once the regular season is over. */
export function statusForRank(rank: number, options: ClinchOptions): ClinchStatus {
  if (rank === 1) return "top_seed";
  if (rank <= options.byeTeams) return "bye";
  if (rank <= options.playoffTeams) return "playoffs";
  return "out";
}

/** The number of seeds with a first-round bye (§3.7). */
export const PLAYOFF_BYE_TEAMS = 2;

/**
 * Clinch marks for the current league. When no regular-season game is left
 * to play, the standings (with every tiebreak, §3.7) decide, so the marks
 * agree with the seeds `seedPlayoffs()` is about to write.
 */
export async function leagueClinches(
  db: EngineDb,
  /** The standings, when the caller already has them (saves a second read). */
  given?: StandingsRow[],
): Promise<Map<number, ClinchStatus>> {
  const settings = await getSettings(db);
  const options = { playoffTeams: settings.playoffTeams, byeTeams: PLAYOFF_BYE_TEAMS };
  const standings = given ?? (await computeStandings(db));
  const open = await db
    .select({ home: matchups.homeTeamId, away: matchups.awayTeamId })
    .from(matchups)
    .where(
      and(
        eq(matchups.final, false),
        eq(matchups.isPlayoff, false),
        lte(matchups.week, settings.regularSeasonEndWeek),
      ),
    );
  if (open.length === 0) {
    const anyPlayed = standings.some((r) => r.wins + r.losses + r.ties > 0);
    if (!anyPlayed) return new Map(standings.map((r) => [r.teamId, "alive" as const]));
    return new Map(standings.map((r) => [r.teamId, statusForRank(r.rank, options)]));
  }
  return computeClinches(
    standings,
    open.map((m) => [m.home, m.away] as [number, number]),
    options,
  );
}
