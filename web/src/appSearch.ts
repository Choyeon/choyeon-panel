type SearchableApp = {
  id: number;
  name: string;
  domain?: string | null;
  domains?: string[];
  type?: string;
  port?: string | number | null;
};

/** 命中组件时保留所属项目，列表只展示顶层项目。 */
export function filterProjects<T extends SearchableApp>(
  projects: T[],
  children: ReadonlyMap<number, readonly SearchableApp[]>,
  query: string,
): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return projects;
  const matches = (app: SearchableApp) =>
    [app.name, app.type, app.port, app.domain, ...(app.domains ?? [])]
      .some(value => value != null && String(value).toLowerCase().includes(term));
  return projects.filter(project => matches(project) || children.get(project.id)?.some(matches));
}
