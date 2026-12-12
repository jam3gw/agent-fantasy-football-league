/** The playoff bracket model (SPEC §3.7) behind /playoffs. */
import { describe, expect, it } from "vitest";
import { buildBracket, type BracketMatchupRow, type BracketSide } from "../lib/bracket";

const START = 15;
// Team ids 101..112; seed n is team 100 + n.
const SEEDS: Record<string, number> = { "101": 1, "102": 2, "103": 3, "104": 4, "105": 5, "106": 6 };
const ORDER = Array.from({ length: 12 }, (_, i) => 101 + i);

let nextId = 1;
function row(week: number, round: number, home: number, away: number, extra: Partial<BracketMatchupRow> = {}): BracketMatchupRow {
  return {
    id: nextId++,
    week,
    homeTeamId: home,
    awayTeamId: away,
    homePoints: null,
    awayPoints: null,
    final: false,
    isPlayoff: true,
    playoffRound: round,
    winnerTeamId: null,
    ...extra,
  };
}

const ids = (s: BracketSide) => (s.kind === "team" ? s.teamId : s.label);

describe("buildBracket", () => {
  it("before the seeding, draws the bracket from the standings and says it is projected", () => {
    const b = buildBracket({ seeds: {}, standingsOrder: ORDER, playoffMatchups: [], playoffStartWeek: START, playoffTeams: 6 });
    expect(b.projected).toBe(true);
    expect(b.byes).toEqual([101, 102]);
    const [r1, r2, r3] = b.rounds;
    expect(r1!.games.map((g) => [ids(g.top), ids(g.bottom)])).toEqual([
      [103, 106],
      [104, 105],
    ]);
    expect(r2!.games.map((g) => [ids(g.top), ids(g.bottom)])).toEqual([
      [101, "Lowest seed left"],
      [102, "Other first-round winner"],
    ]);
    expect(r3!.games).toHaveLength(1);
    expect(r3!.week).toBe(17);
    expect(b.championTeamId).toBeNull();
  });

  it("ignores stray playoff rows while projected", () => {
    const b = buildBracket({
      seeds: {},
      standingsOrder: ORDER,
      playoffMatchups: [row(15, 1, 112, 111)],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(ids(b.rounds[0]!.games[0]!.top)).toBe(103);
  });

  it("after the seeding, uses the stored seeds and the engine's rows, live points included", () => {
    const b = buildBracket({
      seeds: SEEDS,
      // Standings changed after the seeding; the stored seeds win.
      standingsOrder: [...ORDER].reverse(),
      playoffMatchups: [
        row(15, 1, 104, 105, { homePoints: 40.5, awayPoints: 22 }),
        row(15, 1, 103, 106),
      ],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(b.projected).toBe(false);
    const [g1, g2] = b.rounds[0]!.games;
    expect([ids(g1!.top), ids(g1!.bottom), g1!.state]).toEqual([103, 106, "upcoming"]);
    expect([ids(g2!.top), ids(g2!.bottom), g2!.state]).toEqual([104, 105, "live"]);
    expect(g2!.top).toMatchObject({ seed: 4, points: 40.5 });
  });

  it("knows the semifinal pairing once both first-round games are final", () => {
    // Seed 6 upsets 3; seed 4 beats 5. Seed 1 meets the lowest seed left (6).
    const b = buildBracket({
      seeds: SEEDS,
      standingsOrder: ORDER,
      playoffMatchups: [
        row(15, 1, 103, 106, { final: true, homePoints: 90, awayPoints: 101, winnerTeamId: 106 }),
        row(15, 1, 104, 105, { final: true, homePoints: 120, awayPoints: 99, winnerTeamId: 104 }),
      ],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(b.rounds[1]!.games.map((g) => [ids(g.top), ids(g.bottom)])).toEqual([
      [101, 106],
      [102, 104],
    ]);
  });

  it("draws the final from the semifinal winners and crowns the champion", () => {
    const b = buildBracket({
      seeds: SEEDS,
      standingsOrder: ORDER,
      playoffMatchups: [
        row(15, 1, 103, 106, { final: true, homePoints: 90, awayPoints: 101, winnerTeamId: 106 }),
        row(15, 1, 104, 105, { final: true, homePoints: 120, awayPoints: 99, winnerTeamId: 104 }),
        row(16, 2, 101, 106, { final: true, homePoints: 80, awayPoints: 95, winnerTeamId: 106 }),
        row(16, 2, 102, 104, { final: true, homePoints: 110, awayPoints: 100, winnerTeamId: 102 }),
      ],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    const final = b.rounds[2]!.games[0]!;
    // Higher seed (2) on top, before the engine writes the week-17 row.
    expect([ids(final.top), ids(final.bottom)]).toEqual([102, 106]);
    expect(b.championTeamId).toBeNull();

    const done = buildBracket({
      seeds: SEEDS,
      standingsOrder: ORDER,
      playoffMatchups: [
        row(15, 1, 103, 106, { final: true, winnerTeamId: 106 }),
        row(15, 1, 104, 105, { final: true, winnerTeamId: 104 }),
        row(16, 2, 101, 106, { final: true, winnerTeamId: 106 }),
        row(16, 2, 102, 104, { final: true, winnerTeamId: 102 }),
        row(17, 3, 102, 106, { final: true, homePoints: 130, awayPoints: 130, winnerTeamId: 102 }),
      ],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(done.championTeamId).toBe(102);
    expect(done.rounds[2]!.games[0]!.state).toBe("final");
  });

  it("a tied playoff game goes to the higher seed, as the engine records it", () => {
    const b = buildBracket({
      seeds: SEEDS,
      standingsOrder: ORDER,
      playoffMatchups: [
        // 3 v 6 tied: the engine stores the higher seed (3) as the winner.
        row(15, 1, 103, 106, { final: true, homePoints: 100, awayPoints: 100, winnerTeamId: 103 }),
        row(15, 1, 104, 105, { final: true, homePoints: 90, awayPoints: 95, winnerTeamId: 105 }),
      ],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(b.rounds[0]!.games[0]!.winnerTeamId).toBe(103);
    // Winners 3 and 5: seed 1 plays 5 (the lowest left), seed 2 plays 3.
    expect(b.rounds[1]!.games.map((g) => [ids(g.top), ids(g.bottom)])).toEqual([
      [101, 105],
      [102, 103],
    ]);
  });

  it("a negative score still counts as a game under way", () => {
    const b = buildBracket({
      seeds: SEEDS,
      standingsOrder: ORDER,
      playoffMatchups: [row(15, 1, 103, 106, { homePoints: 0, awayPoints: -1 }), row(15, 1, 104, 105)],
      playoffStartWeek: START,
      playoffTeams: 6,
    });
    expect(b.rounds[0]!.games.map((g) => g.state)).toEqual(["live", "upcoming"]);
  });
});
