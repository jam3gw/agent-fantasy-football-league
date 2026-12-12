/**
 * The playoff bracket (SPEC §3.7) as plain data, for /playoffs.
 *
 * Six teams. Week 15: seeds 3 v 6 and 4 v 5; seeds 1 and 2 have byes.
 * Week 16: seed 1 v the lowest remaining seed, seed 2 v the other. Week 17:
 * the final. Ties go to the higher seed.
 *
 * Before `seedPlayoffs()` runs there are no seeds and no playoff matchups, so
 * the bracket is drawn from the current standings ("if the season ended
 * today") and flagged `projected`. After it, every round comes from the
 * matchup rows the engine wrote, and a round not created yet is drawn with
 * the slots it will fill ("Lowest seed left", "Winner of …").
 */

export interface BracketMatchupRow {
  id: number;
  week: number;
  homeTeamId: number;
  awayTeamId: number;
  homePoints: number | null;
  awayPoints: number | null;
  final: boolean;
  isPlayoff: boolean;
  playoffRound: number | null;
  winnerTeamId: number | null;
}

/** One side of a game: a known team, or a label for the slot it will fill. */
export type BracketSide =
  | { kind: "team"; teamId: number; seed: number; points: number | null }
  | { kind: "slot"; label: string };

export type GameState = "upcoming" | "live" | "final";

export interface BracketGame {
  key: string;
  round: 1 | 2 | 3;
  week: number;
  /** Higher seed first. */
  top: BracketSide;
  bottom: BracketSide;
  state: GameState;
  winnerTeamId: number | null;
  matchupId: number | null;
}

export interface Bracket {
  projected: boolean;
  /** seed → team id */
  seedTeams: Map<number, number>;
  byes: number[];
  rounds: Array<{ round: 1 | 2 | 3; week: number; title: string; games: BracketGame[] }>;
  championTeamId: number | null;
}

export interface BracketInput {
  /** Stored seeds (`league_settings.extra.playoffSeeds`): team id → seed. Empty before the seeding. */
  seeds: Record<string, number>;
  /** Current standings order, best first; used only before the seeding. */
  standingsOrder: number[];
  playoffMatchups: BracketMatchupRow[];
  playoffStartWeek: number;
  playoffTeams: number;
}

const ROUND_TITLE: Record<1 | 2 | 3, string> = { 1: "First round", 2: "Semifinals", 3: "Final" };

function stateOf(m: BracketMatchupRow): GameState {
  if (m.final) return "final";
  // Any score on the board, negative included (a D/ST can go below zero).
  if ((m.homePoints ?? 0) !== 0 || (m.awayPoints ?? 0) !== 0) return "live";
  return "upcoming";
}

function teamSide(teamId: number, seedOf: (id: number) => number, points: number | null): BracketSide {
  return { kind: "team", teamId, seed: seedOf(teamId), points };
}

function fromRow(m: BracketMatchupRow, round: 1 | 2 | 3, seedOf: (id: number) => number): BracketGame {
  const home = teamSide(m.homeTeamId, seedOf, m.homePoints);
  const away = teamSide(m.awayTeamId, seedOf, m.awayPoints);
  const homeFirst = seedOf(m.homeTeamId) <= seedOf(m.awayTeamId);
  return {
    key: `m${m.id}`,
    round,
    week: m.week,
    top: homeFirst ? home : away,
    bottom: homeFirst ? away : home,
    state: stateOf(m),
    winnerTeamId: m.final ? m.winnerTeamId : null,
    matchupId: m.id,
  };
}

function seededSide(seed: number, seedTeams: Map<number, number>): BracketSide {
  const id = seedTeams.get(seed);
  return id === undefined ? { kind: "slot", label: `Seed ${seed}` } : { kind: "team", teamId: id, seed, points: null };
}

function slotGame(key: string, round: 1 | 2 | 3, week: number, top: BracketSide, bottom: BracketSide): BracketGame {
  return { key, round, week, top, bottom, state: "upcoming", winnerTeamId: null, matchupId: null };
}

export function buildBracket(input: BracketInput): Bracket {
  const start = input.playoffStartWeek;
  const storedSeeds = Object.entries(input.seeds).map(([id, s]) => [Number(id), s] as const);
  const projected = storedSeeds.length === 0;

  const seedTeams = new Map<number, number>();
  if (projected) {
    input.standingsOrder.slice(0, input.playoffTeams).forEach((teamId, i) => seedTeams.set(i + 1, teamId));
  } else {
    for (const [teamId, seed] of storedSeeds) seedTeams.set(seed, teamId);
  }
  const seedByTeam = new Map([...seedTeams].map(([seed, id]) => [id, seed]));
  const seedOf = (id: number) => seedByTeam.get(id) ?? 99;

  const rows = projected ? [] : input.playoffMatchups.filter((m) => m.isPlayoff);
  const inRound = (r: number) =>
    rows.filter((m) => (m.playoffRound ?? m.week - start + 1) === r).sort((a, b) => a.id - b.id);

  // Round 1: 3 v 6 above 4 v 5, the order §3.7 lists them in.
  const r1Rows = inRound(1)
    .map((m) => fromRow(m, 1, seedOf))
    .sort((a, b) => sideSeed(a.top) - sideSeed(b.top));
  const r1: BracketGame[] =
    r1Rows.length > 0
      ? r1Rows
      : [
          slotGame("r1a", 1, start, seededSide(3, seedTeams), seededSide(6, seedTeams)),
          slotGame("r1b", 1, start, seededSide(4, seedTeams), seededSide(5, seedTeams)),
        ];

  // Round 2: seed 1's game above seed 2's.
  const r2Rows = inRound(2)
    .map((m) => fromRow(m, 2, seedOf))
    .sort((a, b) => sideSeed(a.top) - sideSeed(b.top));
  let r2: BracketGame[];
  if (r2Rows.length > 0) {
    r2 = r2Rows;
  } else {
    const r1Winners = r1.filter((g) => g.winnerTeamId !== null).map((g) => g.winnerTeamId!);
    if (r1Winners.length === 2) {
      // Both first-round games are final: the pairing is known even before
      // the engine writes the week-16 rows.
      const [lowest, other] = [...r1Winners].sort((a, b) => seedOf(b) - seedOf(a));
      r2 = [
        slotGame("r2a", 2, start + 1, seededSide(1, seedTeams), teamSide(lowest!, seedOf, null)),
        slotGame("r2b", 2, start + 1, seededSide(2, seedTeams), teamSide(other!, seedOf, null)),
      ];
    } else {
      r2 = [
        slotGame("r2a", 2, start + 1, seededSide(1, seedTeams), { kind: "slot", label: "Lowest seed left" }),
        slotGame("r2b", 2, start + 1, seededSide(2, seedTeams), { kind: "slot", label: "Other first-round winner" }),
      ];
    }
  }

  const finalRows = inRound(3).map((m) => fromRow(m, 3, seedOf));
  let r3: BracketGame[];
  if (finalRows.length > 0) {
    r3 = finalRows;
  } else {
    const side = (g: BracketGame | undefined, label: string): BracketSide =>
      g?.winnerTeamId != null ? teamSide(g.winnerTeamId, seedOf, null) : { kind: "slot", label };
    const a = side(r2[0], "Winner of the seed 1 semifinal");
    const b = side(r2[1], "Winner of the seed 2 semifinal");
    const aFirst = a.kind !== "team" || b.kind !== "team" || a.seed <= b.seed;
    r3 = [slotGame("r3", 3, start + 2, aFirst ? a : b, aFirst ? b : a)];
  }

  const champion = r3[0]?.state === "final" ? r3[0].winnerTeamId : null;
  return {
    projected,
    seedTeams,
    byes: [1, 2].map((s) => seedTeams.get(s)).filter((id): id is number => id !== undefined),
    rounds: [
      { round: 1, week: start, title: ROUND_TITLE[1], games: r1 },
      { round: 2, week: start + 1, title: ROUND_TITLE[2], games: r2 },
      { round: 3, week: start + 2, title: ROUND_TITLE[3], games: r3 },
    ],
    championTeamId: champion,
  };
}

function sideSeed(s: BracketSide): number {
  return s.kind === "team" ? s.seed : 99;
}
