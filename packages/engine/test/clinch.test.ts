/**
 * Clinch marks (SPEC §3.7, §12.1). Display only: a mark must hold in every
 * way the remaining games can end, and nothing here eliminates a team.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "./helpers/db.ts";
import { seedLeague, seedTeams } from "./helpers/factories.ts";
import { matchups, teams } from "../src/db/schema.ts";
import type { ClinchRecord, ClinchStatus } from "../src/clinch.ts";
import { EXACT_SEARCH_MAX_GAMES, computeClinches, leagueClinches } from "../src/clinch.ts";

const SIX = { playoffTeams: 6, byeTeams: 2 };

/** Twelve teams 1..12 with the given wins after `played` games (no ties). */
function records(wins: number[], played: number): ClinchRecord[] {
  return wins.map((w, i) => ({ teamId: i + 1, wins: w, losses: played - w, ties: 0 }));
}

/** One week of six games pairing 1v2, 3v4, ... 11v12. */
const ADJACENT: Array<[number, number]> = [
  [1, 2],
  [3, 4],
  [5, 6],
  [7, 8],
  [9, 10],
  [11, 12],
];

describe("computeClinches — one week left", () => {
  it("marks a two-game leader as top seed, a sure top-six team as in, and a team that cannot catch sixth as out", () => {
    // After 13 games: 1 has 11 wins, 2 has 9, the bottom team has 2.
    const rec = records([11, 9, 9, 8, 8, 8, 7, 6, 5, 4, 3, 2], 13);
    const s = computeClinches(rec, ADJACENT, SIX);
    expect(s.get(1)).toBe("top_seed"); // nobody can reach 11 wins
    // 2 and 3 on 9 can be caught by 4, 5, 6 on 8 → 9 at worst; not a sure bye.
    expect(s.get(2)).toBe("playoffs");
    // 12 has 2 wins and can reach 3; six teams already have 7+.
    expect(s.get(12)).toBe("out");
    // 7 on 7 can reach 8 and tie into sixth: alive.
    expect(s.get(7)).toBe("alive");
  });

  it("a tie on win rate counts against a team for a clinch and for it for elimination", () => {
    // 6 (8 wins) and 7 (7 wins) are not playing each other; 7 can draw level at 8.
    const rec = records([12, 11, 10, 9, 9, 8, 7, 3, 3, 3, 3, 3], 13);
    const games: Array<[number, number]> = [
      [1, 6],
      [2, 7],
      [3, 8],
      [4, 9],
      [5, 10],
      [11, 12],
    ];
    const s = computeClinches(rec, games, SIX);
    // If 6 loses and 7 wins they are level on 8: head to head or points
    // decide, which are not known, so neither mark is shown.
    expect(s.get(6)).toBe("alive");
    expect(s.get(7)).toBe("alive");
    expect(s.get(8)).toBe("out");
  });

  it("counts a tied game as half a win", () => {
    // Two teams, one game left, playoffs of one. 1 leads by a half game.
    const rec: ClinchRecord[] = [
      { teamId: 1, wins: 1, losses: 0, ties: 1 },
      { teamId: 2, wins: 1, losses: 1, ties: 0 },
    ];
    const s = computeClinches(rec, [[1, 2]], { playoffTeams: 1, byeTeams: 1 });
    // 2 can win the game and go 2-1 against 1's 1-1-1: not a clinch.
    expect(s.get(1)).toBe("alive");
    expect(s.get(2)).toBe("alive");
  });

  it("uses the coupled games: two rivals who play each other cannot both win", () => {
    // Playoffs of 2 among 3 teams. 1 is 2-1 with no game left; 2 and 3 are
    // 1-1 and play each other. Only the winner can draw level with 1.
    const rec: ClinchRecord[] = [
      { teamId: 1, wins: 2, losses: 1, ties: 0 },
      { teamId: 2, wins: 1, losses: 1, ties: 0 },
      { teamId: 3, wins: 1, losses: 1, ties: 0 },
    ];
    const opts = { playoffTeams: 2, byeTeams: 1 };
    expect(computeClinches(rec, [[2, 3]], opts).get(1)).toBe("playoffs");
    // The loose bound lets both rivals win, so it cannot see the clinch.
    expect(computeClinches(rec, [[2, 3]], { ...opts, exactSearchMaxGames: 0 }).get(1)).toBe("alive");
  });
});

describe("computeClinches — no games left", () => {
  it("everyone is decided except the teams level on win rate around a boundary", () => {
    const rec = records([11, 10, 9, 9, 8, 8, 8, 6, 5, 4, 3, 2], 14);
    const s = computeClinches(rec, [], SIX);
    expect(s.get(1)).toBe("top_seed");
    expect(s.get(2)).toBe("bye");
    expect(s.get(3)).toBe("playoffs");
    // 5, 6, 7 are level on 8 for the last two places: tiebreaks decide.
    expect([s.get(5), s.get(6), s.get(7)]).toEqual(["alive", "alive", "alive"]);
    expect(s.get(8)).toBe("out");
  });
});

describe("computeClinches — the loose bound for many games left", () => {
  it("is never stronger than the exact search on the same games", () => {
    let seed = 7;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const strength = (m: ClinchStatus | undefined) =>
      ({ top_seed: 3, bye: 2, playoffs: 1, alive: 0, out: -1 })[m ?? "alive"];
    for (let trial = 0; trial < 6; trial++) {
      const wins = Array.from({ length: 12 }, () => Math.floor(rand() * 13));
      const rec = records(wins, 12);
      const games: Array<[number, number]> = [];
      for (let w = 0; w < 2; w++) for (let i = 0; i < 6; i++) games.push([1 + i, 7 + ((i + w) % 6)]);
      games.length = EXACT_SEARCH_MAX_GAMES;
      const exact = computeClinches(rec, games, SIX);
      const loose = computeClinches(rec, games, { ...SIX, exactSearchMaxGames: 0 });
      for (const [team, mark] of loose) {
        if (mark === "alive") continue;
        if (mark === "out") expect(exact.get(team)).toBe("out");
        else expect(strength(exact.get(team))).toBeGreaterThanOrEqual(strength(mark));
      }
    }
  });

  it("still marks the clear cases with three weeks left", () => {
    // 18 games left: more than EXACT_SEARCH_MAX_GAMES, so the bound is used.
    const rec = records([11, 9, 8, 7, 7, 6, 5, 4, 2, 1, 1, 0], 11);
    const games = [...ADJACENT, ...ADJACENT, ...ADJACENT];
    const s = computeClinches(rec, games, SIX);
    // 0 wins + 3 = 3 < the 6th team's current 6: out.
    expect(s.get(12)).toBe("out");
    // 11 wins: team 2 (max 12) can pass and team 3 (max 11) can draw level,
    // so at worst 3rd: in, but not a sure bye.
    expect(s.get(1)).toBe("playoffs");
    expect(s.get(4)).toBe("alive");
  });
});

describe("computeClinches — against every outcome and every tiebreak order", () => {
  it("never shows a mark that some result of the remaining games breaks", () => {
    let seed = 11;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const rank = (r: number) => (r === 1 ? 3 : r <= 2 ? 2 : r <= 6 ? 1 : -1);
    for (let trial = 0; trial < 40; trial++) {
      // 8 teams, 6 played, 4 games left; small enough to enumerate here.
      const n = 8;
      const rec = Array.from({ length: n }, (_, i) => {
        const wins = Math.floor(rand() * 7);
        return { teamId: i + 1, wins, losses: 6 - wins, ties: 0 };
      });
      const order = Array.from({ length: n }, (_, i) => i + 1).sort(() => rand() - 0.5);
      const games: Array<[number, number]> = [
        [order[0]!, order[1]!],
        [order[2]!, order[3]!],
        [order[4]!, order[5]!],
        [order[6]!, order[7]!],
      ];
      const marks = computeClinches(rec, games, { playoffTeams: 6, byeTeams: 2 });
      for (let o = 0; o < 3 ** games.length; o++) {
        const pts = new Map(rec.map((r) => [r.teamId, 2 * r.wins]));
        let code = o;
        for (const [h, a] of games) {
          const k = code % 3;
          code = Math.floor(code / 3);
          if (k === 0) pts.set(h, pts.get(h)! + 2);
          else if (k === 1) pts.set(a, pts.get(a)! + 2);
          else {
            pts.set(h, pts.get(h)! + 1);
            pts.set(a, pts.get(a)! + 1);
          }
        }
        // Any tiebreak order is possible: try several.
        for (let t = 0; t < 4; t++) {
          const tb = new Map(rec.map((r) => [r.teamId, rand()]));
          const final = [...pts.keys()].sort((x, y) => pts.get(y)! - pts.get(x)! || tb.get(y)! - tb.get(x)!);
          final.forEach((teamId, i) => {
            const mark = marks.get(teamId)!;
            const got = rank(i + 1);
            if (mark === "out") expect(got, `team ${teamId}`).toBe(-1);
            else if (mark !== "alive") {
              const need = mark === "top_seed" ? 3 : mark === "bye" ? 2 : 1;
              expect(got, `team ${teamId} ${mark}`).toBeGreaterThanOrEqual(need);
            }
          });
        }
      }
    }
  });
});

describe("leagueClinches", () => {
  let db: TestDb;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await createTestDb());
  });
  afterEach(async () => {
    await close();
  });

  it("shows nothing before any game is final", async () => {
    await seedLeague(db);
    await seedTeams(db);
    const s = await leagueClinches(db);
    expect([...s.values()].every((v) => v === "alive")).toBe(true);
  });

  it("uses the full standings, tiebreaks included, once no regular-season game is left", async () => {
    await seedLeague(db, { regularSeasonEndWeek: 1 });
    const ids = await seedTeams(db);
    for (let i = 0; i < 6; i++) {
      await db.insert(matchups).values({
        week: 1,
        homeTeamId: ids[i]!,
        awayTeamId: ids[i + 6]!,
        homePoints: 200 - i * 10,
        awayPoints: 50 - i,
        final: true,
        winnerTeamId: ids[i]!,
      });
    }
    const s = await leagueClinches(db);
    // Six teams at 1-0, split by points for: ranks decide.
    expect(s.get(ids[0]!)).toBe("top_seed");
    expect(s.get(ids[1]!)).toBe("bye");
    expect(s.get(ids[5]!)).toBe("playoffs");
    expect(s.get(ids[6]!)).toBe("out");
  });

  it("never eliminates a team: the flag stays off until the seeding", async () => {
    await seedLeague(db);
    const ids = await seedTeams(db);
    await db.insert(matchups).values({
      week: 1,
      homeTeamId: ids[0]!,
      awayTeamId: ids[1]!,
      homePoints: 100,
      awayPoints: 90,
      final: false,
    });
    await leagueClinches(db);
    const rows = await db.select().from(teams);
    expect(rows.every((t) => !t.eliminated)).toBe(true);
  });
});
