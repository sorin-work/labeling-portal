import type { Project } from '@prisma/client';

import { settingsVersion, storedSettings } from '~/models/project-settings.server';
import { projectSchema } from '~/models/projects.server';

/** The settings of a project and the ETag that stands for them. */
export function settingsAnswer(project: Project) {
  return {
    body: { settings: { ...storedSettings(project), schema: projectSchema(project) } },
    headers: { ETag: `"${settingsVersion(project)}"` },
  };
}

/** The version in an `If-Match`. A proxy that compresses may have marked the ETag as weak. */
export function readVersion(ifMatch: string): string {
  return ifMatch.replace(/^W\//, '').replace(/^"|"$/g, '');
}
