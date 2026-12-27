import {
  type Card as CardData,
  type ChatMessage,
  type Color,
  type MemberView,
  type PlayerView,
  type RoomView,
  type SeatView,
  canPlayCard,
} from "@gc/shared";
import { type CSSProperties, type FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "../components/Avatar";
import { Card, CardBack } from "../components/Card";
import { ColorPicker, TargetPicker } from "../components/Pickers";
import { ChatLog } from "./ChatLog";
import { ChatIcon, Header, SendIcon, TrophyIcon } from "../components/ui";
import { type Bubble, getNet, serverNow } from "../lib/net";
import { cardHelp } from "../lib/cardHelp";
import { CardHelpDetails } from "../components/CardHelpDetails";
import { CARD_COLORS } from "../lib/palette";

const COMPACT_FROM = 6; // players; smaller seats from here on
const HAND_ORDER: Record<string, number> = { red: 0, blue: 1, green: 2, yellow: 3 };
const clamp = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value));
const rad = (deg: number) => (deg * Math.PI) / 180;

function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/** Remaining seconds on the turn timer, updated a few times a second. */
function useCountdown(deadline: number | null, offset: number): { seconds: number; fraction: number } | null {
  const [now, setNow] = useState(() => serverNow(offset));
  const started = useRef<{ deadline: number; at: number } | null>(null);
  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => setNow(serverNow(offset)), 250);
    return () => clearInterval(id);
  }, [deadline, offset]);
  if (deadline === null) return null;
  if (started.current?.deadline !== deadline) started.current = { deadline, at: serverNow(offset) };
  const total = Math.max(1, deadline - started.current.at);
  const left = Math.max(0, deadline - now);
  return { seconds: Math.ceil(left / 1000), fraction: Math.min(1, left / total) };
}

/** Server time, re-rendering every 200 ms while `active` (Last card windows, feedback tags). */
function useServerClock(active: boolean, offset: number): number {
  const [now, setNow] = useState(() => serverNow(offset));
  useEffect(() => {
    if (!active) return;
    setNow(serverNow(offset));
    const id = setInterval(() => setNow(serverNow(offset)), 200);
    return () => clearInterval(id);
  }, [active, offset]);
  return active ? now : serverNow(offset);
}

/** How long a "Caught!" or "Last card!" tag stays beside an avatar. */
const FLAG_MS = 2600;

/** Keeps a rotation continuous so the spotlight and arrows turn the short way round. */
function useContinuousAngle(target: number): number {
  const last = useRef(target);
  let delta = ((((target - last.current) % 360) + 540) % 360) - 180;
  if (Number.isNaN(delta)) delta = 0;
  const next = last.current + delta;
  last.current = next;
  return next;
}

function sortHand(hand: CardData[]): CardData[] {
  const rank = (c: CardData) => (c.color === null ? 4 : (HAND_ORDER[c.color] ?? 4));
  return [...hand].sort(
    (a, b) => rank(a) - rank(b) || a.kind.localeCompare(b.kind) || (a.number ?? 0) - (b.number ?? 0),
  );
}

/** Size of an opponent's face-down fan, all relative to the avatar size. */
function fanGeometry(avatar: number, compact: boolean) {
  const cardW = avatar * 0.44;
  const cardH = cardW * 1.43;
  const pivot = avatar * 0.32; // distance from avatar centre to a card's bottom edge
  const spread = compact ? 118 : 136; // degrees covered by a full hand
  const reach = pivot + cardH; // how far the fan rises above the avatar centre
  const halfWidth = reach * Math.sin(rad(spread / 2)) + cardW / 2;
  return { cardW, cardH, pivot, spread, reach, halfWidth };
}

/**
 * Table layout on a true circle: one radius for x and y, centred in the space above your
 * hand, with you at the bottom. Seats are sized from the gap between neighbours, so 2–10
 * players all fit. The centre cards are 90% of your hand cards; if the centre gets too
 * tight, the whole card scale steps down together rather than the piles shrinking alone.
 */
function circleLayout(W: number, H: number, n: number, wide: boolean) {
  const compact = n >= COMPACT_FROM;
  const baseCard = Math.round(clamp(54, Math.min(W * 0.19, H * 0.17), wide ? 108 : 84));
  const attempt = (cardW: number, seatScale: number) => {
    const cardH = cardW * 1.43;
    const handTop = H - cardH - 12;
    const unit = Math.min(W, handTop);
    const myAvatar = clamp(40, unit * 0.13 * Math.max(seatScale, 0.85), 78);
    const nameH = clamp(17, unit * 0.04, 22);
    const roughR = unit * 0.36;
    const chord = 2 * roughR * Math.sin(Math.PI / Math.max(n, 2));
    const oppAvatar = clamp(
      28,
      seatScale * Math.min(unit * 0.135, (chord - 10) / (compact ? 2.06 : 2.2), (chord - nameH - 10) / 1.5),
      76,
    );
    const fan = fanGeometry(oppAvatar, compact);
    const sideReach = Math.max(fan.halfWidth, oppAvatar / 2 + 30);
    const above = fan.reach + 8; // room for the top seat's fan
    const below = myAvatar / 2 + nameH + 8; // room for your name under your avatar
    const R = Math.max(40, Math.min((W - 2 * sideReach - 16) / 2, (handTop - 10 - above - below) / 2));
    const top = Math.max(4, (handTop - 6 - (2 * R + above + below)) / 2);
    const cx = W / 2;
    const cy = top + above + R;
    const pileW = Math.round(cardW * 0.9);
    const pileGap = Math.round(pileW * 0.18);
    const pileHalfW = pileW + pileGap / 2 + 4;
    const pileHalfH = (pileW * 1.43) / 2 + 4;
    // Does any seat (avatar, name and fan) come within 6px of the centre cards?
    let fits = true;
    for (let k = 0; k < n && fits; k++) {
      const a = rad(90 + (k * 360) / n);
      const x = R * Math.cos(a);
      const y = R * Math.sin(a);
      const you = k === 0;
      const half = you ? Math.max(myAvatar / 2, 50) : sideReach;
      const up = you ? myAvatar / 2 : fan.reach;
      const down = (you ? myAvatar : oppAvatar) / 2 + nameH + 4;
      if (x - half < pileHalfW + 6 && x + half > -pileHalfW - 6 && y - up < pileHalfH + 6 && y + down > -pileHalfH - 6) fits = false;
    }
    const pileReach = Math.hypot(pileHalfW, pileHalfH);
    const arrowSize = clamp(18, unit * 0.058, 34);
    // Arrows run on a circle between the centre cards and the seats.
    const pathR = clamp(pileReach + arrowSize * 0.75, R * 0.72, R * 0.9);
    // The arrows either side of a seat must clear that seat, its neighbours and the cards.
    const seatBox = (k: number) => {
      const a = rad(90 + (k * 360) / n);
      const you = k === 0;
      const av = you ? myAvatar : oppAvatar;
      return { x: R * Math.cos(a), y: R * Math.sin(a), half: av / 2 + 2, up: (you ? av / 2 : fan.reach * 0.6) + 2, down: av / 2 + nameH };
    };
    for (let k = 0; k < Math.min(n, 2) && fits; k++) {
      for (const side of [-0.5, 0.5]) {
        const t = rad(90 + ((k + side) * 360) / n);
        const ax = pathR * Math.cos(t);
        const ay = pathR * Math.sin(t);
        const h = arrowSize / 2;
        if (Math.abs(ax) < pileHalfW + h && Math.abs(ay) < pileHalfH + h) fits = false;
        for (const j of [k, (k + 1) % n, (k - 1 + n) % n]) {
          const b = seatBox(j);
          if (ax + h > b.x - b.half && ax - h < b.x + b.half && ay + h > b.y - b.up && ay - h < b.y + b.down) fits = false;
        }
      }
    }
    return { cardW, cardH, handTop, unit, myAvatar, oppAvatar, fan, nameH, R, cx, cy, pileW, pileGap, arrowSize, pathR, sideReach, fits };
  };
  // Keep cards readable: shrink the seats first, and the card scale only as a last resort.
  let layout = attempt(baseCard, 1);
  for (let cardW = baseCard; cardW >= 50 && !layout.fits; cardW -= 2) {
    for (let seatScale = 1; seatScale >= 0.7 && !layout.fits; seatScale -= 0.05) layout = attempt(cardW, seatScale);
  }
  return layout;
}

interface SeatSpot {
  seat: SeatView;
  member: MemberView | undefined;
  x: number;
  y: number;
  isYou: boolean;
  /** Chat bubble placement: above the fan, below the name near the top edge, or beside you. */
  bubble: "above" | "below" | "right";
}

export function Table({
  view,
  bubbles,
  clockOffset,
  chat,
  chatOpen,
  onToggleChat,
  onMenu,
  dimmed,
  wide,
}: {
  view: RoomView;
  bubbles: Bubble[];
  clockOffset: number;
  chat: ChatMessage[];
  /** Chat history is collapsed by default and opens over the table, never resizing it. */
  chatOpen: boolean;
  onToggleChat: () => void;
  onMenu: () => void;
  dimmed?: boolean;
  /** Laptop/desktop: larger cards and a wider table. */
  wide?: boolean;
}) {
  const net = getNet();
  const game = view.session.game as PlayerView;
  const members = useMemo(() => new Map(view.members.map((m) => [m.id, m])), [view.members]);
  const seated = game.seats.some((s) => s.id === view.you);
  const myTurn = game.turnPlayerId === view.you && game.winnerId === null;
  const n = game.seats.length;
  const compact = n >= COMPACT_FROM;
  const hand = useMemo(() => sortHand(game.hand), [game.hand]);
  const countdown = useCountdown(view.session.turnDeadline, clockOffset);

  const [tableRef, size] = useSize<HTMLDivElement>();
  const [pending, setPending] = useState<{ card: CardData; color?: Color } | null>(null);
  const [shaking, setShaking] = useState<string | null>(null);
  const [helpMode, setHelpMode] = useState(false);
  const [helpCard, setHelpCard] = useState<CardData | null>(null);
  const handScroll = useRef<HTMLDivElement>(null);
  const lastScrollAt = useRef(0);
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const [chatText, setChatText] = useState("");
  const [catchOpen, setCatchOpen] = useState(false);

  // ---- Geometry: a true circle that scales with the table ---------------
  const W = size.width;
  const H = size.height;
  const L = useMemo(() => circleLayout(W, H, n, Boolean(wide)), [W, H, n, wide]);
  const { cardW, cardH, unit, myAvatar, oppAvatar, fan, nameH, R, cx, cy, pileW, pileGap, arrowSize, pathR, sideReach } = L;

  const base = Math.max(0, game.seats.findIndex((s) => s.id === view.you));
  const angleOf = (k: number) => 90 + (k * 360) / n; // clockwise on screen, you at the bottom
  const spots: SeatSpot[] = game.seats.map((seat, i) => {
    const angle = angleOf((i - base + n) % n);
    const y = cy + R * Math.sin(rad(angle));
    const isYou = seat.id === view.you;
    return {
      seat,
      member: members.get(seat.id),
      x: cx + R * Math.cos(rad(angle)),
      y,
      isYou,
      bubble: isYou ? "right" : y < cy - R * 0.55 ? "below" : "above",
    };
  });
  const active = spots.find((s) => s.seat.id === game.turnPlayerId) ?? spots[0]!;
  const activeK = spots.indexOf(active);
  const activeAngle = angleOf((activeK - base + n) % n);
  const turnAngle = useContinuousAngle(activeAngle);
  const activeAvatar = active.isYou ? myAvatar : oppAvatar;
  const beamLength = Math.max(0, R - activeAvatar * 0.2);
  const dir = game.direction;

  // Direction arrows: halfway between the active seat and the seats either side, on a
  // circle between the centre cards and the players, tangent in the direction of play.
  const gap = 360 / Math.max(n, 2);
  const arrows = [activeAngle - gap / 2, activeAngle + gap / 2].map((t) => ({
    x: cx + pathR * Math.cos(rad(t)),
    y: cy + pathR * Math.sin(rad(t)),
    rotate: t + 90 + (dir === 1 ? 0 : 180),
  }));

  // ---- Hand layout -----------------------------------------------------
  const available = W - 20;
  const naturalStep = cardW * 0.74;
  const fitStep = hand.length > 1 ? (available - cardW) / (hand.length - 1) : 0;
  // Cards never shrink and always show most of their face; bigger hands scroll sideways.
  const step = hand.length > 1 ? Math.max(cardW * 0.62, Math.min(naturalStep, fitStep)) : 0;
  const handWidth = hand.length ? cardW + step * (hand.length - 1) : 0;
  const legal = (card: CardData) => canPlayCard(game, card);
  const forced = game.forcedCardId;


  const shake = (id: string) => {
    setShaking(id);
    setTimeout(() => setShaking((s) => (s === id ? null : s)), 400);
  };

  const needsTarget = (card: CardData) => card.kind === "relay" && game.stack === 0 && game.hand.length > 1;

  const send = async (card: CardData, color?: Color, targetId?: string) => {
    setPending(null);
    const reply = await net.play({ cardId: card.id, color, targetId });
    if (!reply.ok) shake(card.id);
  };

  const canPlay = (card: CardData) => myTurn && (!forced || forced === card.id) && legal(card);

  /** One tap plays a legal card (wilds ask for a color). Taps right after a scroll are ignored. */
  const tapCard = (card: CardData) => {
    if (Date.now() - lastScrollAt.current < 250) return;
    if (helpMode) {
      setHelpCard(card);
      return;
    }
    if (!canPlay(card)) {
      shake(card.id);
      return;
    }
    if (card.color === null) setPending({ card });
    else void send(card);
  };

  // Hand scrolling: remember when it moved, and whether there is more to either side.
  const updateOverflow = () => {
    const el = handScroll.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setOverflow((o) => (o.left === left && o.right === right ? o : { left, right }));
  };
  useEffect(updateOverflow, [handWidth, W]);
  const scrollHand = (direction: 1 | -1) =>
    handScroll.current?.scrollBy({ left: direction * cardW * 3, behavior: "smooth" });

  const pickColor = (color: Color) => {
    if (!pending) return;
    if (needsTarget(pending.card)) setPending({ card: pending.card, color });
    else void send(pending.card, color);
  };

  // ---- My Last Card / Catch Last Card -----------------------------------
  // Everything here is derived from the server's state; the server decides who is catchable
  // and applies declarations and catches in the order it receives them. The clock only
  // times the brief "Caught!" / "Last card!" tags.
  const recentEvent = Math.max(game.lastCatch?.at ?? 0, game.lastDeclare?.at ?? 0);
  const clockOn = playingNow(game) && serverNow(clockOffset) - recentEvent < FLAG_MS;
  const now = useServerClock(clockOn, clockOffset);
  const me = game.seats.find((s) => s.id === view.you);
  const iAmIn = Boolean(me && !me.eliminated) && game.winnerId === null;
  const pendingMine = game.pendingLastCards.some((p) => p.playerId === view.you);
  const canDraw = myTurn && !forced;
  const declared =
    game.lastCardDeclared ||
    (game.hand.length === 1 && !pendingMine && game.lastDeclare?.playerId === view.you);
  const canLastCard = iAmIn && (pendingMine || (myTurn && game.hand.length === 2 && !game.lastCardDeclared));
  // Catchable: an opponent holding exactly one card who hasn't declared it.
  const catchable = iAmIn
    ? game.pendingLastCards.filter((p) => {
        if (p.playerId === view.you) return false;
        const seat = game.seats.find((s) => s.id === p.playerId);
        return Boolean(seat && !seat.eliminated && seat.cardCount === 1);
      })
    : [];
  const canCatch = catchable.length > 0;
  // Catch Last Card stays enabled all round. With nobody to catch, the list shows a short
  // message and then closes itself; it never catches or queues anything on its own.
  useEffect(() => {
    if (!catchOpen || canCatch) return;
    const id = setTimeout(() => setCatchOpen(false), 1800);
    return () => clearTimeout(id);
  }, [catchOpen, canCatch]);
  useEffect(() => {
    if (!iAmIn) setCatchOpen(false);
  }, [iAmIn]);
  const catchTarget = async (targetId: string) => {
    setCatchOpen(false);
    await net.catchLastCard(targetId); // a lost race is refused by the server; nothing to undo
  };
  const flagFor = (id: string): { kind: "caught" | "declared"; text: string; label: string } | null => {
    const c = game.lastCatch;
    if (c && c.targetId === id && now - c.at < FLAG_MS) {
      const by = members.get(c.catcherId)?.name ?? "Someone";
      const who = members.get(id)?.name ?? "Player";
      return { kind: "caught", text: "Caught! +2", label: `${by} caught ${who} before they declared: +2 cards` };
    }
    const d = game.lastDeclare;
    if (d && d.playerId === id && now - d.at < FLAG_MS && !(c && c.targetId === id && c.at > d.at)) {
      return { kind: "declared", text: "Last card!", label: `${members.get(id)?.name ?? "Player"} declared their last card` };
    }
    return null;
  };
  const catchNote = game.lastCatch && now - game.lastCatch.at < FLAG_MS ? flagFor(game.lastCatch.targetId)?.label : undefined;

  // Desktop: chat history floats in the empty felt left of the seating circle, if there is room.
  const leftRoom = cx - R - sideReach - 12;
  const sideChat = Boolean(wide) && chatOpen && leftRoom >= 220;

  const submitChat = async (e: FormEvent) => {
    e.preventDefault();
    const text = chatText.trim();
    if (!text) return;
    setChatText("");
    const reply = await net.sendChat(text);
    if (!reply.ok) setChatText(text);
  };

  const bubbleFor = (id: string) => bubbles.find((b) => b.playerId === id);
  const playing = game.winnerId === null;

  return (
    <div className={`screen table-screen ${wide ? "table-screen--wide" : ""} ${dimmed ? "table-screen--dimmed" : ""}`}>
      <Header
        icon="menu"
        onIcon={onMenu}
        dim={dimmed}
        extra={
          <button
            type="button"
            className={`icon-button header__help ${helpMode ? "header__help--on" : ""}`}
            onClick={() => {
              setHelpMode((on) => !on);
              setHelpCard(null);
            }}
            aria-pressed={helpMode}
            aria-label="Card instructions: tap a card to read how it works"
            title="Card instructions"
          >
            ?
          </button>
        }
      />
      <div className="table-meta">
        <span>Round {view.session.round}</span>
        {countdown && (
          <span className="pill pill--timer" aria-label={`${countdown.seconds} seconds left`}>
            {countdown.seconds}s
          </span>
        )}
        <span className="table-meta__room">Room {view.code}</span>
      </div>

      <div className="table" ref={tableRef}>
        <div className="table__felt" aria-hidden="true" />
        {countdown && (
          <span className="table__progress" aria-hidden="true">
            <span style={{ transform: `scaleX(${countdown.fraction})` }} />
          </span>
        )}
        {W > 0 && (
          <>
            {playing && (
              <>
                <div
                  className="spotlight"
                  style={{
                    left: cx,
                    top: cy,
                    width: beamLength,
                    height: activeAvatar * 2.6,
                    transform: `translateY(-50%) rotate(${turnAngle}deg)`,
                  }}
                  aria-hidden="true"
                />
                {arrows.map((a, i) => (
                  // Keyed by direction so a Reverse flips the arrows at once instead of spinning them.
                  <DirectionArrow key={`${i}-${dir}`} x={a.x} y={a.y} rotate={a.rotate} size={arrowSize} />
                ))}
              </>
            )}

            <div className="piles" style={{ left: cx, top: cy, gap: pileGap }}>
              <button
                type="button"
                className="pile"
                onClick={() => canDraw && net.draw()}
                disabled={!canDraw}
                aria-label={myTurn && game.stack > 0 ? `Draw ${game.stack}` : "Draw a card"}
              >
                <CardBack width={pileW} className="pile__under" />
                <CardBack width={pileW} className="pile__card" />
              </button>
              <span
                className="pile pile__top"
                style={{ "--chosen": CARD_COLORS[game.currentColor] } as CSSProperties}
                data-wild={game.topCard.color === null || undefined}
              >
                <Card key={game.topCard.id} card={game.topCard} width={pileW} className="card--landing" />
              </span>
            </div>

            {spots.map((spot) => (
              <Seat
                key={spot.seat.id}
                spot={spot}
                compact={compact}
                avatarSize={spot.isYou ? myAvatar : oppAvatar}
                nameH={nameH}
                fan={fan}
                active={spot.seat.id === game.turnPlayerId && playing}
                bubble={bubbleFor(spot.seat.id)}
                flag={flagFor(spot.seat.id)}
              />
            ))}

            <div className="hand" style={{ height: cardH + 22 }}>
              {seated ? (
                <div
                  className="hand__scroll"
                  ref={handScroll}
                  onScroll={() => {
                    lastScrollAt.current = Date.now();
                    updateOverflow();
                  }}
                  onWheel={(e) => {
                    // A plain mouse wheel scrolls the hand sideways; trackpads already do.
                    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
                  }}
                >
                  <div className="hand__row" style={{ width: handWidth, height: cardH }}>
                    {hand.map((card, i) => {
                      const playable = myTurn && (!forced || forced === card.id) && legal(card);
                      const state = myTurn ? (playable ? "card--playable" : "card--dimmed") : "";
                      return (
                        <Card
                          key={card.id}
                          card={card}
                          width={cardW}
                          onClick={() => tapCard(card)}
                          className={`hand__card ${state} ${shaking === card.id ? "card--shake" : ""}`}
                          style={{ left: i * step, zIndex: i + 1 }}
                        />
                      );
                    })}
                  </div>
                </div>
              ) : (
                <p className="hand__spectator">You’ll be dealt in next round.</p>
              )}
              {seated && overflow.left && (
                <button type="button" className="hand__nav hand__nav--left" onClick={() => scrollHand(-1)} aria-label="Scroll hand left">
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path d="M15 5L8 12l7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
              {seated && overflow.right && (
                <button type="button" className="hand__nav hand__nav--right" onClick={() => scrollHand(1)} aria-label="Scroll hand right">
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                    <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
              {helpCard && <CardHelpPanel card={helpCard} onClose={() => setHelpCard(null)} />}
            </div>
          </>
        )}
        {sideChat && (
          <section
            className="chat-history chat-history--side"
            aria-label="Room chat history"
            style={{ width: Math.min(320, leftRoom - 14), bottom: cardH + 40 }}
          >
            <ChatHistoryHead onClose={onToggleChat} />
            <ChatLog view={view} chat={chat} />
          </section>
        )}
        <p className="sr-only" aria-live="polite">
          {catchNote}
        </p>
      </div>

      <div className="table-actions">
        <button
          type="button"
          className={`button table-actions__button ${myTurn && game.stack > 0 ? "button--primary" : "button--secondary"}`}
          disabled={!canDraw}
          onClick={() => net.draw()}
        >
          {myTurn && game.stack > 0 ? `Draw ${game.stack}` : "Draw"}
        </button>
        <button
          type="button"
          className={`button button--secondary table-actions__button table-actions__lc ${declared ? "button--declared" : ""}`}
          disabled={!canLastCard}
          onClick={() => net.lastCard()}
          aria-pressed={declared}
        >
          <span>My Last</span>
          <span>Card</span>
        </button>
        <button
          type="button"
          className={`button button--secondary table-actions__button table-actions__lc ${canCatch ? "table-actions__catch--ready" : ""}`}
          disabled={!iAmIn}
          onClick={() => setCatchOpen((o) => !o)}
          aria-expanded={catchOpen}
          aria-haspopup="listbox"
        >
          <span>Catch Last</span>
          <span>Card</span>
        </button>
        {catchOpen && !canCatch && (
          <div className="catch-list catch-list--empty" role="status">
            No one to catch right now.
          </div>
        )}
        {catchOpen && canCatch && (
          <div className="catch-list" role="listbox" aria-label="Catch a player who hasn’t declared">
            {catchable.map((p) => {
              const member = members.get(p.playerId);
              return (
                <button key={p.playerId} type="button" role="option" aria-selected="false" className="catch-list__item" onClick={() => catchTarget(p.playerId)}>
                  {member && <Avatar avatar={member.avatar} size={26} />}
                  <span>{member?.name ?? "Player"}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="chat-dock">
        {chatOpen && !sideChat && (
          <section className="chat-history" aria-label="Room chat history">
            <ChatHistoryHead onClose={onToggleChat} />
            <ChatLog view={view} chat={chat} />
          </section>
        )}
        <form className="chat-bar" onSubmit={submitChat}>
          <button
            type="button"
            className={`chat-bar__open ${chatOpen ? "chat-bar__open--on" : ""}`}
            onClick={onToggleChat}
            aria-expanded={chatOpen}
            aria-label={chatOpen ? "Collapse chat history" : "Expand chat history"}
          >
            <ChatIcon />
            {chat.length > 0 && <span className="chat-bar__count">{chat.length > 99 ? "99+" : chat.length}</span>}
          </button>
          <input
            className="chat-bar__input"
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            placeholder="Chat..."
            maxLength={200}
            enterKeyHint="send"
            aria-label="Chat message"
          />
          <button
            type="submit"
            className={`chat-bar__send ${chatText.trim() ? "chat-bar__send--on" : ""}`}
            aria-label="Send"
          >
            <SendIcon />
          </button>
        </form>
      </div>

      {pending && !pending.color && <ColorPicker onPick={pickColor} onClose={() => setPending(null)} />}
      {pending?.color && (
        <TargetPicker
          seats={game.seats}
          members={members}
          you={view.you}
          onPick={(targetId) => send(pending.card, pending.color, targetId)}
          onClose={() => setPending(null)}
        />
      )}
    </div>
  );
}

/** Rules for one card, floating above the hand. It never blocks play. */
function CardHelpPanel({ card, onClose }: { card: CardData; onClose: () => void }) {
  const help = cardHelp(card);
  return (
    <section className="card-help card-help--float" aria-live="polite" aria-label={`How ${help.name} works`}>
      <div className="card-help__head">
        <Card card={card} width={46} />
        <h3 className="card-help__name">{help.name}</h3>
        <button type="button" className="card-help__close" onClick={onClose} aria-label="Close card instructions">
          ×
        </button>
      </div>
      <CardHelpDetails card={card} />
    </section>
  );
}

/** A small glowing arrow on the players' path. Rotation stays continuous between turns. */
function DirectionArrow({ x, y, rotate, size }: { x: number; y: number; rotate: number; size: number }) {
  const angle = useContinuousAngle(rotate);
  return (
    <span
      className="direction-arrow"
      style={{ left: x, top: y, width: size, height: size, transform: `translate(-50%, -50%) rotate(${angle}deg)` }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" width={size} height={size}>
        <path d="M5 12H18M12.5 6.5L18 12l-5.5 5.5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function Seat({
  spot,
  compact,
  avatarSize,
  nameH,
  fan,
  active,
  bubble,
  flag,
}: {
  spot: SeatSpot;
  compact: boolean;
  avatarSize: number;
  nameH: number;
  fan: ReturnType<typeof fanGeometry>;
  active: boolean;
  bubble: Bubble | undefined;
  flag: { kind: "caught" | "declared"; text: string; label: string } | null;
}) {
  const { seat, member, isYou } = spot;
  const wins = member?.wins ?? 0;
  const count = seat.cardCount;
  // One face-down card per card in hand, fanned behind the avatar. Faces are never sent.
  const showFan = !isYou && !seat.eliminated && count > 0;
  const fanStep = count > 1 ? Math.min(compact ? 9 : 11, fan.spread / (count - 1)) : 0;
  const classes = [
    "seat",
    active ? "seat--active" : "",
    isYou ? "seat--you" : "",
    member && !member.connected ? "seat--away" : "",
    seat.eliminated ? "seat--out" : "",
  ].join(" ");
  const bubbleOffset: CSSProperties =
    spot.bubble === "above"
      ? { bottom: (showFan ? fan.reach : avatarSize / 2) + 6 }
      : spot.bubble === "below"
        ? { top: avatarSize / 2 + nameH + 8 }
        : { left: avatarSize / 2 + 10, top: -avatarSize / 4 };

  return (
    <div
      className={classes}
      style={{ left: spot.x, top: spot.y, "--avatar": `${avatarSize}px`, "--name-h": `${nameH}px` } as CSSProperties}
    >
      {showFan && (
        <div className="fan" role="img" aria-label={`${count} ${count === 1 ? "card" : "cards"}`}>
          {Array.from({ length: count }, (_, i) => (
            <span
              key={i}
              className="fan__card"
              style={{
                width: fan.cardW,
                height: fan.cardH,
                marginLeft: -fan.cardW / 2,
                top: -fan.reach,
                transformOrigin: `50% ${fan.reach}px`,
                transform: `rotate(${(i - (count - 1) / 2) * fanStep}deg)`,
                borderRadius: Math.max(3, fan.cardW * 0.14),
              }}
            />
          ))}
        </div>
      )}
      <div className="seat__avatar">
        {member ? <Avatar avatar={member.avatar} size={avatarSize} /> : <span className="seat__placeholder" />}
      </div>
      <div className="seat__label">
        <span className="seat__name">
          {member?.name ?? "Player"}
          {isYou && " (you)"}
        </span>
        {seat.eliminated && <span className="seat__out">Out</span>}
        {wins > 0 && (
          <span className="trophy-pill" aria-label={`${wins} session ${wins === 1 ? "win" : "wins"}`}>
            <TrophyIcon size={11} />
            {wins}
          </span>
        )}
      </div>
      {flag ? (
        <span className={`bubble bubble--${spot.bubble} bubble--flag bubble--${flag.kind}`} style={bubbleOffset} title={flag.label}>
          {flag.text}
        </span>
      ) : (
        bubble && (
          <span key={bubble.id} className={`bubble bubble--${spot.bubble}`} style={bubbleOffset}>
            {bubble.text}
          </span>
        )
      )}
    </div>
  );
}

function ChatHistoryHead({ onClose }: { onClose: () => void }) {
  return (
    <header className="chat-history__head">
      <span>Room chat</span>
      <button type="button" className="card-help__close" onClick={onClose} aria-label="Collapse chat history">
        ×
      </button>
    </header>
  );
}

function playingNow(game: PlayerView): boolean {
  return game.winnerId === null;
}
