import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { validateAnswer } from '~/domain/answers';
import { parseTaskSchema, requiredFields } from '~/domain/task-schema';

import { DEMO_TASKS } from '../../site/app/demo-tasks';

describe('the demo on the product site', () => {
  it.each(DEMO_TASKS)('$tab: the app would take this project and task', (task) => {
    expect(parseTaskSchema(task.schema)).toEqual({ ok: true, schema: task.schema });
    for (const field of requiredFields(task.schema)) expect(task.data).toHaveProperty([field]);
    if (task.start) expect(validateAnswer(task.schema, task.data, task.start).ok).toBe(true);
  });

  it('brings its own picture', () => {
    const picture = DEMO_TASKS.find((task) => task.schema.kind === 'bbox')?.data.image;
    expect(existsSync(`site/public${String(picture)}`)).toBe(true);
  });
});
