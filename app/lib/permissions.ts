import type { Role } from '@prisma/client';

export type Capability =
  | 'manageUsers'
  /** the organisation's audit trail at /audit */
  | 'viewAudit'
  | 'manageProjects'
  /**
   * the organisation's teams at /teams. Project managers too: they run every
   * project of the organisation, they are the ones who know who can do what,
   * and a team gives nobody access to anything, it only narrows who gets a batch
   */
  | 'manageTeams'
  | 'viewPayouts'
  /** their own pay at /earnings: whoever can be paid, so not somebody who only looks on */
  | 'viewEarnings'
  | 'viewQuality'
  | 'exportLabels'
  | 'review'
  | 'annotate';

const CAPABILITIES: Record<Role, readonly Capability[]> = {
  ADMIN: [
    'manageUsers',
    'viewAudit',
    'manageProjects',
    'manageTeams',
    'viewPayouts',
    'viewEarnings',
    'viewQuality',
    'exportLabels',
    'review',
    'annotate',
  ],
  PROJECT_MANAGER: [
    'manageProjects',
    'manageTeams',
    'viewPayouts',
    'viewEarnings',
    'viewQuality',
    'exportLabels',
    'review',
  ],
  REVIEWER: ['viewEarnings', 'viewQuality', 'review'],
  ANNOTATOR: ['viewEarnings', 'annotate'],
};

export function can(role: Role, capability: Capability): boolean {
  return CAPABILITIES[role].includes(capability);
}

export const ROLES = ['ADMIN', 'PROJECT_MANAGER', 'REVIEWER', 'ANNOTATOR'] as const;

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Admin',
  PROJECT_MANAGER: 'Project manager',
  REVIEWER: 'Reviewer',
  ANNOTATOR: 'Annotator',
};
