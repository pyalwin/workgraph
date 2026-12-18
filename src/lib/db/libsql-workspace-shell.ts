import { getLibsqlDb } from './libsql';
import type { WorkspaceShellStore } from './workspace-shell-store';
import { DEFAULT_WORKSPACE_CONFIG, type WorkspaceConfig } from '../workspace-config';

// Keep the potentially large ontology, table definitions, credentials and logs
// out of the database response. Each connector lookup uses a workspace key.
export const shellSql = `SELECT w.id, w.enabled,
    CASE WHEN json_valid(w.config) THEN json_extract(w.config,
      '$.name','$.preset','$.modules','$.ui.menu','$.ui.roles','$.ui.terminology') END AS fields,
    (SELECT json_group_array(DISTINCT c.source) FROM workspace_connector_configs c
      WHERE c.workspace_id=w.id AND c.status='configured' AND w.enabled=1) AS configured
  FROM workspace_config w WHERE w.auth_user_id=? ORDER BY w.id`;

type ShellRow = { id: string; enabled: number; fields: string | null; configured: string };
type Fields = [
  string | null,
  string | null,
  WorkspaceConfig['modules'] | null,
  WorkspaceConfig['ui']['menu'] | null,
  WorkspaceConfig['ui']['roles'] | null,
  WorkspaceConfig['ui']['terminology'] | null,
];

export const libsqlWorkspaceShell: WorkspaceShellStore = {
  async list(owner) {
    const rows = await getLibsqlDb().prepare(shellSql).all<ShellRow>(owner);
    const defaults = DEFAULT_WORKSPACE_CONFIG;
    return rows.map((row) => {
      const [name, preset, modules, menu, roles, terminology]: Fields = JSON.parse(row.fields ?? '[]');
      return {
        id: row.id,
        enabled: row.enabled === 1,
        name: typeof name === 'string' ? name : defaults.name,
        preset: typeof preset === 'string' ? preset : defaults.preset,
        modules: { ...defaults.modules, ...modules },
        ui: {
          menu: Array.isArray(menu)
            ? menu
                .filter(
                  (item) =>
                    typeof item?.href === 'string' &&
                    /^\/(?![\/\\])/.test(item.href) &&
                    typeof item.label === 'string',
                )
                .map(({ id, label, href, module }) => ({ id, label, href, module }))
            : defaults.ui.menu,
          roles: Array.isArray(roles)
            ? roles
                .filter((role) => typeof role?.label === 'string')
                .map(({ id, label, description, primarySource }) => ({
                  id,
                  label,
                  description,
                  primarySource,
                }))
            : defaults.ui.roles,
          terminology: { ...defaults.ui.terminology, ...terminology },
        },
        configuredSources: JSON.parse(row.configured) as string[],
      };
    });
  },
};
