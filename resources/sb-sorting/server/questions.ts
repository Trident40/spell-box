/** The Sorting Hat's questions, for `mode: "quiz"`. Written to config/questions.json on first boot. */
const lean = (g: string, h: string, r: string, s: string) => [
  { text: g, houses: { Gryffindor: 1 } },
  { text: h, houses: { Hufflepuff: 1 } },
  { text: r, houses: { Ravenclaw: 1 } },
  { text: s, houses: { Slytherin: 1 } },
];

export const defaultQuestions = [
  {
    id: 'door',
    question: "A locked door stands at the end of a corridor you've never seen before. What do you do?",
    answers: lean(
      'Try the handle. Doors are for opening.',
      "Fetch a friend first. It'll be better with two.",
      'Study the lock until you understand it.',
      "Find out who holds the key, and what they'd want for it.",
    ),
  },
  {
    id: 'called',
    question: 'Which would you least like to be called?',
    answers: lean('A coward', 'Unkind', 'Ignorant', 'Ordinary'),
  },
  {
    id: 'blame',
    question: 'A classmate is being blamed for something you did. What now?',
    answers: lean(
      'Own up at once, in front of everyone.',
      'Own up, then help put it right.',
      'Work out a way to clear them that harms nobody.',
      "Clear their name quietly. They'll owe you one.",
    ),
  },
  {
    id: 'table',
    question: 'Four things sit on a table. Which do you reach for?',
    answers: lean(
      'A sword with a nicked blade',
      'A warm loaf, enough to share',
      'A book with no title',
      'A silver ring that fits perfectly',
    ),
  },
  {
    id: 'evening',
    question: 'You have a free evening at the castle. Where are you?',
    answers: lean(
      "Out on the grounds, where you shouldn't be",
      'Down in the kitchens with friends',
      'In the library, at the far end of it',
      'Wherever the interesting people are talking',
    ),
  },
  {
    id: 'remembered',
    question: 'What would you most like people to say of you one day?',
    answers: lean(
      'They never backed down.',
      'They never let anyone down.',
      'They never stopped asking why.',
      'They never settled for less.',
    ),
  },
  {
    id: 'spell',
    question: 'You find a spell nobody has cast in a century. What do you do with it?',
    answers: lean(
      'Try it out. How else would you know?',
      "Show a professor, in case it's dangerous.",
      'Learn how it works before anything else.',
      "Keep it to yourself until it's useful.",
    ),
  },
  {
    id: 'road',
    question: 'Which road do you take?',
    answers: lean(
      'The steep one over the cliffs',
      'The well-worn one through the village',
      'The winding one past the ruins',
      'The shortest one, whatever it runs through',
    ),
  },
];
