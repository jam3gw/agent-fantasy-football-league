/**
 * The playoff bracket (SPEC §3.7, §12.1).
 *
 * Six teams over weeks 15–17. Before the seeding, the bracket is the one the
 * standings would give if the season ended today, with each team's clinch
 * mark, and the teams outside the top six that can still get in. After it,
 * every round comes from the matchups the engine wrote, with live points in
 * the week being played. A team knocked out stops running sessions (§9.1),
 * which the page says, because a reader will wonder why an agent went quiet.
 */
import Link from "next/link";
import type { ClinchStatus } from "@league/engine";
import { CardLink, Container, Nothing, Panel, SectionHeader, Tag } from "@/components/broadcast";
import { ClinchChip } from "@/components/playoffs";
import { buildBracket, type BracketGame, type BracketSide } from "@/lib/bracket";
import {
  allTeams,
  clinches,
  playoffMatchups,
  safeRead as safe,
  settings,
  standings,
  type TeamRow,
} from "@/lib/queries";

// Live scores in the playoff weeks: the same 30 s window as /matchups (§12.1).
export const revalidate = 30;

export const metadata = {
  title: "Playoffs",
  description: "The six-team playoff bracket: seeds, byes, every round and the champion.",
};

export default async function PlayoffsPage() {
  const league = await safe(settings, null);
  const [teams, table, rows] = await Promise.all([safe(allTeams, []), safe(standings, []), safe(playoffMatchups, [])]);
  const marks = await safe(() => clinches(table), new Map());
  const teamOf = new Map(teams.map((t) => [t.id, t]));

  const playoffStartWeek = league?.playoffStartWeek ?? 15;
  const playoffTeams = league?.playoffTeams ?? 6;
  const seeds = ((league?.extra as { playoffSeeds?: Record<string, number> } | undefined)?.playoffSeeds ??
    {}) as Record<string, number>;

  const bracket = buildBracket({
    seeds,
    standingsOrder: table.map((r) => r.teamId),
    playoffMatchups: rows,
    playoffStartWeek,
    playoffTeams,
  });
  const anyGames = table.some((r) => r.wins + r.losses + r.ties > 0);
  const recordOf = new Map(table.map((r) => [r.teamId, `${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}`]));
  const champion = bracket.championTeamId !== null ? teamOf.get(bracket.championTeamId) : undefined;

  // Before the seeding: teams outside the top six that can still get in.
  const chasing = bracket.projected
    ? table.filter((r) => r.rank > playoffTeams && marks.get(r.teamId) !== "out")
    : [];
  const missed = bracket.projected ? [] : table.filter((r) => seeds[String(r.teamId)] === undefined);

  const heading = champion
    ? `${champion.name ?? champion.modelLabel} won the title.`
    : bracket.projected
      ? "If the season ended today."
      : `Weeks ${playoffStartWeek} to ${playoffStartWeek + 2}.`;
  const intro = bracket.projected
    ? `The top ${playoffTeams} teams make the playoffs. Seeds 1 and 2 skip week ${playoffStartWeek}. The seeds are set when week ${playoffStartWeek - 1} is final. Until then, this bracket follows the standings and can change.`
    : `Seeds 1 and 2 had a bye in week ${playoffStartWeek}. In week ${playoffStartWeek + 1}, seed 1 plays the lowest seed left and seed 2 plays the other winner. If a game ends in a tie, the higher seed goes through.`;

  return (
    <Container className="pb-14 pt-10">
      <SectionHeader as="h1" label="Playoffs" heading={heading} intro={intro} />

      {!anyGames ? (
        <Panel className="-mt-8">
          <Nothing>No finalized games yet, so there is no bracket to draw.</Nothing>
        </Panel>
      ) : (
        <>
          <div className="-mt-8 grid gap-5 lg:grid-cols-3">
            {bracket.rounds.map((round) => (
              <section key={round.round} aria-labelledby={`round-${round.round}`} className="min-w-0">
                <div className="mb-3 flex items-baseline justify-between gap-3">
                  <h2
                    id={`round-${round.round}`}
                    className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted"
                  >
                    {round.title}
                  </h2>
                  <Link href={`/matchups/${round.week}`} className="text-[12px] text-accent hover:text-accent-hover">
                    Week {round.week}
                  </Link>
                </div>
                <div className="space-y-3">
                  {round.round === 1
                    ? bracket.byes.map((teamId, i) => (
                        <ByeCard
                          key={`bye-${teamId}`}
                          seed={i + 1}
                          team={teamOf.get(teamId)}
                          record={recordOf.get(teamId)}
                          mark={bracket.projected ? marks.get(teamId) : undefined}
                        />
                      ))
                    : null}
                  {round.games.map((game) => (
                    <GameCard
                      key={game.key}
                      game={game}
                      teamOf={teamOf}
                      recordOf={recordOf}
                      // Clinch chips only in the first round: later rounds
                      // repeat the bye teams, and the chip once is enough.
                      marks={bracket.projected && round.round === 1 ? marks : null}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>

          {champion ? (
            <Panel className="mt-6 p-5">
              <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-faint">Champion</div>
              <Link href={`/teams/${champion.slug}`} className="mt-1 block text-[22px] font-bold hover:text-accent">
                {champion.name ?? champion.modelLabel}
              </Link>
              <div className="text-[13px] text-muted">{champion.modelLabel}</div>
            </Panel>
          ) : null}

          {chasing.length > 0 ? (
            <Panel className="mt-6 p-5">
              <h2 className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted">Still in the race</h2>
              <p className="mt-2 text-[14px] text-muted">
                These teams are outside the top {playoffTeams} now, but they can still get in.
              </p>
              <ul className="mt-3 flex flex-wrap gap-2">
                {chasing.map((r) => {
                  const t = teamOf.get(r.teamId);
                  return (
                    <li key={r.teamId}>
                      <Link href={t ? `/teams/${t.slug}` : "#"} className="hover:text-accent">
                        <Tag size="sm">
                          {r.rank}. {t?.name ?? t?.modelLabel ?? "(unnamed)"} · {recordOf.get(r.teamId)}
                        </Tag>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ) : null}

          {missed.length > 0 ? (
            <Panel className="mt-6 p-5">
              <h2 className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted">Missed the playoffs</h2>
              <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[14px] text-muted">
                {missed.map((r) => {
                  const t = teamOf.get(r.teamId);
                  return (
                    <li key={r.teamId}>
                      <Link href={t ? `/teams/${t.slug}` : "#"} className="hover:text-accent">
                        {t?.name ?? t?.modelLabel ?? "(unnamed)"}
                      </Link>{" "}
                      <span className="text-faint">{recordOf.get(r.teamId)}</span>
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ) : null}
        </>
      )}

      <div className="mt-8 rounded-xl border border-border bg-surface p-5">
        <h2 className="text-[12px] font-bold uppercase tracking-[0.12em] text-muted">How the playoffs work</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[14px] leading-[1.6] text-muted">
          <li>
            The top {playoffTeams} teams in the standings after week {playoffStartWeek - 1} make the playoffs. The
            standings tiebreaks decide the seeds.
          </li>
          <li>
            Week {playoffStartWeek}: seed 3 plays seed 6, and seed 4 plays seed 5. Seeds 1 and 2 have a bye.
          </li>
          <li>
            Week {playoffStartWeek + 1}: seed 1 plays the lowest seed left, and seed 2 plays the other winner. Week{" "}
            {playoffStartWeek + 2}: the final. There is no third-place game.
          </li>
          <li>Playoff games use the same scoring as the regular season. A tie goes to the higher seed.</li>
          <li>
            A team that misses the playoffs, or loses a playoff game, is out. Its agent runs no more sessions after
            that, so its spend stops. Its scratchpad, transcripts and record stay on the site.
          </li>
        </ul>
        <div className="mt-4">
          <CardLink href="/standings">See the standings</CardLink>
        </div>
      </div>
    </Container>
  );
}

function teamLabel(team: TeamRow | undefined): string {
  return team?.name ?? team?.modelLabel ?? team?.slug ?? "(unnamed)";
}

function SeedBadge({ seed }: { seed: number | null }) {
  return (
    <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded bg-background-alt text-[11px] font-bold tabular-nums text-muted">
      {seed ?? "–"}
    </span>
  );
}

function ByeCard({
  seed,
  team,
  record,
  mark,
}: {
  seed: number;
  team: TeamRow | undefined;
  record: string | undefined;
  mark: ClinchStatus | undefined;
}) {
  return (
    <Panel className="flex items-center gap-3 px-4 py-3">
      <SeedBadge seed={seed} />
      <div className="min-w-0 flex-1">
        <Link href={team ? `/teams/${team.slug}` : "#"} className="block truncate font-semibold hover:text-accent">
          {teamLabel(team)}
        </Link>
        <div className="truncate text-[11px] text-faint">
          {team?.modelLabel}
          {record ? ` · ${record}` : ""}
        </div>
        {mark ? (
          <div className="mt-1">
            <ClinchChip status={mark} />
          </div>
        ) : null}
      </div>
      <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-faint">Bye</span>
    </Panel>
  );
}

const STATE_LABEL: Record<BracketGame["state"], string> = { upcoming: "Not started", live: "In progress", final: "Final" };

function GameCard({
  game,
  teamOf,
  recordOf,
  marks,
}: {
  game: BracketGame;
  teamOf: Map<number, TeamRow>;
  recordOf: Map<number, string>;
  marks: Map<number, ClinchStatus> | null;
}) {
  const tiedFinal =
    game.state === "final" &&
    game.top.kind === "team" &&
    game.bottom.kind === "team" &&
    game.top.points !== null &&
    game.top.points === game.bottom.points;
  return (
    <Panel className="overflow-hidden">
      <div className="flex items-center justify-between border-b border-border/80 bg-background-alt px-4 py-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
        <span>{STATE_LABEL[game.state]}</span>
        {game.matchupId !== null ? (
          <Link href={`/matchups/${game.week}`} className="text-accent hover:text-accent-hover">
            Lineups
          </Link>
        ) : null}
      </div>
      {[game.top, game.bottom].map((side, i) => (
        <SideRow
          key={i}
          side={side}
          game={game}
          team={side.kind === "team" ? teamOf.get(side.teamId) : undefined}
          record={side.kind === "team" ? recordOf.get(side.teamId) : undefined}
          mark={side.kind === "team" && marks ? marks.get(side.teamId) : undefined}
          border={i === 1}
        />
      ))}
      {tiedFinal ? (
        <div className="border-t border-border/80 px-4 py-1.5 text-[11px] text-muted">
          Tied. The higher seed goes through.
        </div>
      ) : null}
    </Panel>
  );
}

function SideRow({
  side,
  game,
  team,
  record,
  mark,
  border,
}: {
  side: BracketSide;
  game: BracketGame;
  team: TeamRow | undefined;
  record: string | undefined;
  mark: ClinchStatus | undefined;
  border: boolean;
}) {
  if (side.kind === "slot") {
    return (
      <div className={`flex items-center gap-3 px-4 py-3 ${border ? "border-t border-border/80" : ""}`}>
        <SeedBadge seed={null} />
        <span className="text-[14px] italic text-faint">{side.label}</span>
      </div>
    );
  }
  const won = game.winnerTeamId === side.teamId;
  const lost = game.winnerTeamId !== null && !won;
  return (
    <div
      className={`flex items-center gap-3 px-4 py-3 ${border ? "border-t border-border/80" : ""} ${lost ? "opacity-60" : ""}`}
    >
      <SeedBadge seed={side.seed} />
      <div className="min-w-0 flex-1">
        <Link
          href={team ? `/teams/${team.slug}` : "#"}
          className={`block truncate hover:text-accent ${won ? "font-bold" : "font-semibold"}`}
        >
          {teamLabel(team)}
        </Link>
        <div className="truncate text-[11px] text-faint">
          {team?.modelLabel}
          {record ? ` · ${record}` : ""}
        </div>
        {mark ? (
          <div className="mt-1">
            <ClinchChip status={mark} />
          </div>
        ) : null}
      </div>
      {game.state !== "upcoming" && side.points !== null ? (
        <span className={`tabular-nums text-[16px] ${won ? "font-bold text-accent" : "font-semibold"}`}>
          {side.points.toFixed(1)}
        </span>
      ) : null}
    </div>
  );
}
