const get = id => document.getElementById(id);
const socket = io();
const storeKey = 'memory-poker-session';
const slots = 'ABCDEFGHIJKLMNOP';
const rankLabels = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const suitLabels = { '♠': '스페이드', '♥': '하트', '♦': '다이아몬드', '♣': '클로버' };
const roomCodePattern = /^[A-Z2-9]{6}$/;
const phases = {
  countdown: ['곧 시작합니다', '시작하면 카드 16장이 공개돼요.', '시작까지'],
  memorize: ['카드를 기억하세요', '20초 동안 카드의 숫자, 무늬, 위치를 외우세요.', '암기 시간'],
  cover: ['암기 종료', '카드판을 가렸어요. 이제 공용 카드가 공개돼요.', ''],
  choose: ['카드를 고르세요', '공용 카드와 가장 강한 조합을 만드는 두 칸을 찾으세요.', '선택 시간'],
};
const outcomes = { win: '승리', loss: '패배', draw: '무승부' };
const suits = Object.keys(suitLabels);
const handStyles = ['high', 'pair', 'two-pair', 'triple', 'straight', 'flush', 'full-house', 'four', 'straight-flush', 'royal'];
const showdownSteps = [
  { stage: 'cards', end: 740 },
  { stage: 'hands', end: 1_950 },
  { stage: 'spotlight', end: 2_700 },
];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let state;
let recover;
let selection = [];
let deadline;
let pendingRoomAction = false;
let pendingLock = false;
let clockTimer;
let showdownTimer;
let showdownStarted;
let opponentLeft = false;
let roomSession;
let locatedCard;
let locationTimer;
let locationScroll;
let resultCardReturn;
const incomingURL = new URL(window.location.href);
let invitation = incomingURL.searchParams.get('room')?.trim().toUpperCase() ?? null;

try {
  roomSession = JSON.parse(sessionStorage.getItem(storeKey));
} catch {
  roomSession = null;
}

function saveSession(session) {
  roomSession = session;
  try {
    if (session) sessionStorage.setItem(storeKey, JSON.stringify(session));
    else sessionStorage.removeItem(storeKey);
  } catch {
    // Keep the active socket session available during this visit.
  }
}

const tiles = Array.from(slots, (slot, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.addEventListener('click', () => {
    if (!canChoose()) return;
    if (selection.includes(index)) selection = selection.filter(item => item !== index);
    else if (selection.length < 2) selection = [...selection, index];
    else return;
    socket.emit('hand:pick', { round: state.round, pick: selection });
    renderBoard();
    renderControls();
  });
  get('board').append(button);
  return button;
});

function showLobbyNotice(message = '') {
  get('lobby-notice').textContent = message;
}

function showRoomNotice(message = '', success = false) {
  const notice = get('room-notice');
  notice.textContent = message;
  notice.classList.toggle('success', success);
}

function clearInvitation() {
  if (invitation === null) return;
  invitation = null;
  incomingURL.searchParams.delete('room');
  history.replaceState(history.state, '', incomingURL);
}

function setConnection() {
  const indicator = get('connection-status');
  indicator.classList.toggle('online', socket.connected);
  indicator.lastChild.textContent = socket.connected ? ' 서버 연결됨' : ' 서버에 연결 중';
  get('create-room').disabled = get('join-room').disabled = !socket.connected || pendingRoomAction;
  get('leave-room').disabled = !socket.connected && !opponentLeft;
}

function rankLabel(rank) {
  return rankLabels[rank] ?? rank;
}

function cardLabel(card) {
  return `${suitLabels[card.suit]} ${rankLabel(card.rank)}`;
}

function cardArt(card, describe = true) {
  const art = document.createElement('span');
  art.className = 'card-art';
  art.style.setProperty('--card-x', `${(card.rank - 2) * 100 / 12}%`);
  art.style.setProperty('--card-y', `${suits.indexOf(card.suit) * 100 / 3}%`);
  if (describe) {
    art.setAttribute('role', 'img');
    art.setAttribute('aria-label', cardLabel(card));
  } else {
    art.setAttribute('aria-hidden', 'true');
  }
  return art;
}

document.querySelector('.card-ace').append(cardArt({ rank: 14, suit: '♠' }, false));
document.querySelector('.card-queen').append(cardArt({ rank: 12, suit: '♥' }, false));

function smallCard(card, interactive = false) {
  const element = document.createElement(interactive ? 'button' : 'span');
  element.className = 'mini-card';
  if (interactive) element.type = 'button';
  if (card) {
    element.classList.add('face');
    element.append(cardArt(card, !interactive));
  } else {
    element.setAttribute('aria-hidden', 'true');
  }
  return element;
}

function clearCardLocation() {
  clearTimeout(locationTimer);
  locationScroll?.abort();
  if (locatedCard) locatedCard.removeAttribute('data-located');
  locatedCard = null;
}

function clearCardNavigation() {
  clearCardLocation();
  resultCardReturn = null;
  get('return-to-result').hidden = true;
}

function highlightCard(card) {
  locatedCard = card;
  card.setAttribute('data-located', '');
  locationTimer = setTimeout(clearCardLocation, 900);
}

function locateCard(target, returnCard, keyboard) {
  if (!target || get('match').dataset.stage !== 'verdict') return;
  clearCardNavigation();
  resultCardReturn = returnCard;
  const flash = () => {
    clearTimeout(locationTimer);
    locationScroll?.abort();
    highlightCard(target);
    const back = get('return-to-result');
    back.hidden = false;
    if (keyboard) back.focus({ preventScroll: true });
  };
  const root = document.scrollingElement;
  const bounds = target.getBoundingClientRect();
  const center = root.scrollTop + bounds.top + (bounds.height - root.clientHeight) / 2;
  const destination = Math.max(0, Math.min(center, root.scrollHeight - root.clientHeight));
  const animate = !reducedMotion.matches && Math.abs(root.scrollTop - destination) > 2;
  if (animate) {
    locationScroll = new AbortController();
    document.addEventListener('scrollend', flash, { once: true, signal: locationScroll.signal });
    locationTimer = setTimeout(flash, 550);
  }
  target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: animate ? 'smooth' : 'auto' });
  if (!animate) flash();
}

function locateResultCard(source, keyboard, returnCard = source) {
  const { sharedIndex, boardIndex } = source.dataset;
  const target = sharedIndex === undefined ? tiles[boardIndex] : get('shared-cards').children[sharedIndex];
  locateCard(target, returnCard, keyboard);
}

function canChoose() {
  return socket.connected && state?.phase === 'choose' && !state.players[state.you].locked &&
    !pendingLock && performance.now() < deadline;
}

function decisionFor(card, players) {
  const { tieBreak, winner } = state.result ?? {};
  if (!card || !tieBreak) return '';
  const player = players.find(index => card.rank === tieBreak.ranks[index]);
  if (player === undefined) return '';
  return player === winner ? 'win' : 'loss';
}

function renderBoard(showDecision = false) {
  const roundResult = state.result;
  const memoryCards = state.phase === 'memorize' && performance.now() < deadline ? state.board : null;
  const own = roundResult?.hands[state.you];
  const other = roundResult?.hands[1 - state.you];
  const choosing = canChoose();
  for (const [index, tile] of tiles.entries()) {
    const slot = slots[index];
    const ownIndex = own?.pick.indexOf(index) ?? -1;
    const otherIndex = other?.pick.indexOf(index) ?? -1;
    const card = memoryCards?.[index] ?? own?.cards[ownIndex] ?? other?.cards[otherIndex];
    const owners = [];
    if (ownIndex >= 0) owners.push(state.you);
    if (otherIndex >= 0) owners.push(1 - state.you);
    const decision = showDecision ? decisionFor(card, owners) : '';
    const selected = selection.includes(index);
    tile.className = card ? 'tile face' : 'tile back';
    tile.dataset.decision = decision;
    if (state.phase === 'choose' && selected) tile.classList.add('selected');
    if (ownIndex >= 0) tile.classList.add('mine');
    if (otherIndex >= 0) tile.classList.add('theirs');
    tile.disabled = !choosing;
    if (state.phase === 'choose') tile.setAttribute('aria-pressed', String(selected));
    else tile.removeAttribute('aria-pressed');
    const owner = ownIndex >= 0 && otherIndex >= 0 ? ', 두 사람 모두 선택' :
      ownIndex >= 0 ? ', 내 카드' : otherIndex >= 0 ? ', 상대 카드' : '';
    const decisiveLabel = decision ? `, ${slot} 칸, 승부를 가른 카드` : '';
    tile.setAttribute('aria-label', card ? `${cardLabel(card)}${owner}${decisiveLabel}` : `${slot} 칸`);
    if (card) {
      tile.replaceChildren(cardArt(card, false));
    } else if (tile.textContent !== slot || !tile.firstElementChild) {
      const label = document.createElement('span');
      label.className = 'tile-letter';
      label.textContent = slot;
      tile.replaceChildren(label);
    }
  }
  const me = state.players[state.you];
  get('board-status').textContent = state.phase === 'choose'
    ? me.locked ? '카드 확정 완료' : `${selection.length} / 2장 선택`
    : state.phase === 'result' ? '선택한 카드 공개'
      : state.phase === 'cover' || state.phase === 'memorize' && !memoryCards ? '암기 종료' : '4 × 4';
}

function renderControls() {
  const me = state.players[state.you];
  const other = state.players[1 - state.you];
  const choosing = state.phase === 'choose';
  get('my-status').textContent = me.locked ? '확정 완료' : choosing ? `${selection.length}/2 선택` : '준비 완료';
  get('other-status').textContent = !other.online ? '재연결 대기 중' : other.locked ? '확정 완료' : choosing ? '선택 중' : '준비 완료';
  const opponentLocked = choosing && other.online && other.locked;
  get('opponent-seat').toggleAttribute('data-locked', opponentLocked);
  get('opponent-icon').textContent = opponentLocked ? '✓' : '♥';
  get('lock-hand').hidden = !choosing;
  get('lock-hand').disabled = !canChoose() || selection.length !== 2;
  get('lock-hand').textContent = me.locked ? '상대의 확정을 기다리는 중' : '카드 확정';
  get('rematch').disabled = !socket.connected;
  get('rematch').textContent = me.rematch ? '재경기 요청 취소' : other.rematch ? '재경기 수락' : '재경기 요청';
  get('rematch-status').textContent = !other.online ? '상대의 재연결을 기다리는 중이에요.' :
    me.rematch ? '상대의 동의를 기다리는 중이에요.' :
    other.rematch ? '상대가 재경기를 요청했어요.' : '두 사람이 모두 동의하면 시작해요.';
}

function buildResults() {
  const { result, shared, you } = state;
  const hands = [you, 1 - you].map((index, order) => {
    const hand = result.hands[index];
    const [rank, best, next] = hand.value;
    const royal = rank === 8 && best === 14;
    const madeRanks = rank === 2 || rank === 6 ? [best, next] :
      [0, 1, 3, 7].includes(rank) ? [best] : null;
    const section = document.createElement('div');
    section.className = 'hand-result';
    section.dataset.outcome = result.winner === null ? 'draw' : result.winner === index ? 'win' : 'loss';
    section.dataset.rank = handStyles[royal ? 9 : rank];
    const summary = document.createElement('div');
    summary.className = 'hand-summary';
    const title = document.createElement('h3');
    title.textContent = order === 0 ? '나의 패' : '상대의 패';
    const name = document.createElement('p');
    name.className = 'hand-name';
    name.textContent = hand.name;
    const badge = document.createElement('span');
    badge.className = 'hand-outcome';
    badge.textContent = outcomes[section.dataset.outcome];
    summary.append(title, badge);
    const cards = document.createElement('div');
    cards.className = 'result-cards';
    const allCards = [...shared, ...hand.cards];
    const ranked = allCards.filter(card => !madeRanks || madeRanks.includes(card.rank))
      .sort((a, b) => {
        const lowAce = (rank === 4 || rank === 8) && best === 5;
        const order = card => lowAce && card.rank === 14 ? 1 : card.rank;
        return order(a) - order(b);
      });
    allCards.forEach((card, i) => {
      const decision = decisionFor(card, [index]);
      const item = smallCard(card, Boolean(decision));
      item.style.setProperty('--deal-index', i);
      if (decision) {
        const isShared = i < shared.length;
        const slot = hand.pick[i - shared.length];
        item.classList.add('deciding-card');
        item.dataset.decision = decision;
        item.dataset.label = cardLabel(card);
        item.dataset.location = isShared ? `공용 카드 ${i + 1}번` : `카드판 ${slots[slot]} 칸`;
        if (isShared) item.dataset.sharedIndex = i;
        else item.dataset.boardIndex = slot;
        item.addEventListener('click', event => locateResultCard(item, event.detail === 0));
      }
      const position = ranked.indexOf(card);
      if (position !== -1) {
        item.classList.add('rank-card');
        item.style.setProperty('--rank-index', position);
      }
      cards.append(item);
    });
    section.append(summary, cards, name);
    return section;
  });
  get('result-hands').replaceChildren(...hands);
}

function verdictReason({ winner, hands, tieBreak }, you) {
  if (winner === null) return '족보와 카드 숫자가 모두 같아서 무승부예요.';
  const loser = 1 - winner;
  if (!tieBreak) {
    const [winningSide, losingSide] = winner === you ? ['내', '상대의'] : ['상대의', '내'];
    return `${winningSide} ${hands[winner].name}가 ${losingSide} ${hands[loser].name}보다 높아서 이겼어요.`;
  }
  const subject = winner === you ? '내가' : '상대가';
  const [higher, lower] = [tieBreak.ranks[winner], tieBreak.ranks[loser]];
  if (lower === null) return `${subject} 추가 키커 ${rankLabel(higher)}로 이겼어요.`;
  return `${subject} 더 높은 ${tieBreak.field}로 이겼어요 (${rankLabel(higher)} 대 ${rankLabel(lower)}).`;
}

function renderResults(stage) {
  const results = get('results');
  const key = `${state.code}:${state.round}`;
  if (results.dataset.round !== key) {
    clearCardNavigation();
    buildResults();
    results.dataset.round = key;
  }
  results.dataset.stage = stage;
  const verdict = stage === 'verdict';
  results.toggleAttribute('data-tiebreak', (verdict || stage === 'spotlight') && Boolean(state.result.tieBreak));
  for (const name of results.querySelectorAll('.hand-name')) name.hidden = stage === 'cards';
  for (const badge of results.querySelectorAll('.hand-outcome')) badge.hidden = !verdict;
  for (const card of results.querySelectorAll('.deciding-card')) {
    card.disabled = !verdict;
    card.setAttribute('aria-label', verdict
      ? `${card.dataset.label}, 승부를 가른 카드. ${card.dataset.location}으로 이동` : card.dataset.label);
  }
  get('result-reason').hidden = !verdict;
  const reason = get('reason-text');
  const explanation = verdict ? verdictReason(state.result, state.you) : '';
  if (reason.textContent !== explanation) reason.textContent = explanation;
  get('decision-location-help').hidden = !verdict || !state.result.tieBreak;
  get('result-actions').hidden = opponentLeft || !verdict;
}

function renderSharedCards(showDecision) {
  const shared = get('shared-cards');
  const cards = state.shared;
  const key = cards ? `${state.code}:${state.round}` : '';
  if (shared.dataset.cards !== key) {
    shared.replaceChildren(...(cards ?? [null, null, null]).map(card => smallCard(card)));
    shared.dataset.cards = key;
  }
  if (cards) {
    cards.forEach((card, index) => {
      const element = shared.children[index];
      const decision = showDecision ? decisionFor(card, [0, 1]) : '';
      element.dataset.decision = decision;
      element.firstElementChild.setAttribute('aria-label', decision
        ? `${cardLabel(card)}, 승부를 가른 카드` : cardLabel(card));
    });
  }
  get('shared-help').textContent = cards ? '' : '20초 암기가 끝나면 공개돼요.';
}

function renderTime() {
  const remaining = Math.max(0, deadline - performance.now());
  const left = Math.ceil(remaining / 1000);
  if (state.phase === 'countdown') {
    const callout = get('countdown-callout');
    const value = left ? String(left) : '';
    if (callout.textContent !== value) {
      if (left && (!callout.textContent || left < Number(callout.textContent))) {
        gameSound.play('countdown', 1.2 - (left - 1) * 0.12);
      }
      const digit = document.createElement('strong');
      digit.textContent = value;
      callout.replaceChildren(digit);
    }
  }
  get('time-left').textContent = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
  get('clock').classList.toggle('urgent', left <= 5);
  get('clock-meter').style.transform = `scaleX(${Math.min(1, remaining / state.duration)})`;
  if (left === 0) {
    clearInterval(clockTimer);
    if (state.phase === 'memorize' || state.phase === 'choose') renderBoard();
    if (state.phase === 'choose') renderControls();
  }
}

function renderVerdictCards(dialog) {
  const comparison = get('verdict-cards');
  const hasTieBreak = Boolean(state.result.tieBreak);
  comparison.hidden = !hasTieBreak;
  get('verdict-card-help').hidden = !hasTieBreak;
  comparison.replaceChildren();
  if (!hasTieBreak) return;

  for (const [side, hand] of Array.from(get('result-hands').children).entries()) {
    const group = document.createElement('div');
    group.className = 'verdict-card-side';
    const name = document.createElement('strong');
    name.textContent = side === 0 ? '나의 패' : '상대의 패';
    const row = document.createElement('div');
    row.className = 'verdict-card-row';
    for (const source of hand.querySelectorAll('.deciding-card')) {
      const item = source.cloneNode(true);
      item.addEventListener('click', event => {
        dialog.close('locate-card');
        locateResultCard(source, event.detail === 0, item);
      });
      row.append(item);
    }
    if (!row.firstChild) row.textContent = '해당 카드 없음';
    group.append(name, row);
    comparison.append(group);
  }
}

function showVerdict() {
  if (!state?.result || get('match').dataset.stage !== 'verdict') return;
  const dialog = get('verdict-dialog');
  const key = `${state.code}:${state.round}`;
  if (dialog.dataset.round === key) return;
  if (dialog.open) dialog.close();
  if (document.querySelector('dialog[open]')) return;

  const { winner } = state.result;
  const outcome = winner === null ? 'draw' : winner === state.you ? 'win' : 'loss';
  dialog.dataset.round = key;
  dialog.dataset.outcome = outcome;
  dialog.removeAttribute('data-instant');
  dialog.returnValue = '';
  get('verdict-title').textContent = outcomes[outcome];
  get('verdict-message').textContent = verdictReason(state.result, state.you);
  renderVerdictCards(dialog);
  dialog.showModal();
  gameSound.play(outcome);
}

function render() {
  setConnection();
  clearInterval(clockTimer);
  clearTimeout(showdownTimer);
  if (state?.phase !== 'result') {
    clearCardNavigation();
    const dialog = get('verdict-dialog');
    if (dialog.open) dialog.close();
    if (!state) delete dialog.dataset.round;
  }
  get('lobby').hidden = Boolean(state);
  get('room').hidden = !state;
  const phase = state?.phase;
  get('room').toggleAttribute('data-playing',
    !opponentLeft && ['countdown', 'memorize', 'cover', 'choose'].includes(phase));
  if (!state) return;
  get('room').dataset.phase = state.phase;
  const ended = opponentLeft && state.phase !== 'result';
  const waiting = !ended && state.phase === 'waiting';
  get('opponent-left-notice').hidden = !opponentLeft;
  get('ended').hidden = !ended;
  get('waiting').hidden = !waiting;
  get('match').hidden = waiting || ended;
  get('active-code').textContent = get('waiting-code').textContent = state.code;
  if (ended) return;
  if (waiting) {
    get('waiting').querySelector('h1').textContent = state.players.length === 1 ? '상대를 기다리는 중' : '상대와 다시 연결하는 중';
    return;
  }
  get('round-label').textContent = `${state.round}번째 경기`;
  const over = state.phase === 'result';
  const elapsed = performance.now() - showdownStarted;
  const step = over && !reducedMotion.matches ? showdownSteps.find(({ end }) => elapsed < end) : null;
  const stage = step?.stage ?? (over ? 'verdict' : '');
  get('match').dataset.stage = stage;
  if (step) showdownTimer = setTimeout(render, Math.max(0, step.end - elapsed));
  let copy;
  if (!over) copy = phases[state.phase];
  else if (stage === 'cards') copy = ['카드 공개', '두 사람이 제출한 카드와 공용 카드가 공개돼요.'];
  else if (stage === 'hands') copy = ['족보 비교', '두 사람의 최종 족보를 비교해요.'];
  else if (stage === 'spotlight') copy = ['판정 중'];
  else copy = ['경기 결과', state.result.timeout ? '시간 종료까지 고른 카드로 판정했어요.' : ''];
  const [title, help = '', clockLabel = ''] = copy;
  if (get('phase-title').textContent !== title) get('phase-title').textContent = title;
  get('phase-help').textContent = help;
  get('clock-label').textContent = clockLabel;
  get('clock').hidden = !clockLabel;
  const callout = get('countdown-callout');
  callout.hidden = phase !== 'countdown';
  if (callout.hidden && callout.textContent) callout.replaceChildren();
  if (clockLabel) {
    renderTime();
    if (performance.now() < deadline) clockTimer = setInterval(renderTime, 100);
  }
  renderSharedCards(stage === 'verdict');
  get('play-panel').hidden = over;
  get('results').hidden = !over;
  get('match-layout').hidden = over && stage !== 'verdict';
  if (over) renderResults(stage);
  if (!get('match-layout').hidden) renderBoard(stage === 'verdict');
  renderControls();
  if (stage === 'verdict') showVerdict();
}

socket.on('connect', () => {
  if (invitation !== null && !roomCodePattern.test(invitation)) {
    clearInvitation();
    showLobbyNotice('올바른 초대 링크인지 확인해 주세요.');
  }
  recover = Boolean(roomSession && (invitation === null || roomSession.code === invitation));
  pendingRoomAction = recover;
  setConnection();
  if (recover) socket.emit('room:resume', roomSession);
  else if (invitation) joinInvitation();
  else render();
});
socket.on('disconnect', () => {
  pendingRoomAction = false;
  pendingLock = false;
  if (!opponentLeft) (state ? showRoomNotice : showLobbyNotice)('연결이 끊겼어요. 다시 연결하는 중이에요.');
  render();
});
socket.on('room:session', session => {
  saveSession(session);
  clearInvitation();
});
socket.on('room:state', next => {
  const enteringPhase = next.code !== state?.code || next.round !== state?.round || next.phase !== state?.phase;
  if (recover || enteringPhase || next.players[next.you].locked) {
    selection = next.selection;
  }
  recover = false;
  pendingRoomAction = false;
  pendingLock = false;
  deadline = next.deadline === null ? null : performance.now() + Math.max(0, next.deadline - next.now);
  if (next.result && (!state?.result || next.round !== state.round || next.code !== state.code)) {
    showdownStarted = performance.now() - Math.max(0, next.now - (next.result.revealedAt ?? next.now));
  }
  state = next;
  showLobbyNotice();
  showRoomNotice();
  render();
  const cue = { cover: 'close', choose: 'reveal' }[next.phase];
  if (cue && enteringPhase && next.now <= next.deadline - next.duration + 800) gameSound.play(cue);
});
socket.on('room:error', message => {
  clearInvitation();
  pendingRoomAction = false;
  setConnection();
  showLobbyNotice(message);
});
function returnToLobby(message = '') {
  state = null;
  opponentLeft = false;
  pendingRoomAction = pendingLock = recover = false;
  saveSession(null);
  get('invite-link').hidden = true;
  render();
  if (invitation) {
    joinInvitation();
    return;
  }
  showLobbyNotice(message);
  get('create-room').focus();
}

socket.on('room:closed', ({ message, reason }) => {
  if (reason !== 'opponent_left' || !state) {
    returnToLobby(message);
    return;
  }
  opponentLeft = true;
  saveSession(null);
  showRoomNotice();
  if (get('rules').open) get('rules').close();
  if (get('verdict-dialog').open) get('verdict-dialog').close();
  const dialog = get('opponent-left');
  dialog.returnValue = '';
  if (!dialog.open) dialog.showModal();
  render();
});

function lobbyAction(event, code) {
  if (!socket.connected || pendingRoomAction) return;
  pendingRoomAction = true;
  setConnection();
  showLobbyNotice();
  socket.emit(event, code);
}

function joinInvitation() {
  lobbyAction('room:join', invitation);
  showLobbyNotice('초대받은 방에 입장하는 중이에요.');
}

get('create-room').addEventListener('click', () => lobbyAction('room:create'));
get('show-join').addEventListener('click', () => {
  get('join-form').hidden = !get('join-form').hidden;
  get('show-join').setAttribute('aria-expanded', String(!get('join-form').hidden));
  if (!get('join-form').hidden) get('room-code').focus();
});
get('join-form').addEventListener('submit', event => {
  event.preventDefault();
  const code = get('room-code').value.trim().toUpperCase();
  if (!roomCodePattern.test(code)) return showLobbyNotice('방 코드는 영문과 숫자 6자리예요.');
  lobbyAction('room:join', code);
});
get('leave-room').addEventListener('click', () => {
  if (opponentLeft) returnToLobby();
  else if (socket.connected) socket.emit('room:leave');
});
get('opponent-left').addEventListener('close', event => {
  if (event.currentTarget.returnValue === 'leave') returnToLobby();
  else showVerdict();
});
get('copy-code').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.code);
    showRoomNotice('방 코드를 복사했어요.', true);
  } catch {
    showRoomNotice('화면의 방 코드를 직접 복사해 주세요.');
  }
});
get('copy-invite').addEventListener('click', async () => {
  if (state?.phase !== 'waiting') return;
  const { code } = state;
  const link = new URL('/', window.location.origin);
  link.searchParams.set('room', code);
  const fallback = get('invite-link');
  try {
    await navigator.clipboard.writeText(link.href);
    if (state?.code !== code || state.phase !== 'waiting') return;
    fallback.hidden = true;
    showRoomNotice('초대 링크를 복사했어요.', true);
  } catch {
    if (state?.code !== code || state.phase !== 'waiting') return;
    fallback.value = link.href;
    fallback.hidden = false;
    fallback.select();
    showRoomNotice('선택된 초대 링크를 복사해 주세요.');
  }
});
get('lock-hand').addEventListener('click', () => {
  if (!canChoose() || selection.length !== 2) return;
  pendingLock = true;
  renderBoard();
  renderControls();
  socket.timeout(4_000).emit('hand:lock', { round: state.round, pick: selection }, (error, reply) => {
    if (!error && !reply?.error) return;
    pendingLock = false;
    showRoomNotice(reply?.error ?? '카드 확정 응답이 지연되고 있어요.');
    if (state?.phase === 'choose') {
      renderBoard();
      renderControls();
    }
  });
});
get('rematch').addEventListener('click', () => {
  if (opponentLeft || !socket.connected || state?.phase !== 'result') return;
  socket.emit('match:rematch', { round: state.round, agree: !state.players[state.you].rematch });
});
get('return-to-result').addEventListener('click', () => {
  const source = resultCardReturn;
  clearCardNavigation();
  if (!source?.isConnected || get('match').dataset.stage !== 'verdict') return;
  const dialog = source.closest('#verdict-dialog');
  if (dialog) {
    if (document.querySelector('dialog[open]')) return;
    dialog.setAttribute('data-instant', '');
    dialog.returnValue = '';
    dialog.showModal();
  }
  source.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
  source.focus({ preventScroll: true });
  highlightCard(source);
});
get('show-rules').addEventListener('click', () => get('rules').showModal());
get('rules').addEventListener('close', showVerdict);
get('verdict-dialog').addEventListener('close', ({ currentTarget }) => {
  if (currentTarget.returnValue === 'locate-card') return;
  if (!document.querySelector('dialog[open]') && state?.phase === 'result') get('results').focus();
});
reducedMotion.addEventListener('change', render);

setConnection();
