import { maskWord } from './text.js';

/**
 * Single choke point for secret filtering and role-specific state snapshots.
 * Never serialize raw Room or Round objects directly elsewhere.
 *
 * @param {import('./game.js').Room} room
 * @param {'host'|'player'|'drawer'|'wall'} role
 * @param {string|null} [playerId]
 */
export function viewFor(room, role, playerId = null) {
  const orderedPlayers = room.getOrderedPlayers();
  const round = room.round;

  const isDrawer = Boolean(
    round &&
      (role === 'drawer' || (role === 'player' && playerId && round.drawerId === playerId)),
  );

  // Secret word is ONLY included for:
  //   - the current round's drawer
  //   - the authenticated host
  //   - any role ONLY when phase === 'revealed'
  const canSeeWord = Boolean(
    round && (role === 'host' || isDrawer || room.phase === 'revealed'),
  );

  const players = orderedPlayers.map((p) => ({
    id: p.id,
    name: p.name,
    connected: p.connected,
    score: p.score,
    wordsGuessed: p.wordsGuessed,
    solved: Boolean(round && round.solved.has(p.id)),
  }));

  const serverNow = room.clock.now();
  let roundView = null;
  if (round && (room.phase === 'live' || room.phase === 'ended' || room.phase === 'revealed')) {
    const drawer = room.players.get(round.drawerId);
    const remainingMs = room.phase === 'live' ? Math.max(0, round.endsAt - serverNow) : 0;
    roundView = {
      drawerId: round.drawerId,
      drawerName: drawer ? drawer.name : '',
      mask: maskWord(round.word, round.revealedIdx),
      endsAt: round.endsAt,
      nextAt: round.nextAt || null,
      serverNow,
      remainingMs,
      strokes: round.strokes.map((s) => ({
        id: s.id,
        tool: s.tool,
        color: s.color,
        size: s.size,
        points: s.points.map(([x, y]) => [x, y]),
      })),
      solvedIds: Array.from(round.solved.keys()),
    };
    if (canSeeWord) {
      roundView.word = round.word;
    }
  }

  const snapshot = {
    roomId: room.id,
    name: room.name,
    phase: room.phase,
    autoAdvance: Boolean(room.autoAdvance),
    leaderId: room.leaderId || null,
    totalRounds: room.totalRounds,
    roundNumber: round ? round.number : room.phase === 'final' ? room.totalRounds : 0,
    players,
    round: roundView,
  };

  if (round && (room.phase === 'ended' || room.phase === 'revealed')) {
    const drawer = room.players.get(round.drawerId);
    const solvers = [];
    for (const [pid, info] of round.solved.entries()) {
      const p = room.players.get(pid);
      solvers.push({
        name: p ? p.name : 'Unknown',
        points: info.points,
      });
    }
    const summary = {
      solvers,
      drawerName: drawer ? drawer.name : '',
      drawerBonus: round.drawerBonus,
    };
    if (canSeeWord) {
      summary.word = round.word;
    }
    snapshot.summary = summary;
  }

  if (room.phase === 'final') {
    snapshot.leaderboard = room.getLeaderboard();
  }

  if ((role === 'player' || role === 'drawer') && playerId) {
    snapshot.you = {
      id: playerId,
      isDrawer,
      isLeader: Boolean(room.leaderId && room.leaderId === playerId),
      solved: Boolean(round && round.solved.has(playerId)),
    };
  }

  return snapshot;
}
