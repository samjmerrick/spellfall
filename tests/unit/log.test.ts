import { describe, expect, it } from 'vitest';
import { eventsFor, HIDDEN, type GameEvent } from '../../src/rules';
import { logLines } from '../../src/ui/duel/log';
import { place, setup } from './rules/helpers';

describe('match log', () => {
  it('words events from your side of the table', () => {
    const s = setup();
    const mine = place(s, 0, 'ember-cinder-scout');
    const theirs = place(s, 1, 'dusk-bone-walker');
    const events: GameEvent[] = [
      { type: 'TurnStarted', turn: 3, player: 1, maxMana: 2 },
      {
        type: 'SpellCast',
        player: 1,
        uid: 900,
        cardId: 'ember-cinder-bolt',
        speed: 'fast',
        targets: [{ kind: 'unit', uid: mine.uid }],
      },
      {
        type: 'AttackDeclared',
        player: 0,
        attacker: mine.uid,
        target: { kind: 'hero', player: 1 },
        stackId: 1,
      },
      { type: 'DamageDealt', uid: theirs.uid, amount: 2 },
      { type: 'UnitDied', uid: theirs.uid, cardId: 'dusk-bone-walker', owner: 1 },
      { type: 'HeroDamaged', player: 1, amount: 2 },
    ];
    expect(logLines(s, events)).toEqual([
      { side: null, text: 'Turn 3 · Opponent' },
      { side: 1, text: 'Opponent cast Cinder Bolt on your Cinder Scout' },
      { side: 0, text: 'Your Cinder Scout attacked their hero' },
      { side: 1, text: 'Enemy Bone Walker took 2 damage' },
      { side: 1, text: 'Enemy Bone Walker died' },
      { side: 1, text: 'Their hero took 2 damage' },
    ]);
  });

  it("never names the opponent's drawn cards", () => {
    const events = eventsFor(
      [
        { type: 'CardDrawn', player: 0, uid: 1, cardId: 'ember-fireball' },
        { type: 'CardDrawn', player: 1, uid: 2, cardId: 'ember-fireball' },
      ],
      0,
    );
    expect(events[1]).toMatchObject({ cardId: HIDDEN });
    expect(logLines(setup(), events).map((l) => l.text)).toEqual([
      'You drew Fireball',
      'Opponent drew a card',
    ]);
  });
});
