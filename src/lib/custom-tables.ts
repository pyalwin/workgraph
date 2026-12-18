import { randomUUID } from 'crypto';
import {customStore} from './db/stores';
import type {CustomRow} from './db/custom-store';
import { getUserWorkspaceId } from './active-workspace';
import { getWorkspaceConfig } from './workspace-config';
import type {
  CustomTableConfig,
  CustomTableColumn,
} from './workspace-config';

const IDENT = /^[a-z][a-z0-9_]*$/;

function assertIdent(value: string, kind: string) {
  if (!IDENT.test(value)) throw new Error(`Invalid ${kind}: ${value}`);
}

export function validateCustomTable(table: CustomTableConfig) {
  assertIdent(table.id, 'table id');
  const names = new Set<string>();
  for (const column of table.columns) {
    assertIdent(column.name, 'column name');
    if (names.has(column.name)) throw new Error('Duplicate column');
    names.add(column.name);
  }
  if (table.columns.filter(c => c.primaryKey).length !== 1) throw new Error('Exactly one primary key is required');
}

export type {CustomRow} from './db/custom-store';
type ScopedTable = CustomTableConfig & { workspaceId: string };

export async function resolveWorkspaceForTable(tableId: string) {
  if (!IDENT.test(tableId)) return null;
  const workspaceId = await getUserWorkspaceId();
  if (!workspaceId) return null;
  const workspace = await getWorkspaceConfig(workspaceId);
  const table = workspace.customTables.find(t => t.id === tableId);
  if (!table) return null;
  validateCustomTable(table);
  return { workspace: { ...workspace, id: workspaceId }, table: { ...table, workspaceId } };
}

function coerceValue(column: CustomTableColumn, value: unknown): unknown {
  if (value === null || value === undefined || value === '') return null;
  switch (column.type) {
    case 'integer':
      return typeof value === 'number' ? Math.trunc(value) : Number.parseInt(String(value), 10);
    case 'real':
      return typeof value === 'number' ? value : Number.parseFloat(String(value));
    case 'boolean':
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value === 1 || value === 0) return value;
      const s = String(value).toLowerCase();
      return s === 'true' || s === '1' || s === 'yes' ? 1 : 0;
    case 'datetime':
    case 'text':
      return String(value);
    case 'json':
      return typeof value === 'string' ? value : JSON.stringify(value);
    default:
      return String(value);
  }
}

function pkColumn(table: CustomTableConfig): CustomTableColumn {
  const pk = table.columns.find((c) => c.primaryKey);
  if (!pk) throw new Error(`Custom table ${table.id} has no primary key`);
  return pk;
}

export async function listCustomRows(table: ScopedTable): Promise<CustomRow[]> {
  const order = ['last_touch','created_at'].find(name => table.columns.some(c => c.name === name))
    ?? pkColumn(table).name;
  assertIdent(order, 'sort column');
  return customStore.list(table.workspaceId,table.id,order);
}

export async function getCustomRow(table: ScopedTable, id: string) {
  return customStore.get(table.workspaceId,table.id,id);
}

function columnValue(column: CustomTableColumn, value: unknown) {
  const result = coerceValue(column, value);
  if (result === null && column.required) throw new Error(`Column ${column.name} is required`);
  if (typeof result === 'number' && !Number.isFinite(result)) throw new Error('Invalid number');
  return result as string | number | null;
}

export async function insertCustomRow(table: ScopedTable, values: Record<string, unknown>): Promise<CustomRow> {
  validateCustomTable(table);
  const incoming = values[pkColumn(table).name];
  const id = typeof incoming === 'string' && incoming.trim() ? incoming.trim() : randomUUID();
  const row: CustomRow = {};
  for (const c of table.columns) {
    row[c.name] = c.primaryKey ? id : c.name === 'created_at' && !Object.hasOwn(values,c.name)
      ? new Date().toISOString() : columnValue(c, Object.hasOwn(values,c.name) ? values[c.name] : null);
  }
  await customStore.insert(table.workspaceId,table.id,id,row);
  return row;
}

export async function updateCustomRow(table: ScopedTable, id: string, values: Record<string, unknown>): Promise<CustomRow | undefined> {
  validateCustomTable(table);
  const changes = table.columns.filter(c => !c.primaryKey && Object.hasOwn(values,c.name));
  if (!changes.length) return getCustomRow(table,id);
  const patch = Object.fromEntries(changes.map(c => [c.name,columnValue(c,values[c.name])]));
  return customStore.patch(table.workspaceId,table.id,id,patch);
}

export async function deleteCustomRow(table: ScopedTable, id: string): Promise<boolean> {
  return customStore.remove(table.workspaceId,table.id,id);
}
