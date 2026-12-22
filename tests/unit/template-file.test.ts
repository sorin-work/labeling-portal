import { describe, expect, it } from 'vitest';

import { pictureHosts } from '~/domain/markdown';
import { USUAL_SETUP } from '~/domain/project-setup';
import { SCHEMA_TEMPLATES } from '~/domain/task-schema';
import {
  MAX_TEMPLATE_BYTES,
  readTemplateFile,
  readTemplateLabel,
  setupPictureHosts,
  templateFileName,
  writeTemplateFile,
} from '~/domain/template-file';

const template = {
  name: 'Ticket triage',
  description: 'Where a ticket goes',
  setup: { ...USUAL_SETUP, schema: SCHEMA_TEMPLATES.text_classification },
};
const good = JSON.parse(writeTemplateFile(template));
const read = (value: unknown) =>
  readTemplateFile(
    new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
  );
const problems = (value: unknown) => {
  const result = read(value);
  return result.ok ? [] : result.problems;
};

describe('template files', () => {
  it('come back as they were written, with a byte order mark too', () => {
    expect(read(good)).toEqual({ ok: true, template });
    expect(read(`\ufeff${JSON.stringify(good)}`)).toEqual({ ok: true, template });
  });

  it('write nothing but the settings, whatever else is on the object', () => {
    const more = { ...template, id: 't1', orgId: 'o1' };
    const text = writeTemplateFile({
      ...more,
      setup: { ...template.setup, rateCents: 8, members: ['u1'] } as typeof template.setup,
    });
    expect(text).not.toMatch(/rateCents|members|o1|t1/);
  });

  it('are refused with a reason when they are something else', () => {
    expect(problems('')).toEqual(['The file is empty.']);
    expect(problems('id,text\n1,x')).toEqual(['The file is not JSON in UTF-8.']);
    expect(problems('['.repeat(100_000))).toEqual(['The file is not JSON in UTF-8.']);
    expect(problems([])).toEqual(['The file is not a project template.']);
    expect(problems({})[0]).toContain('“format” should be');
    expect(problems(SCHEMA_TEMPLATES.ner)[0]).toContain('the schema of a task page');
    expect(problems({ ...good, version: 2 })[0]).toContain('from a newer version of the app');
    expect(problems({ ...good, version: '1' })[0]).toContain('no format version this app reads');
    const large = readTemplateFile(new Uint8Array(MAX_TEMPLATE_BYTES + 1).fill(32));
    expect(large).toMatchObject({ ok: false, problems: ['Template files can be at most 2 MB.'] });
    const notUtf8 = readTemplateFile(new Uint8Array([0x22, 0xff, 0x22]));
    expect(notUtf8).toMatchObject({ ok: false, problems: ['The file is not JSON in UTF-8.'] });
  });

  it('are refused as a whole for one wrong setting or unknown key, with all of them named', () => {
    expect(
      problems({
        ...good,
        name: 'x',
        budget: 100,
        settings: { ...good.settings, overlap: 99, payMode: 'HOURLY' },
      }),
    ).toEqual([
      'budget: is not known here',
      'name: Give the template a name of at least 3 characters',
      expect.stringContaining('payMode: is never part of a template file'),
      'overlap: Annotators per task must be at most 10',
    ]);
    expect(problems({ ...good, settings: undefined })).toEqual(['settings: is missing']);
    expect(problems({ ...good, overlap: 2 })).toEqual(['overlap: belongs in the settings']);
    expect(problems({ ...good, description: 5 })).toEqual(['description: must be a text']);
  });

  it('list only the first problems and count the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i]));
    const result = read({ ...good, ...many });
    expect(result).toMatchObject({ ok: false, more: 25 });
    expect(problems({ ...good, ...many })).toHaveLength(15);
  });
});

describe('readTemplateLabel', () => {
  it('trims, and asks for a name of a sensible length', () => {
    expect(readTemplateLabel('  Ticket \n triage ', undefined)).toEqual({
      ok: true,
      value: { name: 'Ticket triage', description: '' },
    });
    expect(readTemplateLabel(null, 'x'.repeat(501))).toMatchObject({
      ok: false,
      errors: { name: expect.any(String), description: expect.any(String) },
    });
    expect(readTemplateLabel('x'.repeat(121), '').ok).toBe(false);
    expect(readTemplateLabel('abc\u0000', '').ok).toBe(false);
  });
});

describe('pictures from other sites', () => {
  it('are found in every way Markdown has to write one', () => {
    expect(
      pictureHosts(
        '![a](https://b.example/x.png) ![r][1] ![own](/demo/street-1.svg) [link](https://no.example)\n\n- ![deep](//c.example/y.png)\n\n[1]: http://a.example/z.png',
      ),
    ).toEqual(['a.example', 'b.example', 'c.example']);
    expect(pictureHosts('![x](javascript:alert(1)) <img src="https://d.example/x">')).toEqual([]);
  });

  it('are looked for in the notes of a form as well', () => {
    const setup = {
      ...template.setup,
      instructions: '![a](https://a.example/x.png)',
      schema: {
        ...SCHEMA_TEMPLATES.form,
        components: [
          { id: 'n', type: 'note' as const, markdown: '![b](https://b.example/x.png)' },
          ...SCHEMA_TEMPLATES.form.components,
        ],
      },
    };
    expect(setupPictureHosts(setup)).toEqual(['a.example', 'b.example']);
  });
});

describe('templateFileName', () => {
  it('is plain letters, never empty and never a path', () => {
    expect(templateFileName('Chat: réponses "2027"/x')).toBe('chat-reponses-2027-x.template.json');
    expect(templateFileName('対話')).toBe('project.template.json');
  });
});
