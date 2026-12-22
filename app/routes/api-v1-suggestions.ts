import { ENDPOINTS } from '~/domain/api-endpoints';
import { apiRoute, badBody, otherMethods } from '~/lib/api.server';
import { requireProject } from '~/models/projects.server';
import { handInSuggestions, type SuggestionsTaken } from '~/models/suggestions.server';

export const loader = otherMethods(ENDPOINTS.handInSuggestions.path);

/** POST .../batches/:batchId/suggestions: suggested answers from a model that runs elsewhere. */
export const action = apiRoute(
  ENDPOINTS.handInSuggestions,
  ({ current, params }) => requireProject(current, params.projectId ?? '', 'manageProjects'),
  ({ current, params, body, once }, project) =>
    once<SuggestionsTaken>({
      run: async (api) => {
        const taken = await handInSuggestions(
          project.id,
          params.batchId ?? '',
          body.suggestions,
          current.user.id,
          api,
        );
        return taken.ok ? taken : badBody(taken.errors, taken.status);
      },
      answer: ({ written, skipped, goldWithout }) => ({ written, skipped, goldWithout }),
    }),
);
