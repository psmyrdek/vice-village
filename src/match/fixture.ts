/** One drawn match: the opponent, the kits and the simulation. No three.js. */
import { drawKits, type Kit } from './kits';
import { makeRng } from './rng';
import { MatchSim } from './MatchSim';
import { HOME_TEAM, OPPONENTS } from './teams';

export interface Fixture {
  seed: number;
  names: [string, string];
  kits: [Kit, Kit];
  sim: MatchSim;
}

export function drawFixture(seed: number, opponent?: number): Fixture {
  const rng = makeRng(seed ^ 0x5bd1e995);
  const i = Math.floor(rng() * OPPONENTS.length);
  return {
    seed,
    names: [HOME_TEAM, OPPONENTS[opponent ?? i]],
    kits: drawKits(rng),
    sim: new MatchSim(seed),
  };
}
