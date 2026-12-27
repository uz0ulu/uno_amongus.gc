import type { Card as CardData } from "@gc/shared";
import { Card } from "../components/Card";
import { CardHelpDetails } from "../components/CardHelpDetails";
import { Header } from "../components/ui";
import {
  LAST_CARD_RULES,
  OUT_RULES,
  RELAY_RULE,
  SHIELD_RULE,
  STACK_RULE,
  TAKE_RULE,
  TURN_RULES,
  WILD_KINDS,
  WILD_NAMES,
  cardHelp,
} from "../lib/cardHelp";

const c = (id: string, kind: CardData["kind"], color: CardData["color"], number: number | null = null): CardData => ({
  id,
  kind,
  color,
  number,
});

const WILDS: CardData[] = WILD_KINDS.map((kind) => c(`w-${kind}`, kind, null));

const REGULAR: CardData[] = [
  c("r7", "number", "red", 7),
  c("bs", "skip", "blue"),
  c("gr", "reverse", "green"),
  c("ys", "sweep", "yellow"),
  c("bsh", "shield", "blue"),
  c("g2", "draw2", "green"),
  c("r4", "draw4", "red"),
];

/** How to play. Opened only from the menu or the home screen, never during play by itself. */
export function HowToPlay({ onClose }: { onClose: () => void }) {
  return (
    <div className="screen how">
      <Header icon="close" onIcon={onClose} />
      <h1 className="title">How to play</h1>
      <p className="muted subtitle">SpiteDeck rules, the cards and what every wild does.</p>

      <nav className="how__toc" aria-label="Sections">
        <a href="#turn">Your turn</a>
        <a href="#stacks">Draw stacks</a>
        <a href="#wilds">Wild cards</a>
        <a href="#cards">Other cards</a>
        <a href="#last">Last card</a>
        <a href="#out">Out & winning</a>
      </nav>

      <h2 id="turn" className="section-title section-title--spaced">Your turn</h2>
      <ul className="rules">
        <li>{TURN_RULES.match}</li>
        <li>{TURN_RULES.draw}</li>
      </ul>

      <h2 id="stacks" className="section-title section-title--spaced">Draw stacks</h2>
      <ul className="rules">
        <li>{STACK_RULE}</li>
        <li>{SHIELD_RULE}</li>
        <li>{RELAY_RULE}</li>
        <li>{TAKE_RULE}</li>
      </ul>

      <h2 id="wilds" className="section-title section-title--spaced">Wild cards</h2>
      {WILDS.map((card) => (
        <article key={card.id} className="how-card" aria-labelledby={`h-${card.id}`}>
          <Card card={card} width={84} />
          <div className="card-help how-card__text">
            <h3 id={`h-${card.id}`} className="card-help__name">
              {WILD_NAMES[card.kind as keyof typeof WILD_NAMES]}
            </h3>
            <CardHelpDetails card={card} />
          </div>
        </article>
      ))}

      <h2 id="cards" className="section-title section-title--spaced">Other cards</h2>
      <p className="muted how__note">Colored cards come in red, yellow, green and blue.</p>
      {REGULAR.map((card) => (
        <article key={card.id} className="how-card" aria-labelledby={`h-${card.id}`}>
          <Card card={card} width={72} />
          <div className="card-help how-card__text">
            <h3 id={`h-${card.id}`} className="card-help__name">
              {cardHelp(card).name.replace(/^(Red|Blue|Green|Yellow) /, "")}
            </h3>
            <CardHelpDetails card={card} />
          </div>
        </article>
      ))}

      <h2 id="last" className="section-title section-title--spaced">My Last Card and Catch Last Card</h2>
      <ul className="rules">
        <li>{LAST_CARD_RULES.declare}</li>
        <li>{LAST_CARD_RULES.catch}</li>
        <li>{LAST_CARD_RULES.window}</li>
        <li>{LAST_CARD_RULES.order}</li>
      </ul>

      <h2 id="out" className="section-title section-title--spaced">Out & winning</h2>
      <ul className="rules">
        <li>{OUT_RULES.overload}</li>
        <li>{OUT_RULES.win}</li>
      </ul>
    </div>
  );
}
