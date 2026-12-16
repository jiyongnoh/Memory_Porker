import { randomInt } from 'node:crypto';

const suits = ['♠', '♥', '♦', '♣'];
const ranks = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

export const handNames = [
  '하이카드', '원페어', '투페어', '트리플', '스트레이트',
  '플러시', '풀하우스', '포카드', '스트레이트 플러시',
];

// The labels follow the order of the rank fields returned by score.
const tieBreakFields = [
  ['최고 카드'], ['페어'], ['높은 페어', '낮은 페어'], ['트리플'],
  ['스트레이트의 끝 카드'], ['플러시 카드', '두 번째 플러시 카드', '세 번째 플러시 카드', '네 번째 플러시 카드', '다섯 번째 플러시 카드'],
  ['트리플', '페어'], ['포카드'], ['스트레이트 플러시의 끝 카드'],
];
const kickerFields = ['키커', '두 번째 키커', '세 번째 키커', '네 번째 키커'];

export function deal() {
  const deck = suits.flatMap(suit => ranks.map(rank => ({ rank, suit })));
  for (let i = 0; i < 19; i++) {
    const other = randomInt(i, deck.length);
    [deck[i], deck[other]] = [deck[other], deck[i]];
  }
  return { board: deck.slice(0, 16), shared: deck.slice(16, 19) };
}

export function score(cards) {
  const ordered = cards.map(card => card.rank).sort((a, b) => b - a);
  const counts = new Map();
  for (const rank of ordered) counts.set(rank, (counts.get(rank) ?? 0) + 1);
  const groups = [...counts].sort(([a, countA], [b, countB]) => countB - countA || b - a);
  const byGroup = groups.map(([rank]) => rank);
  const [[top, count], [, secondCount] = []] = groups;
  const flush = cards.length === 5 && cards.every(card => card.suit === cards[0].suit);
  const straight = groups.length === 5
    ? (top - ordered[4] === 4 ? top : ordered.join() === '14,5,4,3,2' ? 5 : 0)
    : 0;

  if (straight && flush) return [8, straight];
  if (count === 4) return [7, ...byGroup];
  if (count === 3 && secondCount === 2) return [6, ...byGroup];
  if (flush) return [5, ...ordered];
  if (straight) return [4, straight];
  if (count === 3) return [3, ...byGroup];
  if (count === 2 && secondCount === 2) return [2, ...byGroup];
  if (count === 2) return [1, ...byGroup];
  return [0, ...ordered];
}

function firstDifference(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return i;
  }
  return -1;
}

export function compare(a, b) {
  const i = firstDifference(a, b);
  return i === -1 ? 0 : Math.sign((a[i] ?? 0) - (b[i] ?? 0));
}

export function decide(a, b) {
  const i = firstDifference(a, b);
  if (i === -1) return { winner: null, tieBreak: null };
  const winner = (a[i] ?? 0) > (b[i] ?? 0) ? 0 : 1;
  if (i === 0) return { winner, tieBreak: null };
  const fields = tieBreakFields[a[0]];
  return {
    winner,
    tieBreak: {
      field: fields[i - 1] ?? kickerFields[i - 1 - fields.length],
      ranks: [a[i] ?? null, b[i] ?? null],
    },
  };
}
