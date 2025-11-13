type Mark = 'X' | 'O';
type Board = (Mark | null)[];
type Winner = Mark | 'draw' | null;

interface GameState {
  board: Board;
  currentTurn: Mark;
  winner: Winner;
  players: { [userId: string]: nkruntime.Presence };
  playerMarks: { [userId: string]: Mark };
  gameStarted: boolean;
  waitingToStart: boolean;
}

interface MoveMessage {
  position: number;
}

enum OpCode {
  MOVE = 1,
  UPDATE = 2,
  GAME_START = 3,
  GAME_END = 4,
  ERROR = 5,
}

const moduleName = 'tic-tac-toe';

const matchInit: nkruntime.MatchInitFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  params: { [key: string]: string },
) {
  const state: GameState = {
    board: [null, null, null, null, null, null, null, null, null],
    currentTurn: 'X',
    winner: null,
    players: {},
    playerMarks: {},
    gameStarted: false,
    waitingToStart: false,
  };

  return {
    state,
    tickRate: 10,
    label: moduleName,
  };
};

const matchJoinAttempt: nkruntime.MatchJoinAttemptFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  presence: nkruntime.Presence,
  metadata: { [key: string]: any },
) {
  const playerCount = Object.keys(state.players).length;

  if (playerCount >= 2) {
    logger.warn('Match is full');
    return {
      state: state,
      accept: false,
      rejectMessage: 'Match is full',
    };
  }

  if (state.gameStarted) {
    logger.warn('Game already started');
    return {
      state: state,
      accept: false,
      rejectMessage: 'Game already started',
    };
  }

  logger.info('Player can join');
  return {
    state: state,
    accept: true,
  };
};

const matchJoin: nkruntime.MatchJoinFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  presences: nkruntime.Presence[],
) {
  for (const presence of presences) {
    state.players[presence.userId] = presence;

    const playerCount = Object.keys(state.players).length;

    if (playerCount === 1) {
      state.playerMarks[presence.userId] = 'X';
      logger.info('Player assigned mark: X');
    } else if (playerCount === 2) {
      state.playerMarks[presence.userId] = 'O';
      logger.info('Player assigned mark: O');
    }
  }

  if (Object.keys(state.players).length === 2) {
    state.waitingToStart = true;
    logger.info('Two players joined, waitingToStart = true');
  } else {
    logger.info('Waiting for second player (%d/2)', Object.keys(state.players).length);
  }

  return { state };
};

const matchLeave: nkruntime.MatchLeaveFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  presences: nkruntime.Presence[],
) {
  for (const presence of presences) {
    logger.info('Player left: %s', presence.username);

    delete state.players[presence.userId];
    delete state.playerMarks[presence.userId];
  }

  const remainingPlayers = Object.keys(state.players);

  if (remainingPlayers.length === 1 && state.winner === null) {
    const winnerId = remainingPlayers[0];
    state.winner = state.playerMarks[winnerId];

    logger.info('Player %s won (opponent left)', state.players[winnerId].username);

    const endMessage = {
      board: state.board,
      winner: state.winner,
    };

    dispatcher.broadcastMessage(OpCode.GAME_END, JSON.stringify(endMessage));
  }

  if (remainingPlayers.length === 0) {
    logger.info('All players left, closing match');
    return null;
  }

  return { state };
};

function checkWinner(board: Board): Winner {
  const winningLines = [
    [0, 1, 2],
    [3, 4, 5],
    [6, 7, 8],
    [0, 3, 6],
    [1, 4, 7],
    [2, 5, 8],
    [0, 4, 8],
    [2, 4, 6],
  ];

  for (const line of winningLines) {
    const [a, b, c] = line;

    if (board[a] !== null && board[a] === board[b] && board[a] === board[c]) {
      return board[a];
    }
  }

  const isFull = board.every((cell) => cell !== null);
  if (isFull) {
    return 'draw';
  }

  return null;
}

const matchLoop: nkruntime.MatchLoopFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  messages: nkruntime.MatchMessage[],
) {
  if (state.waitingToStart) {
    state.waitingToStart = false;
    state.gameStarted = true;

    if (!state.currentTurn) {
      state.currentTurn = 'X';
    }

    const startMessage = {
      board: state.board,
      playermarks: state.playerMarks,
      currentturn: state.currentTurn,
    };

    dispatcher.broadcastMessage(OpCode.GAME_START, JSON.stringify(startMessage));
  }

  for (const message of messages) {
    if (message.opCode !== OpCode.MOVE) {
      continue;
    }

    const playerId = message.sender.userId;
    const playerMark = state.playerMarks[playerId];

    if (!playerMark) {
      logger.warn('Player not in this match');
      continue;
    }

    if (!state.gameStarted) {
      logger.warn('Game not started yet');
      continue;
    }

    if (playerMark !== state.currentTurn) {
      logger.warn('Not player turn. Current turn: %s', state.currentTurn);
      dispatcher.broadcastMessage(OpCode.ERROR, JSON.stringify({ error: 'Not your turn' }), [
        message.sender,
      ]);
      continue;
    }

    if (state.winner !== null) {
      logger.warn('Game already ended');
      continue;
    }

    let moveData: MoveMessage;
    try {
      let messageText: string;

      if (typeof message.data === 'string') {
        messageText = message.data;
      } else {
        messageText = nk.binaryToString(message.data);
      }

      if (!messageText || messageText === '{}' || messageText === '') {
        logger.error('Empty message data received');
        continue;
      }

      moveData = JSON.parse(messageText);
      logger.info('Move data parsed successfully: position=%d', moveData.position);
    } catch (error) {
      logger.error('Cannot parse move data: %v', error);
      continue;
    }

    const position = moveData.position;

    if (position < 0 || position > 8) {
      logger.warn('Invalid position: %d', position);
      continue;
    }

    if (state.board[position] !== null) {
      logger.warn('Cell %d already occupied', position);
      dispatcher.broadcastMessage(
        OpCode.ERROR,
        JSON.stringify({ error: 'Cell already occupied' }),
        [message.sender],
      );
      continue;
    }

    logger.info('Move accepted: position %d = %s', position, playerMark);

    state.board[position] = playerMark;

    const winner = checkWinner(state.board);

    if (winner) {
      state.winner = winner;
      state.gameStarted = false;

      if (winner === 'draw') {
        logger.info('Draw');
      } else {
        logger.info('Winner: %s', winner);
      }

      const endMessage = {
        board: state.board,
        winner: state.winner,
      };

      logger.info('Broadcasting GAME_END');
      dispatcher.broadcastMessage(OpCode.GAME_END, JSON.stringify(endMessage));
    } else {
      state.currentTurn = state.currentTurn === 'X' ? 'O' : 'X';

      logger.info('Next turn: %s', state.currentTurn);

      const updateMessage = {
        board: state.board,
        currentturn: state.currentTurn,
        lastmove: {
          player: playerId,
          position: position,
        },
      };

      dispatcher.broadcastMessage(OpCode.UPDATE, JSON.stringify(updateMessage));
    }
  }

  return { state };
};

const matchTerminate: nkruntime.MatchTerminateFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  graceSeconds: number,
) {
  logger.info('Match terminated');
  return { state };
};

const matchSignal: nkruntime.MatchSignalFunction<GameState> = function (
  ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  dispatcher: nkruntime.MatchDispatcher,
  tick: number,
  state: GameState,
  data: string,
) {
  return { state };
};
