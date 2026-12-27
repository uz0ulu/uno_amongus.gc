# SpiteDeck: house rules

2–10 players. One 129-card deck for 2–6 players; two combined decks (258) for 7–10.

## Deck (one copy)

| Card | Per color | Total | Effect |
|---|---|---|---|
| 0 | 1 | 4 | |
| 1–9 | 2 each | 72 | |
| Skip | 2 | 8 | Next player loses their turn |
| Reverse | 2 | 8 | Flips direction; with 2 players acts as Skip |
| +2 | 2 | 8 | Starts or adds to a draw stack |
| +4 | 1 | 4 | Starts or adds to a draw stack |
| Shield | 1 | 4 | On a stack: cancels it. Otherwise a plain colored card |
| Sweep | 1 | 4 | Also discards every other card of its color from your hand |
| Wild | – | 4 | Choose a color |
| Wild Reverse +4 | – | 4 | Adds 4, reverses direction (the stack goes to the player on your other side) and sets the color. With 2 players the stack goes to your opponent and you do **not** play again |
| Wild +6 | – | 3 | Adds 6 and sets the color |
| Wild +10 | – | 2 | Adds 10 and sets the color; goes on any stack |
| Wild Relay | – | 4 | Sets the color. On a stack: passes it on unchanged (same total, same minimum). Otherwise swaps one random card with a player you choose (no swap if it's your last card) |

## Turns

- Play a card matching the current color or the top card's number/symbol, or any wild. Every wild sets the color. A standard Wild can't be played on a draw stack; Wild Reverse +4, Wild +6, Wild +10 and Wild Relay can (see below).
- Drawing: each press of Draw takes exactly one card from the shuffled draw pile. Nothing is played automatically.
  - If the drawn card can't be played, it is still your turn and you may draw again.
  - If it can be played, Draw is locked and you must play that card yourself (choosing a color for a wild).
  - If the draw pile and discard pile are both exhausted, your turn passes.
  - Facing a draw stack, Draw N takes the whole penalty and ends your turn.
- Facing a draw stack you may add a draw card of **equal or higher value than the most recent draw card** (not the running total), in any color; play Shield (cancels the whole stack, and play continues in the Shield's color); play Wild Relay (passes the stack on with the same total and the same minimum); or take the whole stack and end your turn.
  - Draw values: +2 = 2; +4 and Wild Reverse +4 = 4; Wild +6 = 6; Wild +10 = 10.
  - Example: after +2, +2, +2 (total 6) a +2 is still allowed; after a Wild +6, only Wild +6 or Wild +10.

## Last card

When you drop to one card, press **My Last Card**. You may also press it in advance while holding two cards on your turn; it takes effect when you reach one.

- **Catch Last Card** is enabled all game. It opens a list of every opponent holding exactly one card who hasn't declared; you must choose one yourself. Nothing is caught or queued automatically. With nobody eligible it shows a short message.
- A successful catch makes the target draw exactly 2 cards.
- You stay catchable for as long as you hold one undeclared card: until you declare, pick up cards, are eliminated, or the round ends. There is no time limit and **no automatic penalty**: only a catch costs cards.
- Declarations and catches are applied in the order the server receives them. Whichever arrives first wins; later ones do nothing, so a penalty is never applied twice. Nothing applies after the round ends.
- Bots follow the same rules with human-like reaction times: they never catch anyone sooner than 1.3 s after that player reaches one card (hard bots 1.3–2.6 s, easy bots 2.2–5 s and only sometimes). Easy bots also forget to declare more often.

## End of round

- Emptying your hand wins immediately, whatever the last card was.
- **Overload:** holding 20 or more cards eliminates you for the round; your cards are shuffled into the draw pile. The last player standing wins.
- Each round win adds one session win. Seats stay the same for the next round.

## Turn timer

The host picks Off, 7, 10 or 15 seconds per turn (10 by default), in the lobby or when starting Play with Bots. The clock starts when your turn starts. Drawing a card doesn't restart or extend it. Rooms and preferences saved with the old 30- or 60-second timers switch to 15 seconds.

## Absent players

If the turn timer runs out or a player disconnects, a bot plays that turn using only what that player can see. A disconnected player keeps their seat and hand.
