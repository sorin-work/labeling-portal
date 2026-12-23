import { existsSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { BUILTIN_TEMPLATES } from '~/domain/builtin-templates';
import { parseImport } from '~/domain/import';
import { labelIds, labelNames } from '~/domain/label-tree';
import { pictureHosts, renderMarkdown } from '~/domain/markdown';
import { imageFields } from '~/domain/task-schema';
import { readTemplateFile, writeTemplateFile } from '~/domain/template-file';

describe('the templates that come with the app', () => {
  it('has the ones the roadmap asked for, one for conversations and one with a tree of labels, each with a name of its own', () => {
    expect(BUILTIN_TEMPLATES.map((t) => t.name)).toEqual([
      'Chat response rating',
      'Conversations with an assistant',
      'Comparison of two models',
      'Ranking of several responses',
      'Content moderation',
      'Fields of an invoice',
      'Image quality',
      'Named entities in news',
      'Product categories',
      'Sentiment of reviews',
      'Objects in street scenes',
    ]);
    expect(new Set(BUILTIN_TEMPLATES.map((t) => t.ref)).size).toBe(BUILTIN_TEMPLATES.length);
  });

  for (const template of BUILTIN_TEMPLATES) {
    describe(template.name, () => {
      const { setup, examples } = template;

      it('is read back unchanged by the parser of template files', () => {
        const read = readTemplateFile(new TextEncoder().encode(writeTemplateFile(template)));
        expect(read).toEqual({
          ok: true,
          template: { name: template.name, description: template.description, setup },
        });
      });

      it('has rows that import into it, with pictures that exist', () => {
        const result = parseImport(JSON.stringify(examples), 'JSON', setup.schema);
        expect(result.errors).toEqual([]);
        expect(result.rows.length).toBeGreaterThanOrEqual(1);
        expect(result.rows.length).toBeLessThanOrEqual(2);
        for (const row of examples) {
          for (const field of imageFields(setup.schema)) {
            expect(existsSync(`public${row[field]}`), String(row[field])).toBe(true);
          }
        }
      });

      it('has instructions worth reading, without outside pictures', () => {
        expect(setup.instructions.length).toBeGreaterThan(600);
        expect(renderMarkdown(setup.instructions)).toMatch(/^<h1>/);
        expect(pictureHosts(setup.instructions)).toEqual([]);
        // the labels annotators choose from are explained
        if ('labels' in setup.schema) {
          const { labels } = setup.schema;
          for (const id of labelIds(labels)) {
            expect(setup.instructions).toContain(labelNames(labels, id).at(-1));
          }
        }
        if (setup.schema.kind === 'conversation') {
          for (const tag of setup.schema.tags) expect(setup.instructions).toContain(tag);
        }
      });

      it('has review settings that can work', () => {
        expect(setup.reviewRequired).toBe(true);
        expect(setup.reviewSamplePercent).toBeGreaterThan(0);
        // agreement needs somebody to agree with
        if (setup.agreementThreshold !== null) expect(setup.overlap).toBeGreaterThan(1);
        // a new project has no test and no gold tasks yet
        expect(setup.qualificationRequired).toBe(false);
        expect(setup.goldEvery).toBeNull();
      });
    });
  }
});
