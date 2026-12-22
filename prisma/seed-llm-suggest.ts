/**
 * The settings for suggestions from a language model in the demo's text
 * classification project, switched off. No suggestions are made up: a run
 * gives real ones once the server has a key.
 */
import type { PrismaClient } from '@prisma/client';

import { NO_SUGGESTER } from '../app/domain/llm-suggest';

export async function seedLlmSuggest(prisma: PrismaClient, projectId: string): Promise<void> {
  await prisma.llmSuggester.create({
    data: {
      ...NO_SUGGESTER,
      projectId,
      guidance:
        'Praise for one part and a complaint about another in equal measure is neutral. Irony counts by what the writer means.',
    },
  });
}
