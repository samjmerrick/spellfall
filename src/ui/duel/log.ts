// The match log: one short line for each thing that happened, worded from your side of the table.
// Pass it events already filtered by `eventsFor`, so it can only say what you are allowed to know.
import {
  getCard,
  hasCard,
  type GameEvent,
  type GameState,
  type PlayerId,
  type StackItem,
  type TargetRef,
} from '../../rules';

export interface LogLine {
  /** Whose side the line is about, or null for a turn heading. */
  side: PlayerId | null;
  text: string;
}

const YOU: PlayerId = 0;

export function logLines(before: GameState, events: readonly GameEvent[]): LogLine[] {
  const units = new Map<number, { cardId: string; owner: PlayerId }>();
  before.boards.forEach((board, owner) =>
    board.forEach((u) => units.set(u.uid, { cardId: u.cardId, owner: owner as PlayerId })),
  );
  const stack = new Map<number, StackItem>(before.stack.map((i) => [i.id, i]));

  const name = (cardId: string) => (hasCard(cardId) ? getCard(cardId).name : 'a card');
  const unit = (uid: number) => {
    const u = units.get(uid);
    if (!u) return { side: YOU, text: 'A unit' };
    return { side: u.owner, text: `${u.owner === YOU ? 'Your' : 'Enemy'} ${name(u.cardId)}` };
  };
  const target = (t: TargetRef): string => {
    if (t.kind === 'hero') return t.player === YOU ? 'your hero' : 'their hero';
    if (t.kind === 'stack') return 'a spell';
    const u = unit(t.uid);
    return u.text === 'A unit' ? 'a unit' : u.text.replace(/^./, (c) => c.toLowerCase());
  };
  const who = (p: PlayerId) => (p === YOU ? 'You' : 'Opponent');
  const itemName = (id: number) => {
    const item = stack.get(id);
    if (!item) return { side: YOU, text: 'An action' };
    if (item.kind === 'attack') return { side: item.owner, text: `${unit(item.attacker).text}'s attack` };
    return { side: item.owner, text: name(item.cardId) };
  };

  const lines: LogLine[] = [];
  const add = (side: PlayerId | null, text: string) => lines.push({ side, text });
  const about = (uid: number, rest: string) => add(unit(uid).side, `${unit(uid).text} ${rest}`);

  for (const e of events) {
    switch (e.type) {
      case 'TurnStarted':
        add(null, e.player === YOU ? `Turn ${e.turn}` : `Turn ${e.turn} · Opponent`);
        break;
      case 'CardDrawn':
        add(e.player, e.player === YOU ? `You drew ${name(e.cardId)}` : 'Opponent drew a card');
        break;
      case 'CardBurned':
        add(e.player, e.player === YOU ? `${name(e.cardId)} was burned` : 'Opponent burned a card');
        break;
      case 'Fatigue':
        add(e.player, `${who(e.player)} took ${e.amount} fatigue damage`);
        break;
      case 'UnitPlayed':
        units.set(e.uid, { cardId: e.cardId, owner: e.player });
        add(e.player, `${who(e.player)} played ${name(e.cardId)}`);
        break;
      case 'UnitSummoned':
        units.set(e.uid, { cardId: e.cardId, owner: e.player });
        about(e.uid, 'was summoned');
        break;
      case 'SpellCast': {
        const on = e.targets.length ? ` on ${e.targets.map(target).join(' and ')}` : '';
        add(e.player, `${who(e.player)} cast ${name(e.cardId)}${on}`);
        break;
      }
      case 'StackItemAdded':
        stack.set(e.item.id, e.item);
        break;
      case 'AttackDeclared':
        add(e.player, `${unit(e.attacker).text} attacked ${target(e.target)}`);
        break;
      case 'Fizzled':
        add(itemName(e.id).side, `${itemName(e.id).text} fizzled`);
        break;
      case 'Countered':
        add(itemName(e.id).side, `${itemName(e.id).text} was countered`);
        break;
      case 'DamageDealt':
        about(e.uid, `took ${e.amount} damage`);
        break;
      case 'BarrierBroken':
        about(e.uid, 'lost its Barrier');
        break;
      case 'UnitHealed':
        about(e.uid, `healed ${e.amount}`);
        break;
      case 'UnitBuffed':
        about(e.uid, `got ${signed(e.power)}/${signed(e.health)}`);
        break;
      case 'UnitFrozen':
        about(e.uid, 'was frozen');
        break;
      case 'Silenced':
        about(e.uid, 'was silenced');
        break;
      case 'UnitDied':
        about(e.uid, 'died');
        break;
      case 'UnitBounced':
        about(e.uid, 'returned to hand');
        break;
      case 'UnitControlled': {
        const u = units.get(e.uid);
        if (u) units.set(e.uid, { ...u, owner: e.to });
        add(e.to, `${who(e.to)} took control of ${name(u?.cardId ?? '')}`);
        break;
      }
      case 'HeroDamaged':
        add(e.player, `${e.player === YOU ? 'Your' : 'Their'} hero took ${e.amount} damage`);
        break;
      case 'HeroHealed':
        add(e.player, `${e.player === YOU ? 'Your' : 'Their'} hero healed ${e.amount}`);
        break;
      case 'ExtraTurn':
        add(e.player, `${who(e.player)} got an extra turn`);
        break;
    }
  }
  return lines;
}

const signed = (n: number) => (n < 0 ? String(n) : `+${n}`);
