# CSS CRUD

The aim of this repo is to do CRUD (create, read, update and delete data) in CSS.

**There is a database that works: [`database/`](database/).** You describe tables and fields in one
file, and the build makes a page where CSS adds, changes and removes rows, keeps the rules
(required and unique fields, references between tables) and refuses clicks that break them.
[Try the library example](https://naelissegal.github.io/css-crud/database/library/library.xhtml)
in Chrome.

Underneath, everything here works the same way. The page is built in advance with a fixed number
of empty slots for clicks. Each click opens a `<details>` element, and CSS works out the current
data from which ones are open. The data lives only in the open page: a reload starts again, and how
much it can hold is set when the page is built.

The rest of this README is about the engine, with chess as the example.

**[Play the chess demo](https://naelissegal.github.io/css-crud/chess/chess.html)** in Chrome, or
download this repo (Code > Download ZIP) and open `chess/chess.html`. It needs a recent version (tested on Chrome 158) and this code doesn't work in Firefox or Safari,
although it can with different code that's less clean (not in this repo).

The stylesheet works out all the rules of chess, including castling, en passant, promotion and
every draw. You can play two players on one screen, or against the computer, which is CSS too.
It's about 1200 to 1300 Elo, measured against Stockfish's limited-strength settings, so that isn't
a human rating.

## What CRUD means here

The page keeps a list of clicks: each one opens a `<details>` element. CSS works out the current data
from that list, and decides which clicks count. This is like event sourcing, where an app saves a
list of changes and works out its data from them. The difference is that event sourcing usually only
adds to the list. Here, Take back removes the last change, like undo.

| | In the engine | In chess |
|---|---|---|
| **Create** | a turn adds data | a move is added to the game |
| **Read** | the page shows the newest turn's data | you see the board |
| **Update** | a turn changes data | a piece changes square |
| **Delete** | a turn clears data, or you close the last `<details>` to remove that turn | a captured piece is gone, or you take a move back |

**The turns are made in advance, but the answers aren't.** They're empty slots, ready for clicks. New
chess positions and the computer's moves aren't stored in the page. CSS works them out as you play.

**A new click doesn't replay everything.** Each turn starts with the data from the turn before it.
When you open a saved page, CSS works the data out again from the saved clicks.

## How it works

**Memory.** The page is a long row of turns. Each turn has one `<details>` element for each thing
you can click. Clicking one opens it, and it stays open. Which ones are open is all the page
remembers.

**Turns.** Each turn gets the data from the turn before it as CSS custom properties. It sees which
`<details>` is open, works out the new data and passes it on. If the rules don't allow the click,
its `<details>` still opens, but the data doesn't change and no turn is used. The next click in that
turn replaces it.

**Long games.** Turns are nested, and Chrome limits how deep HTML can nest. So every 100 turns, the
data is turned into the sizes of invisible boxes. The next 100 turns read those sizes using anchor
positioning and container units, and turn them back into data.

## Using it for other things

The engine doesn't know anything about chess. It can run other things that work like this:

    old data + a click = new data

That could be another game, a to-do list or a stock list. You choose:

1. **The data:** a list of whole numbers, each with a maximum.
2. **The clicks:** how many different things can be clicked.
3. **The rules:** CSS that says whether a click is allowed, and what the new data is.
4. **The view:** CSS that shows the data.

For example, here is one row of a stock list. `--used` is whether the row exists, and `--qty` is
how many there are. Click 1 creates the row, click 2 adds one and click 3 deletes the row.

In `game.mjs`:

```js
actions: 3,
fields: [
  { name: 'used', max: 1 },
  { name: 'qty', max: 99 },
],
```

In `rules.css`:

```css
.r {
  /* which click was it? each is 1 or 0 */
  --add:    calc(1 - min(1, abs(var(--k) - 1)));
  --change: calc(1 - min(1, abs(var(--k) - 2)));
  --remove: calc(1 - min(1, abs(var(--k) - 3)));

  /* is it allowed? */
  --legal: calc(
    var(--add) * (1 - var(--used)) +
    var(--change) * var(--used)
      * min(1, 99 - var(--qty)) +
    var(--remove) * var(--used));

  /* the new data */
  --used-new: calc(
    var(--used) + var(--add) - var(--remove));
  --qty-new: calc(
    (var(--qty) + var(--add) + var(--change))
    * (1 - var(--remove)));
}
```

These are the main parts, not a whole app. You also need starting values, a page template and a
view. Copy how `chess/games/chess` does it, then build it with Node:

    node engine/build.mjs chess/games/chess

**Text works too.** Store each letter as a number (A is 1, B is 2 and so on), make on-screen keys
the clicks, and show the letters with a CSS counter. We tested this with a name of up to 8 letters,
including backspace, take back, and reopening a copy of the live page's HTML.

More rows means more fields. A rule can also use several rows at once, such as adding up a total.
The comment at the top of `engine/engine.css` lists everything rules can use.

## What the build script does

CSS can't make new HTML elements, so all the turns have to be in the page from the start.
`build.mjs` writes out those turns, the starting data, and the CSS that stores the data and passes
it along. It doesn't work out any chess moves or rules. Some long, repetitive parts of `rules.css`
were also written out with a script. The CSS works out the game while you play.

The build replaces `data.css` and `state.css`. You can change the starting position in `data.css`
without building again, but a full build will replace your changes. Add `--page-only` to keep them.

## Limits

- **You choose how much space there is.** CSS can't add to the page, so you set the number of turns
  and the amount of data when you build it. Chess has 600 turns, enough for about 300 moves, counting
  each player's moves separately. Taking back a turn lets you use it again.
- **Data is stored as whole numbers** from -999,999 to 999,999. Each one can have up to 1,000,000
  different values.
- **Input is clicks**, including on-screen keys. CSS can't read what's typed in a normal text box.
- **Saving works, but a reload starts again.** The open `<details>` elements hold the data, so a
  saved copy of the page's live HTML keeps it. We tested this by reopening a copy, not through
  Chrome's Save menu. There, use "Webpage, Complete". "HTML Only" and "Single File" aren't expected
  to keep the data. A reload loads the original page, where they're all closed.
- **Keeping data after a reload is easy to add, but not with CSS alone.** A few lines of JavaScript
  can remember which `<details>` are open and open them again. CSS still does everything else. We
  tested this with chess, including after a take back. It's not included, so the page has no
  JavaScript. To add it, you'd also need to change the page's security rule, which blocks scripts.
- **There is no network or shared database.** Each copy of the page has its own data.
- **More rules and data make it slower.** The chess computer usually takes about 0.1 seconds to
  reply. The slowest reply we saw took about 1.4 seconds.

## Files

- `database/`: the database (see its README)
- `engine/`: the engine, the page's basic styles and the build script
- `chess/chess.html`: the game
- `chess/games/chess/rules.css`: the rules of chess and the computer player
- `chess/games/chess/eval.css`: the numbers the computer uses to choose moves
- `chess/games/chess/data.css`: the starting position
- `chess/games/chess/view.css`: how the board looks
- `chess/games/chess/game.mjs` and `page.html`: what the build script uses to make the page
- `chess/games/chess/state.css` and `chess/chess.channel.css`: written by the build script

Inspired by Pascal Thormeier's
[CSS as the backend](https://dev.to/thormeier/dont-try-this-at-home-css-as-the-backend-what-3oih).
