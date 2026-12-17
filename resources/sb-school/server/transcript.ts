import { GRADE_ORDER, PASSING_GRADES, type ExamGrade, type SpellBoxPlayer, type SpellBoxServerApi, type SubjectDefinition } from '@spellbox/sdk';

/** A character's Hogwarts record, as an employer (or the Auror Office) sees it. */
export interface Transcript {
  citizenId: string;
  name: string;
  house: string;
  stage: string;
  year: number;
  graduatedAt: string | null;
  owls: Record<string, ExamGrade>;
  newts: Record<string, ExamGrade>;
  spells: string[];
  classes: number;
  updatedAt: string;
}

export const transcriptMigration = {
  async up(d: any) {
    await d.schema.createTable('sb_transcripts')
      .addColumn('citizen_id', 'varchar(32)', (c: any) => c.primaryKey())
      .addColumn('name', 'varchar(128)', (c: any) => c.notNull())
      .addColumn('record', 'text', (c: any) => c.notNull())
      .addColumn('updated_at', 'varchar(32)', (c: any) => c.notNull())
      .execute();
  },
};

/**
 * Keeps a copy of every character's school record in sb_transcripts, so it can be looked up when
 * they're offline: a Head of Department checking an applicant, an Auror pulling a suspect's file.
 */
export function createTranscripts(sb: SpellBoxServerApi, subjects: Record<string, SubjectDefinition>, now: () => Date) {
  const db = sb.database.db;
  const log = sb.logger('sb-school');
  const label = (id: string) => subjects[id]?.label ?? id;

  const attended = async (citizenId: string) => {
    const rows: { n: number | string }[] = await db.selectFrom('sb_attendance').select((eb: any) => eb.fn.countAll().as('n')).where('citizen_id', '=', citizenId).execute();
    return Number(rows[0]?.n ?? 0);
  };

  const of = async (p: SpellBoxPlayer): Promise<Transcript> => {
    const s = p.data.school;
    return {
      citizenId: p.citizenId,
      name: `${p.data.charinfo.firstName} ${p.data.charinfo.lastName}`,
      house: s.house,
      stage: p.data.stage,
      year: s.year,
      graduatedAt: s.graduatedAt ?? null,
      owls: { ...s.owls },
      newts: { ...s.newts },
      spells: [...(p.metadata.get<string[]>('spells') ?? [])],
      classes: await attended(p.citizenId),
      updatedAt: now().toISOString(),
    };
  };

  /** Writes the current record for a character in play. */
  const save = async (p: SpellBoxPlayer) => {
    const t = await of(p);
    const row = { name: t.name.slice(0, 128), record: JSON.stringify(t), updated_at: t.updatedAt };
    const done = await db.updateTable('sb_transcripts').set(row).where('citizen_id', '=', t.citizenId).execute();
    if (!Number(done[0]?.numUpdatedRows ?? 0)) await db.insertInto('sb_transcripts').values({ citizen_id: t.citizenId, ...row }).execute();
  };
  // One write at a time per character, always from their latest state, so two quick changes
  // (loading in, then an exam) can't race each other into a duplicate row.
  const queue = new Map<string, Promise<void>>();
  const later = (p: SpellBoxPlayer) => {
    const id = p.citizenId;
    const run = (queue.get(id) ?? Promise.resolve())
      .then(() => save(sb.getPlayerByCitizenId(id) ?? p))
      .catch((e: unknown) => log.error('transcript write failed', e));
    queue.set(id, run);
    run.then(() => { if (queue.get(id) === run) queue.delete(id); });
  };

  for (const event of ['player:loaded', 'player:sorted', 'player:examRecorded', 'player:yearAdvanced', 'player:graduated', 'player:spellLearned', 'player:stageChanged'] as const) {
    sb.on(event, (p: SpellBoxPlayer) => later(p));
  }

  const api = {
    save: later,

    /** The record of anyone, in play or not. Null for a citizen id nobody has. */
    async get(citizenId: string): Promise<Transcript | null> {
      const online = sb.getPlayerByCitizenId(citizenId);
      if (online) return of(online);
      const rows: { record: string }[] = await db.selectFrom('sb_transcripts').select('record').where('citizen_id', '=', citizenId).execute();
      return rows[0] ? JSON.parse(rows[0].record) as Transcript : null;
    },

    /** Lines for chat (and the record card), in the reader's language. */
    describe(
      t: Transcript,
      tr: (key: string, vars?: Record<string, string | number>) => string = (key) => key,
      subject: (id: string) => string = label,
      house: (h: string) => string = (h) => h,
    ): { title: string; subtitle: string; lines: [string, string][] } {
      const grades = (g: Record<string, ExamGrade>) => Object.entries(g)
        .sort((a, b) => GRADE_ORDER.indexOf(a[1]) - GRADE_ORDER.indexOf(b[1]))
        .map(([id, grade]) => `${subject(id)} ${grade}`).join(' · ');
      const passes = (g: Record<string, ExamGrade>) => Object.values(g).filter((x) => PASSING_GRADES.includes(x)).length;
      const status = t.stage === 'student' ? tr('transcript.student', { year: t.year }) : t.graduatedAt ? tr('transcript.left', { date: t.graduatedAt.slice(0, 10) }) : tr('transcript.never');
      return {
        title: tr('transcript.title'),
        subtitle: `${t.name} · ${house(t.house)} · ${status}`,
        lines: [
          [tr('transcript.owls', { count: passes(t.owls) }), grades(t.owls) || tr('transcript.noneSat')],
          [tr('transcript.newts', { count: passes(t.newts) }), grades(t.newts) || tr('transcript.noneSat')],
          [tr('transcript.spells'), t.spells.join(', ') || tr('transcript.noneYet')],
          [tr('transcript.classes'), String(t.classes)],
        ],
      };
    },
  };
  return api;
}

export type Transcripts = ReturnType<typeof createTranscripts>;
