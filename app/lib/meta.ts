type Match = { id: string; data?: unknown } | undefined;

/** The same for the pages of clients, which have a frame of their own. */
export function clientTitle(matches: ReadonlyArray<Match>, page: string) {
  const layout = matches.find((m) => m?.id === 'routes/client-project');
  const name = (layout?.data as { project?: { name?: string } } | undefined)?.project?.name;
  return [{ title: [page, name, 'Labeling Portal'].filter(Boolean).join(' · ') }];
}

/** "Quality · Sentiment · Labeling Portal", using the project layout's data. */
export function projectTitle(matches: ReadonlyArray<Match>, page: string) {
  const layout = matches.find((m) => m?.id === 'routes/project-layout');
  const name = (layout?.data as { project?: { name?: string } } | undefined)?.project?.name;
  return [{ title: [page, name, 'Labeling Portal'].filter(Boolean).join(' · ') }];
}
