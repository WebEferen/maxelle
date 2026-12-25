import {
  isConnectorIcon,
  isLogo,
  isObject,
  isConnectorKind,
  type ConnectorCatalogEntry,
  type ConnectorGuide,
  type FoundProgram,
  type ProgramSetting,
  type InboxEvent,
  type InstalledIntegration,
  type InstallResult,
  type ReadTool,
} from '@maxelle/integrations/contracts';

function connectorGuide(value: unknown): value is ConnectorGuide {
  return (
    isObject(value) &&
    typeof value.label === 'string' &&
    typeof value.placeholder === 'string' &&
    Array.isArray(value.steps) &&
    value.steps.every((step) => typeof step === 'string')
  );
}

function catalogEntry(value: unknown): value is ConnectorCatalogEntry {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isConnectorKind(value.kind) &&
    typeof value.url === 'string' &&
    typeof value.description === 'string' &&
    typeof value.requiresToken === 'boolean' &&
    (value.tokenHelp === undefined || typeof value.tokenHelp === 'string') &&
    (value.logo === undefined || isLogo(value.logo)) &&
    (value.icon === undefined || isConnectorIcon(value.icon)) &&
    (value.acts === undefined || Array.isArray(value.acts)) &&
    (value.guide === undefined || connectorGuide(value.guide))
  );
}

function installedIntegration(value: unknown): value is InstalledIntegration {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    isConnectorKind(value.kind) &&
    typeof value.provider === 'string' &&
    typeof value.url === 'string' &&
    typeof value.hasToken === 'boolean' &&
    (value.webhookPath === null || typeof value.webhookPath === 'string') &&
    (value.webhookUrl === undefined || typeof value.webhookUrl === 'string') &&
    (value.command === undefined || typeof value.command === 'string') &&
    (value.cloud === undefined || ['on', 'off', 'closed'].includes(String(value.cloud))) &&
    (value.repository === undefined || typeof value.repository === 'string')
  );
}

function programSetting(value: unknown): value is ProgramSetting {
  return (
    isObject(value) &&
    typeof value.name === 'string' &&
    typeof value.about === 'string' &&
    typeof value.required === 'boolean' &&
    typeof value.secret === 'boolean' &&
    typeof value.value === 'string' &&
    Array.isArray(value.choices) &&
    value.choices.every((choice) => typeof choice === 'string')
  );
}

/** A card that cannot show all of a program does not offer it. */
export function isFoundProgram(value: unknown): value is FoundProgram {
  return (
    isObject(value) &&
    (value.registry === 'npm' || value.registry === 'pypi') &&
    ['offer', 'name', 'description', 'package', 'version', 'command', 'repository'].every(
      (key) => typeof value[key] === 'string',
    ) &&
    Array.isArray(value.settings) &&
    value.settings.every(programSetting) &&
    (value.missing === undefined ||
      (isObject(value.missing) &&
        typeof value.missing.runner === 'string' &&
        typeof value.missing.url === 'string'))
  );
}

function inboxEvent(value: unknown): value is InboxEvent {
  return (
    isObject(value) &&
    ['id', 'sourceId', 'deliveryId', 'receivedAt', 'type', 'summary', 'action', 'repository'].every(
      (key) => typeof value[key] === 'string',
    )
  );
}

function readTool(value: unknown): value is ReadTool {
  return (
    isObject(value) &&
    typeof value.name === 'string' &&
    typeof value.description === 'string' &&
    value.readOnly === true &&
    (value.inputSchema === undefined || isObject(value.inputSchema))
  );
}

function readArray<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  if (!Array.isArray(value) || !value.every(guard)) throw invalidResponse();
  return value;
}

const invalidResponse = () =>
  new Error('The desktop integrations service returned an unexpected response.');

export function decodeCatalog(value: unknown) {
  if (!isObject(value)) throw invalidResponse();
  return {
    integrations: readArray(value.integrations, installedIntegration),
    catalog: readArray(value.catalog, catalogEntry),
  };
}

export function decodeInbox(value: unknown): InboxEvent[] {
  if (!isObject(value)) throw invalidResponse();
  return readArray(value.events, inboxEvent);
}

export function decodeInstall(value: unknown): InstallResult {
  if (!isObject(value) || !installedIntegration(value.integration)) throw invalidResponse();
  if (value.webhookSecret === undefined) return { integration: value.integration };
  if (typeof value.webhookSecret !== 'string') throw invalidResponse();
  return { integration: value.integration, webhookSecret: value.webhookSecret };
}

export function decodeTools(value: unknown): ReadTool[] {
  if (!isObject(value)) throw invalidResponse();
  return readArray(value.tools, readTool);
}

export function decodeCheck(value: unknown): { ok: boolean; detail: string; starting?: true } {
  if (!isObject(value) || typeof value.ok !== 'boolean' || typeof value.detail !== 'string')
    throw invalidResponse();
  return {
    ok: value.ok,
    detail: value.detail,
    ...(value.starting === true ? { starting: true } : {}),
  };
}

export function decodeResult(value: unknown): unknown {
  if (!isObject(value) || !Object.hasOwn(value, 'result')) throw invalidResponse();
  return value.result;
}

export function confirmRemoval(value: unknown): void {
  if (!isObject(value) || value.removed !== true) throw invalidResponse();
}
