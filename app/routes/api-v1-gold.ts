import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, badBody, otherMethods } from '~/lib/api.server';
import { setGoldAnswers, type GoldSet } from '~/models/gold-answers.server';
import { requireProject } from '~/models/projects.server';

export const loader = otherMethods(ENDPOINTS.setGold.path);

/** POST /api/v1/projects/:projectId/gold: the expected answers of tasks, all of them or none. */
export const action = apiRoute(
  ENDPOINTS.setGold,
  ({ current, params }) => requireProject(current, params.projectId ?? '', 'manageProjects'),
  ({ current, body, once }, project) =>
    once<GoldSet>({
      run: async (api) => {
        const { answers, reason } = body;
        const set = await setGoldAnswers(project.id, answers, reason, current.user.id, api);
        return set.ok ? set.tasks : badBody(set.errors, set.status);
      },
      answer: (tasks) => ({ tasks }),
    }),
);
