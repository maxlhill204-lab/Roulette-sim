"use client";

import {
  CircleDollarSign,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type Outcome = "RED" | "BLACK" | "ZERO";
type SpinStatus = "Win" | "Loss";
type SystemStatus = "alive" | "bankrupt" | "cashed_out";
type BaseBetMode = "locked" | "auto";
type ManualBetType = "RED" | "BLACK" | "ODD" | "EVEN" | "NUMBER";

type HistoryEntry = {
  spin: number;
  number: number;
  result: Outcome;
  bet: number;
  betLabel: string;
  mode: "auto" | "manual";
  status: SpinStatus;
  bankrollBefore: number;
  bankroll: number;
  baseBet: number;
};

type ChartPoint = {
  spin: number;
  bankroll: number;
  bet: number;
  streak: number;
};

type LevelEvent = {
  spin: number;
  from: number;
  to: number;
  bankroll: number;
  required: number;
};

type HighScore = {
  bankroll: number;
  profit: number;
  spins: number;
  cashedOutAt: string;
};

type SimulationState = {
  initialBankroll: number;
  bankroll: number;
  currentBaseBet: number;
  currentBet: number;
  amountDown: number;
  totalSpins: number;
  wins: number;
  losses: number;
  zeros: number;
  currentLosingStreak: number;
  longestLosingStreak: number;
  biggestBankroll: number;
  lowestBankroll: number;
  status: SystemStatus;
  lastSpin: HistoryEntry | null;
  history: HistoryEntry[];
  chart: ChartPoint[];
  levelEvents: LevelEvent[];
};

const BASE_LEVELS = [10, 100, 500] as const;
const QUICK_BASE_BETS = [1, 5, 10, 100, 500] as const;
const RED_NUMBERS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);
const BLACK_NUMBERS = new Set([
  2, 4, 6, 8, 10, 11, 13, 15, 17, 20, 22, 24, 26, 28, 29, 31, 33, 35,
]);
const EUROPEAN_WHEEL_ORDER = [
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5,
  24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
];

const CHART_LIMIT = 2400;

function formatMoney(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatSignedMoney(value: number) {
  const prefix = value > 0 ? "+" : "";

  return `${prefix}${formatMoney(value)}`;
}

function getPlaybackSettings(speed: number) {
  if (speed <= 10) {
    return {
      batchSize: 1,
      delayMs: 1700 - speed * 150,
      label: `1 spin every ${((1700 - speed * 150) / 1000).toFixed(1)}s`,
    };
  }

  const speedRatio = (speed - 10) / 90;
  const batchSize = Math.max(2, Math.round(2 + speedRatio * speedRatio * 998));

  return {
    batchSize,
    delayMs: 75,
    label: `${batchSize.toLocaleString()} spins/tick`,
  };
}

function requiredBankroll(baseBet: number) {
  return baseBet * 243;
}

function getOutcome(number: number): Outcome {
  if (number === 0) {
    return "ZERO";
  }

  if (RED_NUMBERS.has(number)) {
    return "RED";
  }

  if (BLACK_NUMBERS.has(number)) {
    return "BLACK";
  }

  return "ZERO";
}

function getManualBetLabel(type: ManualBetType, number: number) {
  return type === "NUMBER" ? `Number ${number}` : type;
}

function settleManualBet(
  roll: number,
  type: ManualBetType,
  selectedNumber: number,
) {
  if (type === "NUMBER") {
    return {
      label: getManualBetLabel(type, selectedNumber),
      multiplier: 35,
      won: roll === selectedNumber,
    };
  }

  if (type === "RED" || type === "BLACK") {
    return {
      label: type,
      multiplier: 1,
      won: getOutcome(roll) === type,
    };
  }

  return {
    label: type,
    multiplier: 1,
    won: roll !== 0 && (type === "ODD" ? roll % 2 === 1 : roll % 2 === 0),
  };
}

function getEligibleBaseBet(bankroll: number, currentBaseBet: number) {
  return BASE_LEVELS.reduce((eligible, level) => {
    if (level > eligible && bankroll >= requiredBankroll(level)) {
      return level;
    }

    return eligible;
  }, currentBaseBet);
}

function getFailureRisk(state: SimulationState) {
  if (state.status !== "alive" || state.currentBet > state.bankroll) {
    return {
      additionalLosses: 0,
      failingStreak: state.currentLosingStreak,
      nextUnaffordableBet: state.currentBet,
    };
  }

  let bankroll = state.bankroll;
  let amountDown = state.amountDown;
  let currentBet = state.currentBet;
  let failingStreak = state.currentLosingStreak;
  let additionalLosses = 0;

  while (currentBet <= bankroll && additionalLosses < 100) {
    bankroll -= currentBet;
    amountDown += currentBet;
    failingStreak += 1;
    additionalLosses += 1;
    currentBet = amountDown * 2;
  }

  return {
    additionalLosses,
    failingStreak,
    nextUnaffordableBet: currentBet,
  };
}

function createInitialState(
  bankroll: number,
  baseBet: number,
  baseBetMode: BaseBetMode,
): SimulationState {
  const cleanBankroll = Math.max(0, Math.floor(bankroll));
  const cleanBaseBet = Math.max(1, Math.floor(baseBet));
  const activeBaseBet =
    baseBetMode === "auto"
      ? getEligibleBaseBet(cleanBankroll, cleanBaseBet)
      : cleanBaseBet;
  const startingStatus = cleanBankroll >= activeBaseBet ? "alive" : "bankrupt";
  const startingLevelEvents =
    activeBaseBet > cleanBaseBet
      ? [
          {
            spin: 0,
            from: cleanBaseBet,
            to: activeBaseBet,
            bankroll: cleanBankroll,
            required: requiredBankroll(activeBaseBet),
          },
        ]
      : [];

  return {
    initialBankroll: cleanBankroll,
    bankroll: cleanBankroll,
    currentBaseBet: activeBaseBet,
    currentBet: activeBaseBet,
    amountDown: 0,
    totalSpins: 0,
    wins: 0,
    losses: 0,
    zeros: 0,
    currentLosingStreak: 0,
    longestLosingStreak: 0,
    biggestBankroll: cleanBankroll,
    lowestBankroll: cleanBankroll,
    status: startingStatus,
    lastSpin: null,
    history: [],
    chart: [
      {
        spin: 0,
        bankroll: cleanBankroll,
        bet: activeBaseBet,
        streak: 0,
      },
    ],
    levelEvents: startingLevelEvents,
  };
}

function compactChart(points: ChartPoint[]) {
  if (points.length <= CHART_LIMIT) {
    return points;
  }

  const compacted = points.filter((_, index) => index % 2 === 0);
  const lastPoint = points[points.length - 1];

  if (compacted[compacted.length - 1]?.spin !== lastPoint.spin) {
    compacted.push(lastPoint);
  }

  return compacted;
}

function appendSettledSpin(
  state: SimulationState,
  entry: HistoryEntry,
  bankroll: number,
  betPlaced: number,
  won: boolean,
  result: Outcome,
  currentLosingStreak: number,
  status: SystemStatus,
  overrides: Partial<SimulationState> = {},
): SimulationState {
  return {
    ...state,
    ...overrides,
    bankroll,
    totalSpins: entry.spin,
    wins: state.wins + (won ? 1 : 0),
    losses: state.losses + (won ? 0 : 1),
    zeros: state.zeros + (result === "ZERO" ? 1 : 0),
    currentLosingStreak,
    longestLosingStreak: Math.max(
      state.longestLosingStreak,
      currentLosingStreak,
    ),
    biggestBankroll: Math.max(state.biggestBankroll, bankroll),
    lowestBankroll: Math.min(state.lowestBankroll, bankroll),
    status,
    lastSpin: entry,
    history: [entry, ...state.history].slice(0, 50),
    chart: compactChart([
      ...state.chart,
      {
        spin: entry.spin,
        bankroll,
        bet: betPlaced,
        streak: currentLosingStreak,
      },
    ]),
  };
}

function stepSimulation(
  state: SimulationState,
  baseBetMode: BaseBetMode,
): SimulationState {
  if (state.status !== "alive") {
    return state;
  }

  if (state.currentBet > state.bankroll) {
    return { ...state, status: "bankrupt" };
  }

  const number = Math.floor(Math.random() * 37);
  const result = getOutcome(number);
  const betPlaced = state.currentBet;
  const won = result === "RED";
  const spinNumber = state.totalSpins + 1;
  const bankrollBefore = state.bankroll;
  let bankroll = state.bankroll;
  let currentBaseBet = state.currentBaseBet;
  let currentBet = state.currentBet;
  let amountDown = state.amountDown;
  let currentLosingStreak = state.currentLosingStreak;
  let status: SystemStatus = "alive";
  let levelEvents = state.levelEvents;

  if (won) {
    bankroll += betPlaced;
    amountDown = 0;
    currentLosingStreak = 0;
    currentBet = currentBaseBet;

    const scaledBaseBet =
      baseBetMode === "auto"
        ? getEligibleBaseBet(bankroll, currentBaseBet)
        : currentBaseBet;

    if (scaledBaseBet > currentBaseBet) {
      levelEvents = [
        {
          spin: spinNumber,
          from: currentBaseBet,
          to: scaledBaseBet,
          bankroll,
          required: requiredBankroll(scaledBaseBet),
        },
        ...state.levelEvents,
      ].slice(0, 8);
      currentBaseBet = scaledBaseBet;
      currentBet = scaledBaseBet;
    }
  } else {
    bankroll -= betPlaced;
    amountDown += betPlaced;
    currentLosingStreak += 1;
    currentBet = amountDown * 2;

    if (currentBet > bankroll) {
      status = "bankrupt";
    }
  }

  const entry: HistoryEntry = {
    spin: spinNumber,
    number,
    result,
    bet: betPlaced,
    betLabel: "Auto RED",
    mode: "auto",
    status: won ? "Win" : "Loss",
    bankrollBefore,
    bankroll,
    baseBet: currentBaseBet,
  };

  return appendSettledSpin(
    state,
    entry,
    bankroll,
    betPlaced,
    won,
    result,
    currentLosingStreak,
    status,
    {
      amountDown,
      currentBaseBet,
      currentBet,
      levelEvents,
    },
  );
}

function stepManualBet(
  state: SimulationState,
  betAmount: number,
  betType: ManualBetType,
  selectedNumber: number,
): SimulationState {
  if (state.status !== "alive") {
    return state;
  }

  const betPlaced = Math.max(1, Math.floor(betAmount));

  if (betPlaced > state.bankroll) {
    return state;
  }

  const number = Math.floor(Math.random() * 37);
  const result = getOutcome(number);
  const settlement = settleManualBet(number, betType, selectedNumber);
  const bankrollBefore = state.bankroll;
  const profit = settlement.won
    ? betPlaced * settlement.multiplier
    : -betPlaced;
  const bankroll = bankrollBefore + profit;
  const currentLosingStreak = settlement.won
    ? 0
    : state.currentLosingStreak + 1;
  const status: SystemStatus = bankroll <= 0 ? "bankrupt" : "alive";
  const spinNumber = state.totalSpins + 1;
  const entry: HistoryEntry = {
    spin: spinNumber,
    number,
    result,
    bet: betPlaced,
    betLabel: settlement.label,
    mode: "manual",
    status: settlement.won ? "Win" : "Loss",
    bankrollBefore,
    bankroll,
    baseBet: state.currentBaseBet,
  };

  return appendSettledSpin(
    state,
    entry,
    bankroll,
    betPlaced,
    settlement.won,
    result,
    currentLosingStreak,
    status,
  );
}

function buildProgression(baseBet: number) {
  let amountDown = 0;

  return Array.from({ length: 6 }, (_, index) => {
    const bet = index === 0 ? baseBet : amountDown * 2;
    const profitIfWin = bet - amountDown;
    amountDown += bet;

    return {
      round: index + 1,
      bet,
      totalDownIfLost: amountDown,
      profitIfWin,
    };
  });
}

function Metric({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string;
  tone?: "neutral" | "good" | "bad" | "gold";
}) {
  const toneClass = {
    neutral: "text-zinc-50",
    good: "text-emerald-300",
    bad: "text-red-300",
    gold: "text-amber-200",
  }[tone];

  return (
    <div className="border-b border-r border-white/10 p-4">
      <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
        {label}
      </p>
      <p className={`mt-2 text-xl font-semibold ${toneClass}`}>{value}</p>
    </div>
  );
}

function IconButton({
  children,
  icon,
  onClick,
  variant = "solid",
  disabled = false,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  onClick: () => void;
  variant?: "solid" | "ghost" | "danger";
  disabled?: boolean;
}) {
  const variants = {
    solid:
      "border-amber-300/40 bg-amber-300 text-zinc-950 hover:bg-amber-200",
    ghost:
      "border-white/10 bg-white/[0.06] text-zinc-100 hover:border-white/25 hover:bg-white/[0.1]",
    danger:
      "border-red-300/30 bg-red-500/15 text-red-100 hover:bg-red-500/25",
  };

  return (
    <button
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-45 ${variants[variant]}`}
      disabled={disabled}
      onClick={onClick}
      type="button"
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

function RouletteWheel({ lastSpin }: { lastSpin: HistoryEntry | null }) {
  const lastNumber = lastSpin?.number ?? 0;
  const lastResult = lastSpin?.result ?? "ZERO";

  return (
    <div className="flex h-full flex-col justify-between gap-6 rounded-lg border border-white/10 bg-zinc-950/70 p-5 shadow-2xl shadow-black/30">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
          European Wheel
        </p>
        <div className="mt-2 flex items-end justify-between gap-4">
          <h2 className="text-2xl font-semibold text-white">Last result</h2>
          <span
            className={`rounded-md px-3 py-1 text-sm font-bold ${
              lastResult === "RED"
                ? "bg-red-500 text-white"
                : lastResult === "BLACK"
                  ? "bg-zinc-800 text-white"
                  : "bg-emerald-500 text-zinc-950"
            }`}
          >
            {lastSpin ? `${lastResult} ${lastNumber}` : "READY"}
          </span>
        </div>
      </div>

      <div className="mx-auto w-full max-w-[430px]">
        <svg
          aria-label="Roulette wheel showing European numbers"
          className="h-auto w-full drop-shadow-[0_30px_45px_rgba(0,0,0,0.45)]"
          viewBox="0 0 420 420"
        >
          <circle cx="210" cy="210" fill="#080808" r="204" />
          <circle
            cx="210"
            cy="210"
            fill="none"
            r="197"
            stroke="#f5c542"
            strokeOpacity="0.55"
            strokeWidth="4"
          />
          <circle cx="210" cy="210" fill="#101010" r="142" />
          <circle
            cx="210"
            cy="210"
            fill="none"
            r="101"
            stroke="#f5c542"
            strokeOpacity="0.22"
            strokeWidth="2"
          />
          {EUROPEAN_WHEEL_ORDER.map((number, index) => {
            const angle =
              (index / EUROPEAN_WHEEL_ORDER.length) * Math.PI * 2 -
              Math.PI / 2;
            const x = 210 + Math.cos(angle) * 170;
            const y = 210 + Math.sin(angle) * 170;
            const result = getOutcome(number);
            const isWinner = lastSpin?.number === number;
            const fill =
              result === "RED"
                ? "#b71f2c"
                : result === "BLACK"
                  ? "#111827"
                  : "#10b981";

            return (
              <g key={number}>
                <circle
                  cx={x}
                  cy={y}
                  fill={fill}
                  r={isWinner ? 19 : 15}
                  stroke={isWinner ? "#fde68a" : "rgba(255,255,255,0.24)"}
                  strokeWidth={isWinner ? 4 : 1}
                />
                <text
                  fill={result === "ZERO" ? "#052e16" : "white"}
                  fontSize={number > 9 ? "10" : "12"}
                  fontWeight="800"
                  textAnchor="middle"
                  x={x}
                  y={y + 4}
                >
                  {number}
                </text>
              </g>
            );
          })}
          <circle cx="210" cy="210" fill="#151515" r="76" />
          <circle
            cx="210"
            cy="210"
            fill="none"
            r="68"
            stroke="#f5c542"
            strokeOpacity="0.45"
            strokeWidth="2"
          />
          <text
            fill="#f8fafc"
            fontSize="52"
            fontWeight="900"
            textAnchor="middle"
            x="210"
            y="205"
          >
            {lastSpin ? lastNumber : "0"}
          </text>
          <text
            fill={
              lastResult === "RED"
                ? "#fca5a5"
                : lastResult === "BLACK"
                  ? "#d4d4d8"
                  : "#86efac"
            }
            fontSize="18"
            fontWeight="800"
            letterSpacing="3"
            textAnchor="middle"
            x="210"
            y="238"
          >
            {lastSpin ? lastResult : "READY"}
          </text>
        </svg>
      </div>

      <p className="rounded-md border border-red-400/20 bg-red-500/10 p-3 text-sm leading-6 text-red-100">
        This simulation shows why betting systems cannot beat roulette
        long-term. Roulette has a house edge because of zero.
      </p>
    </div>
  );
}

function SpinExplanation({ state }: { state: SimulationState }) {
  const lastSpin = state.lastSpin;

  if (!lastSpin) {
    return (
      <div className="rounded-lg border border-white/10 bg-black/25 p-4">
        <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
          What just happened
        </p>
        <p className="mt-3 text-lg font-semibold text-white">
          Ready for the first spin
        </p>
        <p className="mt-2 text-sm leading-6 text-zinc-400">
          The simulator will bet {formatMoney(state.currentBet)} on red. If the
          result is black or zero, the next bet rises to recover the current
          losing streak.
        </p>
      </div>
    );
  }

  const bankrollChange = lastSpin.bankroll - lastSpin.bankrollBefore;
  const nextBetText =
    state.status === "bankrupt"
      ? "The required next bet is larger than the remaining bankroll."
      : state.status === "cashed_out"
        ? "The run has been cashed out. Reset to start another run."
        : lastSpin.mode === "manual"
          ? `Manual bet on ${lastSpin.betLabel}. Auto strategy settings are unchanged.`
          : lastSpin.status === "Win"
            ? `The streak reset, so the next bet returns to the base bet: ${formatMoney(
                state.currentBet,
              )}.`
            : `The system is down ${formatMoney(
                state.amountDown,
              )}, so the next recovery bet is double that: ${formatMoney(
                state.currentBet,
              )}.`;

  return (
    <div className="rounded-lg border border-white/10 bg-black/25 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
            What just happened
          </p>
          <p className="mt-2 text-lg font-semibold text-white">
            Spin {lastSpin.spin}: {lastSpin.result} {lastSpin.number}
          </p>
          <p className="mt-1 text-sm text-zinc-500">
            {lastSpin.mode === "manual" ? "Manual" : "Auto"} bet:{" "}
            {lastSpin.betLabel}
          </p>
        </div>
        <span
          className={`rounded-md px-3 py-1 text-sm font-bold ${
            lastSpin.status === "Win"
              ? "bg-emerald-400 text-zinc-950"
              : "bg-red-500/20 text-red-100"
          }`}
        >
          {lastSpin.mode === "manual"
            ? lastSpin.status === "Win"
              ? "Bet wins"
              : "Bet loses"
            : lastSpin.status === "Win"
              ? "Red wins"
              : "Red loses"}
        </span>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
          <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
            Bet placed
          </p>
          <p className="mt-1 font-mono text-xl font-semibold text-zinc-50">
            {formatMoney(lastSpin.bet)}
          </p>
        </div>
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
          <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
            Bankroll change
          </p>
          <p
            className={`mt-1 font-mono text-xl font-semibold ${
              bankrollChange >= 0 ? "text-emerald-300" : "text-red-300"
            }`}
          >
            {formatSignedMoney(bankrollChange)}
          </p>
        </div>
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
          <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
            Bankroll after
          </p>
          <p className="mt-1 font-mono text-xl font-semibold text-amber-200">
            {formatMoney(lastSpin.bankroll)}
          </p>
        </div>
      </div>

      <p className="mt-3 text-sm leading-6 text-zinc-300">{nextBetText}</p>
    </div>
  );
}

function MiniChart({
  title,
  data,
  valueKey,
  color,
  formatValue,
}: {
  title: string;
  data: ChartPoint[];
  valueKey: keyof Pick<ChartPoint, "bankroll" | "bet" | "streak">;
  color: string;
  formatValue: (value: number) => string;
}) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const chart = useMemo(() => {
    const width = 320;
    const height = 164;
    const left = 58;
    const right = 300;
    const top = 22;
    const bottom = 124;
    const values = data.map((point) => point[valueKey]);
    const minValue = values.length ? Math.min(...values) : 0;
    const maxValue = values.length ? Math.max(...values) : 0;
    const firstSpin = data[0]?.spin ?? 0;
    const lastSpin = data[data.length - 1]?.spin ?? 0;
    const spanX = Math.max(1, lastSpin - firstSpin);
    const spanY = Math.max(1, maxValue - minValue);
    const coords = data.map((point) => {
      const x = left + ((point.spin - firstSpin) / spanX) * (right - left);
      const y = bottom - ((point[valueKey] - minValue) / spanY) * (bottom - top);

      return { point, x, y };
    });

    return {
      bottom,
      coords,
      firstSpin,
      height,
      lastSpin,
      left,
      maxValue,
      minValue,
      path: coords
        .map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`)
        .join(" "),
      right,
      top,
      width,
    };
  }, [data, valueKey]);
  const latestCoord = chart.coords[chart.coords.length - 1];
  const activeCoord =
    hoveredIndex === null ? latestCoord : chart.coords[hoveredIndex] ?? latestCoord;
  const activeValue = activeCoord?.point[valueKey] ?? 0;
  const activeSpin = activeCoord?.point.spin ?? 0;

  return (
    <div className="rounded-lg border border-white/10 bg-black/25 p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-zinc-100">{title}</p>
          <p className="mt-1 text-xs text-zinc-500">
            Spin {activeSpin.toLocaleString()} value
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-lg font-semibold text-zinc-50">
            {formatValue(activeValue)}
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Latest {formatValue(latestCoord?.point[valueKey] ?? 0)}
          </p>
        </div>
      </div>

      <svg
        className="mt-3 h-44 w-full"
        onPointerLeave={() => setHoveredIndex(null)}
        onPointerMove={(event) => {
          if (chart.coords.length === 0) {
            return;
          }

          const bounds = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientX - bounds.left) / bounds.width;
          const x = chart.left + ratio * (chart.right - chart.left);
          const nearest = chart.coords.reduce(
            (best, coord, index) => {
              const distance = Math.abs(coord.x - x);

              return distance < best.distance ? { distance, index } : best;
            },
            { distance: Number.POSITIVE_INFINITY, index: 0 },
          );

          setHoveredIndex(nearest.index);
        }}
        role="img"
        viewBox={`0 0 ${chart.width} ${chart.height}`}
      >
        <rect
          fill="rgba(255,255,255,0.025)"
          height={chart.bottom - chart.top}
          rx="5"
          width={chart.right - chart.left}
          x={chart.left}
          y={chart.top}
        />
        {[chart.top, (chart.top + chart.bottom) / 2, chart.bottom].map((y) => (
          <line
            key={y}
            stroke="rgba(255,255,255,0.12)"
            strokeDasharray="3 4"
            x1={chart.left}
            x2={chart.right}
            y1={y}
            y2={y}
          />
        ))}
        <text fill="#a1a1aa" fontSize="11" textAnchor="end" x="50" y={chart.top + 4}>
          {formatValue(chart.maxValue)}
        </text>
        <text
          fill="#a1a1aa"
          fontSize="11"
          textAnchor="end"
          x="50"
          y={chart.bottom + 4}
        >
          {formatValue(chart.minValue)}
        </text>
        <text fill="#71717a" fontSize="11" textAnchor="start" x={chart.left} y="152">
          Spin {chart.firstSpin.toLocaleString()}
        </text>
        <text fill="#71717a" fontSize="11" textAnchor="end" x={chart.right} y="152">
          Spin {chart.lastSpin.toLocaleString()}
        </text>
        {chart.path ? (
          <polyline
            fill="none"
            points={chart.path}
            stroke={color}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
          />
        ) : null}
        {activeCoord ? (
          <g>
            <line
              stroke="rgba(255,255,255,0.3)"
              strokeDasharray="4 4"
              x1={activeCoord.x}
              x2={activeCoord.x}
              y1={chart.top}
              y2={chart.bottom}
            />
            <circle
              cx={activeCoord.x}
              cy={activeCoord.y}
              fill={color}
              r="5"
              stroke="#fff7ed"
              strokeWidth="2"
            />
          </g>
        ) : null}
      </svg>

      <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-2">
          <span className="block text-zinc-500">Low</span>
          <span className="font-mono text-zinc-200">
            {formatValue(chart.minValue)}
          </span>
        </div>
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-2">
          <span className="block text-zinc-500">High</span>
          <span className="font-mono text-zinc-200">
            {formatValue(chart.maxValue)}
          </span>
        </div>
        <div className="rounded-md border border-white/10 bg-zinc-950/70 p-2">
          <span className="block text-zinc-500">Now</span>
          <span className="font-mono text-zinc-200">
            {formatValue(latestCoord?.point[valueKey] ?? 0)}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function Home() {
  const [startingBankroll, setStartingBankroll] = useState(2000);
  const [startingBaseBet, setStartingBaseBet] = useState(10);
  const [baseBetMode, setBaseBetMode] = useState<BaseBetMode>("locked");
  const [autoBetEnabled, setAutoBetEnabled] = useState(true);
  const [manualBetAmount, setManualBetAmount] = useState(10);
  const [manualBetType, setManualBetType] = useState<ManualBetType>("RED");
  const [manualNumber, setManualNumber] = useState(17);
  const [highScore, setHighScore] = useState<HighScore | null>(null);
  const [spinCount, setSpinCount] = useState(1000);
  const [speed, setSpeed] = useState(5);
  const [runMode, setRunMode] = useState<"idle" | "target" | "bankruptcy">(
    "idle",
  );
  const [remainingSpins, setRemainingSpins] = useState(0);
  const [state, setState] = useState(() =>
    createInitialState(startingBankroll, startingBaseBet, "locked"),
  );
  const statusRef = useRef<SystemStatus>(state.status);
  const playback = getPlaybackSettings(speed);

  const resetSimulation = useCallback(() => {
    setRunMode("idle");
    setRemainingSpins(0);
    setState(createInitialState(startingBankroll, startingBaseBet, baseBetMode));
  }, [baseBetMode, startingBankroll, startingBaseBet]);

  const runBatch = useCallback((count: number) => {
    if (!autoBetEnabled) {
      return;
    }

    setState((previousState) => {
      let nextState = previousState;

      for (let index = 0; index < count; index += 1) {
        if (nextState.status !== "alive") {
          break;
        }

        nextState = stepSimulation(nextState, baseBetMode);
      }

      return nextState;
    });
  }, [autoBetEnabled, baseBetMode]);

  const placeManualBet = useCallback(() => {
    setRunMode("idle");
    setState((previousState) =>
      stepManualBet(
        previousState,
        manualBetAmount,
        manualBetType,
        manualNumber,
      ),
    );
  }, [manualBetAmount, manualBetType, manualNumber]);

  const cashOut = useCallback(() => {
    setRunMode("idle");
    setState((previousState) => {
      if (previousState.status !== "alive") {
        return previousState;
      }

      const cashedOutState = {
        ...previousState,
        status: "cashed_out" as SystemStatus,
      };

      if (previousState.initialBankroll <= 2000) {
        const score: HighScore = {
          bankroll: previousState.bankroll,
          profit: previousState.bankroll - previousState.initialBankroll,
          spins: previousState.totalSpins,
          cashedOutAt: new Date().toISOString(),
        };

        setHighScore((currentScore) => {
          if (!currentScore || score.bankroll > currentScore.bankroll) {
            window.localStorage.setItem(
              "roulette-high-score",
              JSON.stringify(score),
            );
            return score;
          }

          return currentScore;
        });
      }

      return cashedOutState;
    });
  }, []);

  const setActiveBaseBet = useCallback((baseBet: number) => {
    const cleanBaseBet = Math.max(1, Math.floor(baseBet || 1));

    setState((previousState) => {
      const currentBet =
        previousState.amountDown === 0 ? cleanBaseBet : previousState.currentBet;
      const chart =
        previousState.amountDown === 0
          ? previousState.chart.map((point, index) =>
              index === previousState.chart.length - 1
                ? { ...point, bet: currentBet }
                : point,
            )
          : previousState.chart;

      return {
        ...previousState,
        chart,
        currentBaseBet: cleanBaseBet,
        currentBet,
      };
    });
  }, []);

  const updateStartingBaseBet = useCallback(
    (baseBet: number) => {
      const cleanBaseBet = Math.max(1, Math.floor(baseBet || 1));

      setStartingBaseBet(cleanBaseBet);

      if (state.totalSpins === 0 && state.amountDown === 0) {
        setActiveBaseBet(cleanBaseBet);
      }
    },
    [setActiveBaseBet, state.amountDown, state.totalSpins],
  );

  useEffect(() => {
    if (runMode === "idle") {
      return;
    }

    const timer = window.setInterval(() => {
      if (statusRef.current !== "alive") {
        setRunMode("idle");
        return;
      }

      if (runMode === "target" && remainingSpins <= 0) {
        setRunMode("idle");
        return;
      }

      const batchSize =
        runMode === "target"
          ? Math.min(playback.batchSize, remainingSpins)
          : playback.batchSize;

      runBatch(batchSize);

      if (runMode === "target") {
        setRemainingSpins((current) => Math.max(0, current - batchSize));
      }
    }, playback.delayMs);

    return () => window.clearInterval(timer);
  }, [playback.batchSize, playback.delayMs, remainingSpins, runBatch, runMode]);

  useEffect(() => {
    statusRef.current = state.status;
  }, [state.status]);

  useEffect(() => {
    const storedScore = window.localStorage.getItem("roulette-high-score");

    if (!storedScore) {
      return;
    }

    try {
      const parsedScore = JSON.parse(storedScore) as HighScore;

      window.queueMicrotask(() => setHighScore(parsedScore));
    } catch {
      window.localStorage.removeItem("roulette-high-score");
    }
  }, []);

  const progression = useMemo(
    () => buildProgression(state.currentBaseBet),
    [state.currentBaseBet],
  );
  const netProfit = state.bankroll - state.initialBankroll;
  const survivalRequired = requiredBankroll(state.currentBaseBet);
  const nextLevel = BASE_LEVELS.find((level) => level > state.currentBaseBet);
  const nextLevelRequired = nextLevel ? requiredBankroll(nextLevel) : null;
  const failureRisk = getFailureRisk(state);
  const lossRate =
    state.totalSpins > 0 ? ((state.losses / state.totalSpins) * 100).toFixed(1) : "0.0";
  const redRate =
    state.totalSpins > 0 ? ((state.wins / state.totalSpins) * 100).toFixed(1) : "0.0";

  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,rgba(185,28,28,0.22),transparent_32rem),linear-gradient(135deg,#050505,#111111_44%,#052e1a)] px-4 py-6 text-zinc-100 sm:px-6 lg:px-8">
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        <section className="grid gap-6 xl:grid-cols-[390px_1fr]">
          <div className="rounded-lg border border-white/10 bg-zinc-950/75 p-5 shadow-2xl shadow-black/25">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
                  Controls
                </p>
                <h2 className="mt-2 text-2xl font-semibold text-white">
                  Simulation setup
                </h2>
              </div>
              <CircleDollarSign className="h-8 w-8 text-amber-200" />
            </div>

            <div className="mt-6 grid gap-4">
              <section className="rounded-lg border border-white/10 bg-black/25 p-4">
                <p className="text-sm font-semibold text-zinc-100">
                  Bankroll
                </p>
                <div className="mt-3 grid gap-3">
                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Starting bankroll
                    <input
                      aria-label="Active base bet now"
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      min="0"
                      onChange={(event) =>
                        setStartingBankroll(Number(event.target.value))
                      }
                      type="number"
                      value={startingBankroll}
                    />
                  </label>
                  <p className="text-xs leading-5 text-zinc-500">
                    High scores count only when the starting bankroll is
                    $2,000 or less.
                  </p>
                </div>
              </section>

              <section className="rounded-lg border border-white/10 bg-black/25 p-4">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm font-semibold text-zinc-100">
                    Auto strategy
                  </p>
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-300">
                    <input
                      checked={autoBetEnabled}
                      className="accent-amber-300"
                      onChange={(event) => setAutoBetEnabled(event.target.checked)}
                      type="checkbox"
                    />
                    Auto bet
                  </label>
                </div>

                <div className="mt-3 grid gap-3">
                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Starting base bet
                    <input
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      min="1"
                      onChange={(event) =>
                        updateStartingBaseBet(Number(event.target.value))
                      }
                      type="number"
                      value={startingBaseBet}
                    />
                  </label>

                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Base bet increases
                    <select
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      onChange={(event) =>
                        setBaseBetMode(event.target.value as BaseBetMode)
                      }
                      value={baseBetMode}
                    >
                      <option value="locked">Locked until I change it</option>
                      <option value="auto">
                        Auto-increase when bankroll is safe
                      </option>
                    </select>
                  </label>

                  <div className="grid gap-2 text-sm font-medium text-zinc-200">
                    Active base bet now
                    <input
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      min="1"
                      onChange={(event) =>
                        setActiveBaseBet(Number(event.target.value))
                      }
                      type="number"
                      value={state.currentBaseBet}
                    />
                    <div className="grid grid-cols-5 gap-2">
                      {QUICK_BASE_BETS.map((level) => (
                        <button
                          className={`min-h-10 rounded-md border px-2 text-sm font-bold transition ${
                            state.currentBaseBet === level
                              ? "border-amber-300 bg-amber-300 text-zinc-950"
                              : "border-white/10 bg-black/35 text-zinc-100 hover:border-white/25"
                          }`}
                          key={level}
                          onClick={() => setActiveBaseBet(level)}
                          type="button"
                        >
                          {formatMoney(level)}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs leading-5 text-zinc-500">
                      Locked mode keeps this value after wins. Auto mode is the
                      only setting that can raise it.
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3">
                  <IconButton
                    disabled={!autoBetEnabled || state.status !== "alive"}
                    icon={<Play className="h-4 w-4" />}
                    onClick={() => {
                      setRemainingSpins(Math.max(1, Math.floor(spinCount)));
                      setRunMode("target");
                    }}
                  >
                    Start
                  </IconButton>
                  <IconButton
                    icon={<Pause className="h-4 w-4" />}
                    onClick={() => setRunMode("idle")}
                    variant="ghost"
                  >
                    Pause
                  </IconButton>
                  <IconButton
                    icon={<RotateCcw className="h-4 w-4" />}
                    onClick={resetSimulation}
                    variant="ghost"
                  >
                    Reset
                  </IconButton>
                  <IconButton
                    disabled={!autoBetEnabled || state.status !== "alive"}
                    icon={<Zap className="h-4 w-4" />}
                    onClick={() => setRunMode("bankruptcy")}
                    variant="danger"
                  >
                    Run until bankruptcy
                  </IconButton>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-3">
                  {[100, 1000, 10000].map((count) => (
                    <button
                      className="inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.06] px-3 text-xs font-bold text-zinc-100 transition hover:border-white/25 hover:bg-white/[0.1] disabled:cursor-not-allowed disabled:opacity-45"
                      disabled={!autoBetEnabled || state.status !== "alive"}
                      key={count}
                      onClick={() => runBatch(count)}
                      type="button"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      Jump {count.toLocaleString()} spins
                    </button>
                  ))}
                </div>
              </section>

              <section className="rounded-lg border border-white/10 bg-black/25 p-4">
                <p className="text-sm font-semibold text-zinc-100">
                  Manual bet
                </p>
                <div className="mt-3 grid gap-3">
                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Bet amount
                    <div className="grid grid-cols-[1fr_auto] gap-2">
                      <input
                        aria-label="Manual bet amount"
                        className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                        min="1"
                        onChange={(event) =>
                          setManualBetAmount(
                            Math.max(
                              1,
                              Math.floor(Number(event.target.value) || 1),
                            ),
                          )
                        }
                        type="number"
                        value={manualBetAmount}
                      />
                      <button
                        className="rounded-md border border-amber-300/30 bg-amber-300/10 px-3 text-sm font-bold text-amber-100 transition hover:bg-amber-300/20"
                        onClick={() => setManualBetAmount(Math.max(1, state.bankroll))}
                        type="button"
                      >
                        All in
                      </button>
                    </div>
                  </label>

                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Bet type
                    <select
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      onChange={(event) =>
                        setManualBetType(event.target.value as ManualBetType)
                      }
                      value={manualBetType}
                    >
                      <option value="RED">Red</option>
                      <option value="BLACK">Black</option>
                      <option value="ODD">Odd</option>
                      <option value="EVEN">Even</option>
                      <option value="NUMBER">Number</option>
                    </select>
                  </label>

                  {manualBetType === "NUMBER" ? (
                    <label className="grid gap-2 text-sm font-medium text-zinc-200">
                      Number 0-36
                      <input
                        aria-label="Number 0-36"
                        className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                        max="36"
                        min="0"
                        onChange={(event) =>
                          setManualNumber(
                            Math.min(
                              36,
                              Math.max(
                                0,
                                Math.floor(Number(event.target.value) || 0),
                              ),
                            ),
                          )
                        }
                        type="number"
                        value={manualNumber}
                      />
                    </label>
                  ) : null}

                  <IconButton
                    disabled={
                      state.status !== "alive" ||
                      manualBetAmount < 1 ||
                      manualBetAmount > state.bankroll
                    }
                    icon={<Play className="h-4 w-4" />}
                    onClick={placeManualBet}
                    variant="ghost"
                  >
                    Spin manual bet
                  </IconButton>
                </div>
              </section>

              <section className="rounded-lg border border-white/10 bg-black/25 p-4">
                <p className="text-sm font-semibold text-zinc-100">
                  Cash out and score
                </p>
                <div className="mt-3 grid gap-3">
                  <button
                    className="min-h-11 rounded-md border border-emerald-300/30 bg-emerald-400/15 px-4 text-sm font-bold text-emerald-100 transition hover:bg-emerald-400/25 disabled:cursor-not-allowed disabled:opacity-45"
                    disabled={state.status !== "alive"}
                    onClick={cashOut}
                    type="button"
                  >
                    Cash out at {formatMoney(state.bankroll)}
                  </button>
                  <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3 text-sm leading-6 text-zinc-300">
                    <p>
                      Local high score:{" "}
                      <span className="font-semibold text-amber-200">
                        {highScore ? formatMoney(highScore.bankroll) : "None yet"}
                      </span>
                    </p>
                    {highScore ? (
                      <p className="text-xs text-zinc-500">
                        Profit {formatSignedMoney(highScore.profit)} after{" "}
                        {highScore.spins.toLocaleString()} spins.
                      </p>
                    ) : null}
                    {state.initialBankroll > 2000 ? (
                      <p className="mt-2 text-xs text-red-200">
                        This run started above $2,000, so it will not count for
                        high score.
                      </p>
                    ) : null}
                  </div>
                </div>
              </section>

              <section className="rounded-lg border border-white/10 bg-black/25 p-4">
                <p className="text-sm font-semibold text-zinc-100">
                  Playback
                </p>
                <div className="mt-3 grid gap-3">
                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Number of spins to simulate
                    <input
                      className="h-11 rounded-md border border-white/10 bg-black/35 px-3 text-zinc-50 outline-none transition focus:border-amber-200"
                      min="1"
                      onChange={(event) => setSpinCount(Number(event.target.value))}
                      type="number"
                      value={spinCount}
                    />
                  </label>
                  <label className="grid gap-2 text-sm font-medium text-zinc-200">
                    Watch speed
                    <div className="rounded-md border border-white/10 bg-black/35 px-3 py-3">
                      <input
                        className="w-full accent-amber-300"
                        max="100"
                        min="1"
                        onChange={(event) => setSpeed(Number(event.target.value))}
                        step="1"
                        type="range"
                        value={speed}
                      />
                      <div className="mt-2 flex justify-between text-xs text-zinc-500">
                        <span>Slow</span>
                        <span className="font-mono text-amber-200">
                          {speed}/100
                        </span>
                        <span>Very fast</span>
                      </div>
                      <p className="mt-2 text-xs leading-5 text-zinc-400">
                        Start and Run until bankruptcy use {playback.label}.
                        Jump buttons still run instantly.
                      </p>
                    </div>
                  </label>
                </div>
              </section>
            </div>

            <div className="mt-6 rounded-lg border border-white/10 bg-black/25 p-4">
              <p className="text-sm font-semibold text-zinc-100">
                Base bet scaling
              </p>
              {baseBetMode === "locked" ? (
                <p className="mt-2 text-sm leading-6 text-zinc-400">
                  Locked mode is on. The base bet will stay at{" "}
                  <span className="font-semibold text-amber-200">
                    {formatMoney(state.currentBaseBet)}
                  </span>{" "}
                  unless you change it manually.
                </p>
              ) : (
                <p className="mt-2 text-sm leading-6 text-zinc-400">
                  Auto mode is on. A level only unlocks when the bankroll can
                  lose five times and still afford the sixth recovery bet.
                  Current level needs{" "}
                  <span className="font-semibold text-amber-200">
                    {formatMoney(survivalRequired)}
                  </span>
                  .
                </p>
              )}
              {baseBetMode === "auto" &&
                (nextLevel && nextLevelRequired ? (
                  <p className="mt-2 text-sm leading-6 text-zinc-400">
                    Next level {formatMoney(nextLevel)} unlocks at{" "}
                    <span className="font-semibold text-amber-200">
                      {formatMoney(nextLevelRequired)}
                    </span>
                    .
                  </p>
                ) : (
                  <p className="mt-2 text-sm leading-6 text-emerald-200">
                    Top supported base bet level is active.
                  </p>
                ))}
              {baseBetMode === "auto" && state.levelEvents[0] ? (
                <div className="mt-3 rounded-md border border-emerald-300/20 bg-emerald-400/10 p-3 text-sm leading-6 text-emerald-100">
                  Spin {state.levelEvents[0].spin}: base bet increased from{" "}
                  {formatMoney(state.levelEvents[0].from)} to{" "}
                  {formatMoney(state.levelEvents[0].to)} because bankroll
                  reached {formatMoney(state.levelEvents[0].bankroll)}, above
                  the {formatMoney(state.levelEvents[0].required)} safety
                  requirement.
                </div>
              ) : null}
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(320px,0.9fr)_minmax(0,1.1fr)]">
            <RouletteWheel lastSpin={state.lastSpin} />

            <div className="grid gap-6">
              <div className="rounded-lg border border-white/10 bg-zinc-950/75 shadow-2xl shadow-black/25">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 p-5">
                  <div>
                    <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
                      Live stats
                    </p>
                    <h2 className="mt-2 text-2xl font-semibold text-white">
                      System is{" "}
                      <span
                        className={
                          state.status === "alive"
                            ? "text-emerald-300"
                            : state.status === "cashed_out"
                              ? "text-amber-200"
                              : "text-red-300"
                        }
                      >
                        {state.status === "alive"
                          ? "alive"
                          : state.status === "cashed_out"
                            ? "cashed out"
                            : "bankrupt"}
                      </span>
                    </h2>
                  </div>
                  <div className="rounded-md border border-white/10 bg-black/30 px-3 py-2 font-mono text-sm text-zinc-300">
                    Red {redRate}% / Non-red {lossRate}%
                  </div>
                </div>

                <div className="grid gap-3 border-b border-white/10 bg-black/20 p-4 md:grid-cols-3">
                  <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
                    <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
                      Current loss streak
                    </p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-amber-200">
                      {state.currentLosingStreak}
                    </p>
                  </div>
                  <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
                    <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
                      Auto losses to fail
                    </p>
                    <p
                      className={`mt-1 font-mono text-2xl font-semibold ${
                        failureRisk.additionalLosses <= 2
                          ? "text-red-300"
                          : "text-emerald-300"
                      }`}
                    >
                      {failureRisk.additionalLosses}
                    </p>
                  </div>
                  <div className="rounded-md border border-white/10 bg-zinc-950/70 p-3">
                    <p className="text-xs uppercase tracking-[0.16em] text-zinc-500">
                      Losses in row to fail
                    </p>
                    <p className="mt-1 font-mono text-2xl font-semibold text-zinc-50">
                      {failureRisk.failingStreak}
                    </p>
                  </div>
                  <p className="text-sm leading-6 text-zinc-400 md:col-span-3">
                    If the next {failureRisk.additionalLosses} auto spin
                    {failureRisk.additionalLosses === 1 ? " is" : "s are"} not
                    red, the following required bet would be{" "}
                    <span className="font-semibold text-red-200">
                      {formatMoney(failureRisk.nextUnaffordableBet)}
                    </span>
                    , which the bankroll cannot afford.
                  </p>
                </div>

                <div className="grid grid-cols-2 overflow-hidden md:grid-cols-3">
                  <Metric
                    label="Current bankroll"
                    tone={
                      state.status === "bankrupt"
                        ? "bad"
                        : state.status === "cashed_out"
                          ? "gold"
                          : "good"
                    }
                    value={formatMoney(state.bankroll)}
                  />
                  <Metric
                    label="Current base bet"
                    tone="gold"
                    value={formatMoney(state.currentBaseBet)}
                  />
                  <Metric
                    label="Current bet"
                    tone={state.currentBet > state.bankroll ? "bad" : "neutral"}
                    value={formatMoney(state.currentBet)}
                  />
                  <Metric
                    label="Amount down"
                    tone={state.amountDown > 0 ? "bad" : "neutral"}
                    value={formatMoney(state.amountDown)}
                  />
                  <Metric
                    label="Total spins"
                    value={state.totalSpins.toLocaleString()}
                  />
                  <Metric
                    label="Wins"
                    tone="good"
                    value={state.wins.toLocaleString()}
                  />
                  <Metric
                    label="Losses"
                    tone="bad"
                    value={state.losses.toLocaleString()}
                  />
                  <Metric
                    label="Zero results"
                    value={state.zeros.toLocaleString()}
                  />
                  <Metric
                    label="Longest losing streak"
                    tone={state.longestLosingStreak >= 5 ? "bad" : "neutral"}
                    value={state.longestLosingStreak.toLocaleString()}
                  />
                  <Metric
                    label="Biggest bankroll"
                    tone="good"
                    value={formatMoney(state.biggestBankroll)}
                  />
                  <Metric
                    label="Lowest bankroll"
                    tone="bad"
                    value={formatMoney(state.lowestBankroll)}
                  />
                  <Metric
                    label="Net profit/loss"
                    tone={netProfit >= 0 ? "good" : "bad"}
                    value={formatMoney(netProfit)}
                  />
                </div>
              </div>

              <SpinExplanation state={state} />
            </div>
          </div>
        </section>

        <section className="grid gap-6 xl:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
          <div className="rounded-lg border border-white/10 bg-zinc-950/75 p-5 shadow-2xl shadow-black/25">
            <div className="flex flex-col justify-between gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-end">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
                  Strategy table
                </p>
                <h2 className="mt-2 text-2xl font-semibold text-white">
                  Active {formatMoney(state.currentBaseBet)} progression
                </h2>
              </div>
              <p className="text-sm text-zinc-400">
                Required bankroll:{" "}
                <span className="font-semibold text-amber-200">
                  {formatMoney(survivalRequired)}
                </span>
              </p>
            </div>

            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-white/10 text-xs uppercase tracking-[0.16em] text-zinc-500">
                    <th className="py-3 pr-4">Round</th>
                    <th className="py-3 pr-4">Bet this round</th>
                    <th className="py-3 pr-4">Total down if lost</th>
                    <th className="py-3 pr-4">Profit if this bet wins</th>
                  </tr>
                </thead>
                <tbody>
                  {progression.map((row) => (
                    <tr
                      className={`border-b border-white/5 ${
                        row.bet === state.currentBet
                          ? "bg-amber-300/10 text-amber-50"
                          : "text-zinc-300"
                      }`}
                      key={row.round}
                    >
                      <td className="py-3 pr-4 font-mono">{row.round}</td>
                      <td className="py-3 pr-4 font-semibold">
                        {formatMoney(row.bet)}
                      </td>
                      <td className="py-3 pr-4">
                        {formatMoney(row.totalDownIfLost)}
                      </td>
                      <td className="py-3 pr-4">
                        {formatMoney(row.profitIfWin)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-lg border border-white/10 bg-zinc-950/75 p-5 shadow-2xl shadow-black/25">
            <div className="border-b border-white/10 pb-4">
              <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
                Long-term chart
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-white">
                Simulation traces
              </h2>
            </div>
            <div className="mt-5 grid gap-4">
              <MiniChart
                color="#fbbf24"
                data={state.chart}
                formatValue={formatMoney}
                title="Bankroll over time"
                valueKey="bankroll"
              />
              <MiniChart
                color="#f87171"
                data={state.chart}
                formatValue={formatMoney}
                title="Bet size over time"
                valueKey="bet"
              />
              <MiniChart
                color="#34d399"
                data={state.chart}
                formatValue={(value) => value.toLocaleString()}
                title="Losing streaks over time"
                valueKey="streak"
              />
            </div>
          </div>
        </section>

        <section className="rounded-lg border border-white/10 bg-zinc-950/75 p-5 shadow-2xl shadow-black/25">
          <div className="flex flex-col justify-between gap-3 border-b border-white/10 pb-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">
                History log
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-white">
                Last 50 spins
              </h2>
            </div>
            <p className="text-sm text-zinc-400">
              Auto spins use the red strategy. Manual spins use the selected
              bet type.
            </p>
          </div>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[940px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/10 text-xs uppercase tracking-[0.16em] text-zinc-500">
                  <th className="py-3 pr-4">Spin number</th>
                  <th className="py-3 pr-4">Mode</th>
                  <th className="py-3 pr-4">Result</th>
                  <th className="py-3 pr-4">Pick</th>
                  <th className="py-3 pr-4">Bet</th>
                  <th className="py-3 pr-4">Win/Loss</th>
                  <th className="py-3 pr-4">Bankroll after spin</th>
                  <th className="py-3 pr-4">Current base bet</th>
                </tr>
              </thead>
              <tbody>
                {state.history.length === 0 ? (
                  <tr>
                    <td className="py-6 text-zinc-500" colSpan={8}>
                      Run the simulator to populate recent spins.
                    </td>
                  </tr>
                ) : (
                  state.history.map((entry) => (
                    <tr
                      className="border-b border-white/5 text-zinc-300"
                      key={entry.spin}
                    >
                      <td className="py-3 pr-4 font-mono">{entry.spin}</td>
                      <td className="py-3 pr-4 capitalize">{entry.mode}</td>
                      <td className="py-3 pr-4">
                        <span
                          className={`inline-flex min-w-20 justify-center rounded-md px-2.5 py-1 text-xs font-bold ${
                            entry.result === "RED"
                              ? "bg-red-500 text-white"
                              : entry.result === "BLACK"
                                ? "bg-zinc-800 text-zinc-100"
                                : "bg-emerald-500 text-zinc-950"
                          }`}
                        >
                          {entry.result} {entry.number}
                        </span>
                      </td>
                      <td className="py-3 pr-4">{entry.betLabel}</td>
                      <td className="py-3 pr-4">{formatMoney(entry.bet)}</td>
                      <td
                        className={`py-3 pr-4 font-semibold ${
                          entry.status === "Win"
                            ? "text-emerald-300"
                            : "text-red-300"
                        }`}
                      >
                        {entry.status}
                      </td>
                      <td className="py-3 pr-4">
                        {formatMoney(entry.bankroll)}
                      </td>
                      <td className="py-3 pr-4">
                        {formatMoney(entry.baseBet)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
