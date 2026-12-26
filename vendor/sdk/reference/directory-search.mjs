import {directorySearch} from '@yourworkspace/client/directory-search';

const people = [
  {displayName:'Мария',fullName:'Мария Орлова',nickname:'Masha',username:'maria.orlova',city:'Рига'},
  {displayName:'Павел',fullName:'Павел Невский',username:'pavel.nevsky',city:'Рига'},
];
const query = process.argv[2] ?? '@maria';
const city = process.argv[3] ?? '';
// Use the authorized projection returned to this viewer by the product.
const rows = people
  .filter(person => !city || person.city === city)
  .filter(directorySearch(query));
console.log(rows.map(person => person.displayName).join('\n'));
