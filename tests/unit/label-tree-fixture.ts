import type { LabelNode } from '~/domain/label-tree';
import type { ClassificationSchema } from '~/domain/task-schema';

const node = (id: string, name: string, children?: LabelNode[]): LabelNode => ({
  id,
  name,
  ...(children ? { children } : {}),
});

/** Two branches with an "Other" each, one of them three levels deep, and a label at the top. */
export const TREE: LabelNode[] = [
  node('shoes', 'Shoes', [
    node('boots', 'Boots', [node('chelsea', 'Chelsea'), node('hiking', 'Hiking')]),
    node('sandals', 'Sandals'),
    node('shoes_other', 'Other'),
  ]),
  node('bags', 'Bags', [node('totes', 'Totes'), node('bags_other', 'Other')]),
  node('none', 'Nothing of these'),
];

export const treeSchema = (
  more: { labels?: LabelNode[]; multiple?: boolean; stopAtBranch?: boolean } = {},
) =>
  ({
    kind: 'text_classification',
    textField: 'text',
    labels: TREE,
    multiple: false,
    ...more,
  }) as Extract<ClassificationSchema, { kind: 'text_classification' }> & { labels: LabelNode[] };

export const pick = (...labels: string[]) => ({ labels });
