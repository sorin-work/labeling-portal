/**
 * The language model check of the demo's review project: rules to start from,
 * switched off. No verdicts are made up; "Try it" on the settings page gives
 * real ones once the server has a key.
 */
import type { PrismaClient } from '@prisma/client';

import { NO_CHECK } from '../app/domain/llm-check';

export async function seedLlmCheck(prisma: PrismaClient, projectId: string): Promise<void> {
  await prisma.llmCheck.create({
    data: {
      ...NO_CHECK,
      projectId,
      onFail: 'SPOT_CHECK',
      rules: [
        'The label fits the feeling of the text as a whole, not of a single word in it',
        'Text with praise and complaints in equal parts is labeled neutral',
        'Sarcasm is labeled by what the writer means',
      ],
    },
  });
}
