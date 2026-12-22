import { settingsChanges } from '~/domain/activity';
import { ENDPOINTS } from '~/domain/api-endpoints';
import { diffSchema, refusalMessage } from '~/domain/schema-diff';
import { apiRoute } from '~/lib/api.server';
import { readVersion, settingsAnswer } from '~/lib/api-settings.server';
import { apiError } from '~/lib/auth.server';
import { settingsVersion, storedSettings } from '~/models/project-settings.server';
import { projectSchema, requireProject, updateProject } from '~/models/projects.server';

const CHANGED =
  'The settings were changed since you read them, so nothing was changed. Read them again and send the change with the new ETag.';

/** GET /api/v1/projects/:projectId/settings: what the settings form holds, with its ETag. */
export const loader = apiRoute(ENDPOINTS.getSettings, async ({ current, params }) => {
  const project = await requireProject(current, params.projectId ?? '', 'manageProjects');
  const { body, headers } = settingsAnswer(project);
  return Response.json(body, { headers: { 'Cache-Control': 'no-store', ...headers } });
});

/**
 * PATCH /api/v1/projects/:projectId/settings: saves the settings form with
 * some fields changed. If-Match says which settings the caller went out from.
 * `updateProject` compares it with what is stored, under its lock, so a change
 * somebody made meanwhile is never put back.
 */
export const action = apiRoute(
  ENDPOINTS.changeSettings,
  ({ current, params }) => requireProject(current, params.projectId ?? '', 'manageProjects'),
  ({ current, body, ifMatch, once }, project) => {
    const { instructionsNote, instructionsConfirm, ...change } = body;
    const before = { ...storedSettings(project), schema: projectSchema(project) };
    const after = { ...before, ...change };
    const changed = [
      ...Object.keys(settingsChanges(before, after)),
      ...(diffSchema(before.schema, after.schema).length > 0 ? ['schema'] : []),
    ];
    type Saved = Extract<Awaited<ReturnType<typeof updateProject>>, { ok: true }>;
    return once<Saved>({
      run: async (api) => {
        const from = readVersion(ifMatch);
        // what the body leaves out comes from the settings as they were read
        // here, so they have to be the ones the caller read
        if (from !== settingsVersion(project)) return apiError(412, CHANGED);
        const saved = await updateProject(
          project.id,
          after,
          current.user.id,
          new Date(),
          { note: instructionsNote ?? '', mustConfirm: instructionsConfirm ?? false },
          { from, api },
        );
        if (saved.ok) return saved;
        return saved.changedTo !== undefined
          ? apiError(412, CHANGED)
          : apiError(409, saved.reason ?? refusalMessage(saved.breaking));
      },
      answer: (saved) => ({
        ...settingsAnswer(saved.project).body,
        changed,
        warnings: saved.changes.filter((c) => c.impact === 'warning').map((c) => c.reason),
      }),
      headers: (saved) => settingsAnswer(saved.project).headers,
    });
  },
);
