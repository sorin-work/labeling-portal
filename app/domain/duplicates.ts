/**
 * Rows of an import that are in the project already, or in the file twice.
 * Two rows are the same when what they show is the same (`content-hash.ts`).
 *
 * Gold rows and test questions are left out of this on both sides: a gold
 * task repeats another task on purpose. Nothing here says so to the person,
 * and nothing it returns points at one.
 */

/** What to do with them: take them in, leave them out, or import nothing if there are any. */
export const DUPLICATE_CHOICES = ['import', 'skip', 'stop'] as const;
export type DuplicateChoice = (typeof DUPLICATE_CHOICES)[number];

export function parseDuplicateChoice(value: unknown): DuplicateChoice | null {
  return DUPLICATE_CHOICES.find((choice) => choice === value) ?? null;
}

/** How many rows of each sort a report shows. */
export const MAX_DUPLICATE_EXAMPLES = 5;

/** A task that shows what a row shows. */
export type SameTask = { id: string; position: number; batch: string };

export type DuplicateExample = {
  line: number;
  /** the start of what the row shows */
  preview: string;
} & ({ task: SameTask } | { sameAsLine: number });

export type DuplicateCounts = {
  /** rows that are in the project already */
  inProject: number;
  /** rows that repeat an earlier row of the file and are not in the project */
  inFile: number;
  /** how many of both were left out */
  leftOut: number;
  /** false: tasks from before have not all been gone through, so there can be more */
  complete: boolean;
};

export type DuplicateReport = DuplicateCounts & {
  /** rows in the file */
  rows: number;
  /** what `line` counts */
  unit: 'line' | 'item';
  examples: DuplicateExample[];
};

export function duplicatesIn(report: Pick<DuplicateCounts, 'inProject' | 'inFile'>): number {
  return report.inProject + report.inFile;
}

/**
 * Which rows are duplicates. `hashes` has one entry per row, null for a row
 * that is not compared. The first row of the file with a text is the one that
 * counts as new. A row that is in the project and also twice in the file is
 * counted once, as in the project.
 */
export function findDuplicates(
  hashes: ReadonlyArray<string | null>,
  known: ReadonlyMap<string, SameTask>,
): Map<number, { task: SameTask } | { first: number }> {
  const found = new Map<number, { task: SameTask } | { first: number }>();
  const seen = new Map<string, number>();
  hashes.forEach((hash, row) => {
    if (hash === null) return;
    const task = known.get(hash);
    const first = seen.get(hash);
    if (task) found.set(row, { task });
    else if (first !== undefined) found.set(row, { first });
    else seen.set(hash, row);
  });
  return found;
}

/** The counts and the first few rows of each sort, for the page and the API. */
export function reportDuplicates(
  rows: ReadonlyArray<{ line: number; data: Record<string, unknown> }>,
  found: ReturnType<typeof findDuplicates>,
  options: {
    complete: boolean;
    unit: DuplicateReport['unit'];
    preview: (data: Record<string, unknown>) => string;
  },
): DuplicateReport {
  const inProject: DuplicateExample[] = [];
  const inFile: DuplicateExample[] = [];
  let ofProject = 0;
  for (const [index, same] of found) {
    if ('task' in same) ofProject += 1;
    const list = 'task' in same ? inProject : inFile;
    if (list.length >= MAX_DUPLICATE_EXAMPLES) continue;
    const { line, data } = rows[index];
    const row = { line, preview: options.preview(data) };
    list.push(
      'task' in same ? { ...row, task: same.task } : { ...row, sameAsLine: rows[same.first].line },
    );
  }
  return {
    rows: rows.length,
    inProject: ofProject,
    inFile: found.size - ofProject,
    leftOut: 0,
    complete: options.complete,
    unit: options.unit,
    examples: [...inProject, ...inFile],
  };
}

const rowsAre = (n: number) => (n === 1 ? '1 row is' : `${n.toLocaleString('en')} rows are`);

/** "4 rows are in the project already, and 2 rows are in the file more than once." */
export function describeDuplicates(report: Pick<DuplicateCounts, 'inProject' | 'inFile'>): string {
  const parts = [
    ...(report.inProject > 0 ? [`${rowsAre(report.inProject)} in the project already`] : []),
    ...(report.inFile > 0
      ? [
          report.inFile === 1
            ? '1 row repeats another row of the file'
            : `${report.inFile.toLocaleString('en')} rows repeat another row of the file`,
        ]
      : []),
  ];
  return parts.length === 0 ? 'No row is there already.' : `${parts.join(', and ')}.`;
}

/** What an import that went through says about them, after "Imported 96 tasks."; empty when there is nothing to say. */
export function duplicateNote(report: DuplicateCounts | null): string {
  if (!report) return '';
  const n = duplicatesIn(report);
  const rows = (count: number) => (count === 1 ? '1 row' : `${count.toLocaleString('en')} rows`);
  const what =
    report.leftOut > 0
      ? ` Left out ${rows(report.leftOut)} that ${report.leftOut === 1 ? 'was' : 'were'} there already.`
      : n > 0
        ? ` Took in ${rows(n)} that ${n === 1 ? 'was' : 'were'} there already.`
        : '';
  return `${what}${report.complete ? '' : ' Not every older task could be compared yet.'}`;
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The counts as a batch keeps them, or null when it has none. */
export function readDuplicateCounts(value: unknown): DuplicateCounts | null {
  if (typeof value !== 'object' || value === null) return null;
  const { inProject, inFile, leftOut, complete } = value as Record<string, unknown>;
  if (!isCount(inProject) || !isCount(inFile) || !isCount(leftOut)) return null;
  return { inProject, inFile, leftOut, complete: complete === true };
}
