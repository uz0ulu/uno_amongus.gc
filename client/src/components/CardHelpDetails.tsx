import type { Card as CardData } from "@gc/shared";
import { cardHelp } from "../lib/cardHelp";

/** The rules for one card, as labelled lines. Used by the in-game help and How to play. */
export function CardHelpDetails({ card }: { card: CardData }) {
  const help = cardHelp(card);
  const rows: [string, string | undefined][] = [
    ["What it does", help.does],
    ["When it can be played", help.when],
    ["Choosing a color", help.color],
    ["Draw stacks", help.stack],
    ["Next player", help.next],
    ["Two players", help.twoPlayer],
  ];
  return (
    <dl className="card-help__rows">
      {rows
        .filter((row): row is [string, string] => Boolean(row[1]))
        .map(([label, text]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
    </dl>
  );
}
