// An example database: a small library. Two tables, and each book refers to its author.
// Change this schema and run `node database/build.mjs database/library` to make a new page.
import { database } from '../db.mjs';

export default database({
  id: 'library',
  title: 'CSS Library',
  subtitle: 'a database kept by the stylesheet: every add, change, removal and refusal is worked out in CSS',
  tables: [
    { name: 'authors', label: 'Authors', rows: 8, fields: [
      { name: 'name', type: 'text', length: 10, required: true, unique: true },
      { name: 'born', max: 2100 },
    ] },
    { name: 'books', label: 'Books', rows: 16, fields: [
      { name: 'title', type: 'text', length: 14, required: true },
      { name: 'author', ref: 'authors', required: true },
      { name: 'year', max: 2100 },
      { name: 'copies', max: 99, total: true },
    ] },
  ],
  start: {
    authors: [
      { name: 'AUSTEN', born: 1775 },
      { name: 'TOLSTOY', born: 1828 },
      { name: 'ACHEBE', born: 1930 },
    ],
    books: [
      { title: 'EMMA', author: 1, year: 1815, copies: 3 },
      { title: 'PERSUASION', author: 1, year: 1817, copies: 2 },
      { title: 'ANNA KARENINA', author: 2, year: 1878, copies: 1 },
      { title: 'ARROW OF GOD', author: 3, year: 1964, copies: 2 },
    ],
  },
  history: { stretch: 20, stretches: 20 },
});
