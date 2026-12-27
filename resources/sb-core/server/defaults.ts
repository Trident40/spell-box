/** Shipped defaults, written to config/*.json on first boot. Server owners edit those files, not this one. */

export const defaultCore = {
  logLevel: 'info',
  language: { default: 'en', available: ['en', 'de', 'nl', 'es', 'fr', 'it', 'hu', 'pl', 'pt', 'th', 'tr', 'no'], detect: true, choose: true },
  database: {
    driver: 'mysql',
    mysql: { host: '127.0.0.1', port: 3306, user: 'spellbox', password: 'change-me', database: 'spellbox', connectionLimit: 20 },
    sqlite: { file: 'spellbox.db' },
  },
  characters: { maxCharacters: 3, startingMoney: { purse: '20g', gringotts: 0 } },
  accounts: { login: true, pinLength: { min: 4, max: 6 }, maxAttempts: 5, lockMinutes: 15 },
  permissions: { owners: [] },
  counter: { enabled: true },
};

export const defaultItems = {
  chocolate_frog: { label: 'Chocolate Frog', weight: 50, stack: true, usable: true, consume: true, description: 'Comes with a collectable card.', category: 'food', image: 'cdn:items/sweets/wy_chocolate_frog.webp' },
  pumpkin_juice: { label: 'Pumpkin Juice', weight: 300, stack: true, usable: true, consume: true, category: 'food', image: 'cdn:items/drinks/wy_bottle_of_pumpkin_juice.webp' },
  butterbeer: { label: 'Butterbeer', weight: 400, stack: true, usable: true, consume: true, category: 'food', image: 'cdn:items/drinks/wy_bottle_of_butterbeer.webp' },
  wiggenweld_potion: { label: 'Wiggenweld Potion', weight: 200, stack: true, usable: true, consume: true, description: 'Restores health.', category: 'potion', image: 'cdn:items/potions/UI_T_WoundCleaning.webp' },
  textbook_standard_spells: { label: 'The Standard Book of Spells', weight: 900, stack: false, usable: false, consume: false, category: 'book', image: 'cdn:items/books/wy_standard_book_of_spells.webp' },
  quill: { label: 'Quill', weight: 10, stack: true, usable: false, consume: false, category: 'tool', image: 'cdn:items/writing/wy_eagle_feather_quill.webp' },
  parchment: { label: 'Parchment', weight: 5, stack: true, usable: false, consume: false, category: 'document', image: 'cdn:items/writing/wy_roll_of_parchment.webp' },
  hogsmeade_permit: { label: 'Hogsmeade Permission Slip', weight: 1, stack: false, usable: false, consume: false, category: 'document', image: 'cdn:items/writing/wy_hogsmeade_permission_form.webp' },
  apparition_licence: { label: 'Apparition Licence', weight: 1, stack: false, usable: false, consume: false, category: 'document', image: 'cdn:items/writing/wy_sealed_envelope.webp' },
};

/** Wages are per paycheck. A number is Galleons; "12g 8s" style strings work too. */
export const defaultJobs = {
  unemployed: { label: 'Unemployed', grades: { '0': { label: 'Unemployed', pay: 0 } } },
  auror: {
    label: 'Auror Office', dutyRequired: true,
    requires: { stage: 'graduate', newts: { defence: 'E', charms: 'E', potions: 'E', transfiguration: 'E' } },
    grades: {
      '0': { label: 'Trainee Auror', pay: '30g' }, '1': { label: 'Auror', pay: '50g' },
      '2': { label: 'Senior Auror', pay: '70g' }, '3': { label: 'Head of the Auror Office', pay: '100g', isBoss: true },
    },
  },
  mlep: {
    label: 'Magical Law Enforcement Patrol', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Patrol Wizard', pay: '22g' }, '1': { label: 'Senior Patrol Wizard', pay: '32g' }, '2': { label: 'Patrol Captain', pay: '48g', isBoss: true } },
  },
  healer: {
    label: "St Mungo's Hospital for Magical Maladies and Injuries", dutyRequired: true,
    requires: { stage: 'graduate', newts: { potions: 'E', herbology: 'E' } },
    grades: { '0': { label: 'Trainee Healer', pay: '25g' }, '1': { label: 'Healer', pay: '45g' }, '2': { label: 'Healer-in-Charge', pay: '80g', isBoss: true } },
  },
  ministry: {
    label: 'Ministry of Magic', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: {
      '0': { label: 'Junior Ministry Clerk', pay: '18g' }, '1': { label: 'Ministry Official', pay: '30g' },
      '2': { label: 'Undersecretary', pay: '45g' }, '3': { label: 'Head of Department', pay: '65g', isBoss: true },
    },
  },
  gringotts: {
    label: 'Gringotts Wizarding Bank', dutyRequired: true, requires: { stage: 'graduate', owls: { arithmancy: 'A' } },
    grades: { '0': { label: 'Cashier', pay: '22g' }, '1': { label: 'Curse-Breaker', pay: '55g' }, '2': { label: 'Vault Overseer', pay: '85g', isBoss: true } },
  },
  apothecary: {
    label: 'Apothecary', open: true, requires: { stage: 'graduate', owls: { potions: 'A' } },
    grades: { '0': { label: 'Apprentice Potioneer', pay: '14g' }, '1': { label: 'Potioneer', pay: '24g' }, '2': { label: 'Master Potioneer', pay: '40g', isBoss: true } },
  },
  wandmaker: {
    label: 'Wandmaker', open: true, requires: { stage: 'graduate', newts: { charms: 'A' } },
    grades: { '0': { label: 'Apprentice Wandmaker', pay: '15g' }, '1': { label: 'Wandmaker', pay: '30g' }, '2': { label: 'Master Wandmaker', pay: '50g', isBoss: true } },
  },
  three_broomsticks: {
    label: 'The Three Broomsticks', open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Barmaid / Barman', pay: '10g' }, '1': { label: 'Cook', pay: '14g' }, '2': { label: 'Landlord', pay: '28g', isBoss: true } },
  },
  hogwarts_staff: {
    label: 'Hogwarts Staff', dutyRequired: true, requires: { stage: 'graduate' },
    grades: {
      '0': { label: 'Caretaker', pay: '20g' }, '1': { label: 'Professor', pay: '45g' },
      '2': { label: 'Head of House', pay: '60g' }, '3': { label: 'Headmaster', pay: '100g', isBoss: true },
    },
  },
  // Working jobs: a modest wage, and rounds of real work on top (sb-jobs' task routes, config/routes.json there).
  hogwarts_caretaker: {
    label: "Hogwarts Caretaker's Office", dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Castle Cleaner', pay: '8g' }, '1': { label: 'Under-Caretaker', pay: '12g' }, '2': { label: 'Head Caretaker', pay: '20g', isBoss: true } },
  },
  hogsmeade_sweeper: {
    label: 'Hogsmeade Village Upkeep', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Street Sweeper', pay: '7g' }, '1': { label: 'Lamplighter', pay: '10g' }, '2': { label: 'Village Warden', pay: '18g', isBoss: true } },
  },
  window_cleaner: {
    label: 'Scourgify & Shine Window Cleaners', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Bucket Carrier', pay: '7g' }, '1': { label: 'Window Cleaner', pay: '11g' }, '2': { label: 'Master Window Cleaner', pay: '18g', isBoss: true } },
  },
  greenhouse: {
    label: 'Hogwarts Greenhouses', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Greenhouse Hand', pay: '8g' }, '1': { label: 'Gardener', pay: '12g' }, '2': { label: 'Head Gardener', pay: '20g', isBoss: true } },
  },
  owl_post: {
    label: 'Hogsmeade Owl Post Office', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Parcel Runner', pay: '8g' }, '1': { label: 'Post Clerk', pay: '12g' }, '2': { label: 'Postmaster', pay: '22g', isBoss: true } },
  },
  shop_assistant: {
    label: "Hogsmeade Shopkeepers' Guild", dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Errand Runner', pay: '7g' }, '1': { label: 'Shop Assistant', pay: '11g' }, '2': { label: 'Guild Steward', pay: '20g', isBoss: true } },
  },
  creature_keeper: {
    label: 'Magical Creature Keepers', dutyRequired: true, open: true, requires: { stage: 'graduate' },
    grades: { '0': { label: 'Stable Hand', pay: '9g' }, '1': { label: 'Creature Keeper', pay: '14g' }, '2': { label: 'Head Keeper', pay: '24g', isBoss: true } },
  },
};

export const defaultGangs = {
  none: { label: 'None', grades: { '0': { label: 'None' } } },
};
