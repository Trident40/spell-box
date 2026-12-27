/*
 * The seven working jobs that come with the task routes. They are part of sb-core's default
 * jobs.json, so a fresh server has them. A server set up before they existed already has its own
 * jobs.json, which sb-core never rewrites: for those, sb-jobs writes the ones still missing to
 * config/jobs-to-add.json, ready to paste in.
 *
 * Wages are per paycheck, like every job. Most of what these jobs earn is the piece-work on top.
 */
export const WORKING_JOBS: Record<string, { label: string; dutyRequired: boolean; open: boolean; requires: { stage: 'graduate' }; grades: Record<string, { label: string; pay: string; isBoss?: boolean }> }> = {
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
