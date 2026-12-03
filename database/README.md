# CSS database

A database where CSS does the work. You describe tables and fields in one file, and the build
makes a page. On that page, CSS adds, changes and removes rows, checks every rule, and refuses
clicks that break one. There is no JavaScript in the page.

**[Try the library example](https://naelissegal.github.io/css-crud/database/library/library.xhtml)**
in Chrome, or open `database/library/library.xhtml`. It has two tables, authors and books, and
each book refers to its author.

It runs on the same engine as the chess example (`engine/`), so it works the same way underneath:
the page remembers clicks, and CSS works out the data from them. It has the same limits too (see
below).

## What it does

- **Tables and rows.** Each table has a fixed number of rows. Each row gets a serial number (#)
  when it's added, and that number is never given out again.
- **Fields.** Text (letters and spaces) or whole numbers. You type with on-screen keys.
- **Create, read, update, delete.** Each table has a draft row. **Add** puts the draft into the
  first free row. Click a row to copy it into the draft, then **Save** your changes or **Remove**
  the row.
- **Rules.** A field can be required (can't be empty) or unique (no two rows the same). Numbers
  have a maximum and text has a maximum length.
- **References between tables.** A field can name a row of another table by its serial number.
  You can't add or save a row that names a row that isn't there, and you can't remove a row that
  another row still names. The table shows the named row's text (a join).
- **Queries.** **Find** shows only the rows that match the draft (text matches when it starts
  with what you typed). **Sort** orders the table by each field in turn. A number field can have
  a total in the table's footer.
- **Transactions.** One click is one transaction: it all happens, or none of it does. When a
  click breaks a rule, nothing changes and the page says which rule. Take back undoes the last
  click.
- **A change log.** The page counts every add, save and remove, and lists the latest ones.

The build script writes out the CSS. It doesn't work out any data, rules or answers. That
happens in the stylesheet while you use the page.

## Making your own

A database is one folder with a `game.mjs` that describes it. For example, from
`library/game.mjs`:

```js
tables: [
  { name: 'authors', rows: 8, fields: [
    { name: 'name', type: 'text', length: 10, required: true, unique: true },
    { name: 'born', max: 2100 },
  ] },
  { name: 'books', rows: 16, fields: [
    { name: 'title', type: 'text', length: 14, required: true },
    { name: 'author', ref: 'authors', required: true },
    { name: 'year', max: 2100 },
    { name: 'copies', max: 99, total: true },
  ] },
],
```

`start` gives the starting rows. Then build it from the repo root:

    node database/build.mjs database/library

This writes the folder's `rules.css` (the rules), `view.css` (the screen), `page.xhtml` (the page
template) and `data.css` (the starting data), then runs the engine's build to make the page.

## Limits

- **Space is set when you build.** Each table has a fixed number of rows (up to 64). The library
  page has 400 prepared clicks. Typing uses a click per letter, so they go quickly. Take back gives
  a click back.
- **Values.** Whole numbers from 0 to 99,999 (0 counts as empty), and text of A to Z and spaces,
  up to 24 letters.
- **Saving works, but a reload starts again.** A saved copy of the page's live HTML keeps the
  data. A reload loads the original page.
- **Each copy of the page has its own data.** There is no network or shared database.
- **Chrome only.** It needs recent CSS (tested on Chrome 158).
- **Not here yet:** several changes in one click (all or nothing together), reading back the
  whole history of a row, and totals grouped by a field. An earlier, game-specific version of
  this database had them, so they're possible with this engine.

## Tests

`tools/test.mjs` plays the page in headless Chrome and checks it against `tools/model.mjs`, a
plain JavaScript version of the same database. After every click it compares every stored value,
the refusal the page gives, which rows each table shows and in what order, and that each row's
button sits on its row. It hits every refusal, then makes random clicks, then checks a take back,
saving and reopening the page, and a hand-edited data sheet.

    node database/tools/test.mjs database/library [random clicks] [seed]

Last run: 374 clicks, 0 wrong. A click took about 40 ms to work out (median, on a Mac).
